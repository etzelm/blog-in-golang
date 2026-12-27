package weather

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// gateProvider returns fixed inputs, but blocks on a channel while a gate is
// closed. It is how the tests make upstream hang.
type gateProvider struct {
	mu    sync.Mutex
	gate  chan struct{} // nil = pass through
	calls atomic.Int32
	in    func(now time.Time) Inputs
}

func (g *gateProvider) hold() {
	g.mu.Lock()
	g.gate = make(chan struct{})
	g.mu.Unlock()
}

func (g *gateProvider) release() {
	g.mu.Lock()
	if g.gate != nil {
		close(g.gate)
		g.gate = nil
	}
	g.mu.Unlock()
}

func (g *gateProvider) gather(ctx context.Context, now time.Time) Inputs {
	g.calls.Add(1)
	g.mu.Lock()
	gate := g.gate
	g.mu.Unlock()
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
		}
	}
	return g.in(now)
}

func newGateService(t *testing.T) (*Service, *gateProvider, *fakeClock) {
	t.Helper()
	clk := newFakeClock(t0)
	in := fixtureInputs(t, "clear", t0)
	gp := &gateProvider{in: func(time.Time) Inputs { return in }}
	s := newService(gp, "live")
	s.now = clk.now
	return s, gp, clk
}

func decodeSnap(t *testing.T, w *httptest.ResponseRecorder) Snapshot {
	t.Helper()
	var s Snapshot
	if err := json.Unmarshal(w.Body.Bytes(), &s); err != nil {
		t.Fatalf("body is not a snapshot: %v: %.200s", err, w.Body.String())
	}
	return s
}

func TestDeadlineColdHangingProviderAnswersWarmingWithinBudget(t *testing.T) {
	s, gp, _ := newGateService(t)
	gp.hold()
	defer gp.release()
	base := runtime.NumGoroutine()
	r := router(s)
	start := time.Now()
	w := get(r)
	took := time.Since(start)
	if took > answerBudget+100*time.Millisecond || took < answerBudget-100*time.Millisecond {
		t.Fatalf("cold answer took %s, want about %s", took, answerBudget)
	}
	snap := decodeSnap(t, w)
	if w.Code != 200 || snap.V != 1 || snap.Status != "unavailable" || snap.Reason != "warming" {
		t.Fatalf("warming answer: %d %.200s", w.Code, w.Body.String())
	}
	if cc := w.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}
	if w.Header().Get("ETag") != "" {
		t.Fatal("warming answer must not carry an ETag")
	}
	// The build carries on, and only one exists however many ask.
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); get(r) }()
	}
	wg.Wait()
	if n := gp.calls.Load(); n != 1 {
		t.Fatalf("builds started = %d, want 1", n)
	}
	gp.release()
	waitIdle(t, s)
	w = get(r)
	snap = decodeSnap(t, w)
	if snap.Reason != "" || snap.Bend == nil || w.Header().Get("Cache-Control") == "no-store" {
		t.Fatalf("after the build: %.200s", w.Body.String())
	}
	waitGoroutines(t, base)
}

func TestDeadlineWarmHangingProviderAnswersOldSnapshotAtOnce(t *testing.T) {
	s, gp, clk := newGateService(t)
	r := router(s)
	first := get(r)
	old := decodeSnap(t, first)
	if old.Bend == nil || old.Reason != "" {
		t.Fatalf("first snapshot: %.200s", first.Body.String())
	}
	waitIdle(t, s)
	base := runtime.NumGoroutine()
	gp.hold()
	defer gp.release()
	clk.add(snapshotTTL + time.Second)

	// One full request through the handler: answered at once, old body.
	t1 := time.Now()
	one := get(r)
	if d := time.Since(t1); d > 50*time.Millisecond {
		t.Fatalf("one request took %s with a snapshot in memory", d)
	}
	if one.Body.String() != first.Body.String() {
		t.Fatal("did not get the old snapshot")
	}
	// 200 concurrent requests: none waits on the build. The wait is measured
	// around Service.snapshot, so scheduler noise on a busy host does not
	// count as waiting on upstream.
	const n = 200
	var wg sync.WaitGroup
	var worst atomic.Int64
	bodies := make([]string, n)
	start := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			t1 := time.Now()
			b, _, _ := s.snapshot(context.Background())
			d := time.Since(t1)
			for {
				o := worst.Load()
				if int64(d) <= o || worst.CompareAndSwap(o, int64(d)) {
					break
				}
			}
			bodies[i] = string(b)
		}(i)
	}
	close(start)
	wg.Wait()
	if w := time.Duration(worst.Load()); w > 50*time.Millisecond {
		t.Fatalf("slowest of %d snapshot calls took %s with a snapshot in memory", n, w)
	}
	for i, b := range bodies {
		if b != first.Body.String() {
			t.Fatalf("request %d did not get the old snapshot", i)
		}
	}
	if c := gp.calls.Load(); c != 2 { // the first build and exactly one more
		t.Fatalf("builds = %d, want 2 (one new build across %d requests)", c, n)
	}
	gp.release()
	waitIdle(t, s)
	snap := decodeSnap(t, get(r))
	if !snap.Now.Equal(clk.now()) {
		t.Fatalf("after the build the snapshot time is %s, want %s", snap.Now, clk.now())
	}
	if c := gp.calls.Load(); c != 2 {
		t.Fatalf("builds after release = %d, want 2", c)
	}
	waitGoroutines(t, base)
}

func TestDeadlineNoBuildWithoutRequests(t *testing.T) {
	s, gp, clk := newGateService(t)
	get(router(s))
	waitIdle(t, s)
	clk.add(24 * time.Hour)
	time.Sleep(50 * time.Millisecond)
	if n := gp.calls.Load(); n != 1 {
		t.Fatalf("a build ran with no request: %d", n)
	}
}

func TestDeadlineClientGoneDoesNotCancelBuild(t *testing.T) {
	s, gp, _ := newGateService(t)
	gp.hold()
	defer gp.release()
	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest("GET", "/api/weather", nil).WithContext(ctx)
	w := httptest.NewRecorder()
	done := make(chan struct{})
	r := router(s)
	go func() { r.ServeHTTP(w, req); close(done) }()
	time.Sleep(20 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("handler did not return after the client left")
	}
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("code %d", w.Code)
	}
	gp.release()
	waitIdle(t, s)
	if decodeSnap(t, get(r)).Bend == nil {
		t.Fatal("the build did not finish for the next request")
	}
}
