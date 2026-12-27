package weather

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// freshObs makes every observation look like it was taken 5 minutes before
// the fake clock, so a long outage test keeps meaningful data.
func freshObs(e *faultEnv) func(kind string, b []byte) []byte {
	return jsonMut(isObs, func(e *faultEnv, m map[string]any) {
		props(m)["timestamp"] = e.clk.now().Add(-5 * time.Minute).UTC().Format(time.RFC3339)
	})(e)
}

func down503(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) }

func (e *faultEnv) snapshotCalls() map[string]int {
	e.hmu.Lock()
	defer e.hmu.Unlock()
	m := map[string]int{}
	for k, v := range e.hits {
		m[k] = len(v)
	}
	return m
}

func hitsSince(before, after map[string]int) map[string]int {
	d := map[string]int{}
	for k, v := range after {
		if v-before[k] != 0 {
			d[k] = v - before[k]
		}
	}
	return d
}

// Row 14: after an outage long enough to open the breaker, the first
// visitors past the window cause one probe per key, then normal service.
// 500 concurrent visitors at that moment must not cause a herd.
func TestFaultRecoveryNoThunderingHerd(t *testing.T) {
	e := newFaultEnv(t)
	e.setHandler(e.serve(freshObs(e)))
	e.warm()
	e.setHandler(down503)
	for i := 0; i < 6; i++ { // five failures per key open the breaker
		e.visit(31 * time.Minute)
	}
	e.visit(31 * time.Second)
	mid := e.snapshotCalls()
	e.visit(20 * time.Minute) // inside the 30 minute window
	if d := hitsSince(mid, e.snapshotCalls()); len(d) != 0 {
		t.Fatalf("calls while the breaker is open: %v", d)
	}
	// Upstream is back; the window has passed.
	e.setHandler(e.serve(freshObs(e)))
	e.clk.add(11 * time.Minute)
	before := e.snapshotCalls()
	r := router(e.s)
	var wg sync.WaitGroup
	var worst atomic.Int64
	for i := 0; i < 500; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			t1 := time.Now()
			if w := get(r); w.Code != 200 {
				t.Errorf("code %d", w.Code)
			}
			if d := int64(time.Since(t1)); d > worst.Load() {
				worst.Store(d)
			}
		}()
	}
	wg.Wait()
	waitIdle(t, e.s)
	if w := time.Duration(worst.Load()); w > faultDeadline {
		t.Fatalf("slowest of 500 visitors took %s", w)
	}
	probe := hitsSince(before, e.snapshotCalls())
	if len(probe) == 0 {
		t.Fatal("no probe after the breaker window")
	}
	for k, n := range probe {
		if n != 1 {
			t.Errorf("%s: %d calls at recovery, want exactly one probe", k, n)
		}
	}
	snap, _ := e.get()
	if snap.Bend == nil || snap.Bend.Stale {
		t.Fatalf("not recovered: %+v", snap.Bend)
	}
	// normal again: the same visitors cause nothing, then one call per key per interval
	after := e.snapshotCalls()
	for i := 0; i < 500; i++ {
		get(r)
	}
	waitIdle(t, e.s)
	if d := hitsSince(after, e.snapshotCalls()); len(d) != 0 {
		t.Fatalf("calls without a new interval: %v", d)
	}
	e.visit(6 * time.Minute)
	for k, n := range hitsSince(after, e.snapshotCalls()) {
		if n != 1 {
			t.Errorf("%s: %d calls in the next interval", k, n)
		}
	}
	e.checkCeilings()
}

// Row 15: the breaker as the endpoint sees it. Five failures open it; for
// 30 minutes there is no call at all; the probe that fails opens it again;
// the probe that succeeds closes it and resets the failure count.
func TestFaultBreaker(t *testing.T) {
	e := newFaultEnv(t)
	const key = "nws-obs/kbdn"
	e.setHandler(down503)
	step := func() { e.visit(31 * time.Second) }
	e.get()
	waitIdle(t, e.s)
	for i := 0; e.callsFor(key) < 5 && i < 400; i++ {
		step()
	}
	if n := e.callsFor(key); n != 5 {
		t.Fatalf("calls before the breaker: %d, want 5", n)
	}
	fifth := e.clk.now()
	// 29 minutes of visitors: nothing reaches upstream
	for e.clk.now().Sub(fifth) < 29*time.Minute {
		step()
		if n := e.callsFor(key); n != 5 {
			t.Fatalf("a call while the breaker was open (%s after the fifth failure)", e.clk.now().Sub(fifth))
		}
	}
	// the half-open probe: exactly one call, and it fails
	for e.callsFor(key) == 5 {
		step()
	}
	probe1 := e.hits[key][5]
	if gap := probe1.Sub(e.hits[key][4]); gap < 30*time.Minute || gap > 31*time.Minute+time.Minute {
		t.Fatalf("first probe %s after the fifth failure, want about 30 minutes", gap)
	}
	// the failed probe re-opens it for another 30 minutes
	for e.clk.now().Sub(probe1) < 29*time.Minute {
		step()
		if n := e.callsFor(key); n != 6 {
			t.Fatalf("breaker did not re-open after a failed probe: %d calls", n)
		}
	}
	// this time the probe succeeds
	e.setHandler(e.serve(freshObs(e)))
	for e.callsFor(key) == 6 {
		step()
	}
	probe2 := e.hits[key][6]
	snap, _ := e.get()
	if snap.Bend == nil || snap.Bend.Stale || e.callsFor(key) != 7 {
		t.Fatalf("after a good probe: bend %+v, %d calls", snap.Bend, e.callsFor(key))
	}
	// closed and reset: after one failure the retry waits only for the 5 minute
	// MinInterval, it does not jump to another 30 minute block
	e.setHandler(down503)
	for e.callsFor(key) == 7 {
		step()
	}
	for e.callsFor(key) == 8 { // the first failure, after the 5 minute refresh interval
		step()
	}
	for e.callsFor(key) == 9 { // its retry
		step()
	}
	if gap := e.hits[key][9].Sub(e.hits[key][8]); gap > 10*time.Minute { // MinInterval (5 min) applies; a block of 30 min would mean no reset
		t.Fatalf("after a success the failure count must reset: next retry came %s later", gap)
	}
	_ = probe2
	e.checkCeilings()
	if n := metric(t, "blog_upstream_calls_total", map[string]string{"source": "nws-obs", "result": "breaker"}); n < 1 {
		t.Fatal("breaker refusals not counted")
	}
}

// Row 16: the disk cache.
func TestFaultDiskCacheUnwritable(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory modes")
	}
	t.Run("at-start-memory-only", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "cache")
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		chmodDir(t, dir, 0o500)
		e := newFaultEnv(t, envOpts{dir: dir})
		snap := e.warm()
		if snap.Status != "live" {
			t.Fatalf("status %s", snap.Status)
		}
		found := false
		for _, en := range e.log.AllEntries() {
			if strings.Contains(en.Message, "memory only") {
				found = true
			}
		}
		if !found {
			t.Fatal("memory-only fallback not logged")
		}
		if n := len(listDir(t, dir)); n != 0 {
			t.Fatalf("%d files in a read-only dir", n)
		}
		e.visit(6 * time.Minute)
		e.checkCeilings()
	})
	t.Run("turns-unwritable-while-running", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "cache")
		e := newFaultEnv(t, envOpts{dir: dir})
		e.warm()
		chmodDir(t, dir, 0o500)
		snap := e.visit(6 * time.Minute)
		if snap.Status != "live" || snap.Bend == nil || snap.Bend.Stale {
			t.Fatalf("a failing disk must not hurt the answer: %s", snap.Status)
		}
		n := 0
		for _, en := range e.log.AllEntries() {
			if en.Message == "upstream store" {
				n++
			}
		}
		if n == 0 {
			t.Fatal("failed save not logged")
		}
	})
}

// Row 16: corrupt cache files at start are ignored (cold), never served.
func TestFaultDiskCacheCorruptAtStart(t *testing.T) {
	for _, v := range []struct {
		name string
		f    func(t *testing.T, dir string)
	}{
		{"meta-garbage", func(t *testing.T, dir string) {
			forEach(t, dir, ".json", func(b []byte) []byte { return []byte("{{{ not json") })
		}},
		{"meta-empty", func(t *testing.T, dir string) { forEach(t, dir, ".json", func(b []byte) []byte { return nil }) }},
		{"meta-wrong-types", func(t *testing.T, dir string) {
			forEach(t, dir, ".json", func(b []byte) []byte { return []byte(`{"format":1,"fetched":"yesterday","body_len":"many"}`) })
		}},
		{"body-truncated", func(t *testing.T, dir string) {
			forEach(t, dir, ".body", func(b []byte) []byte { return b[:len(b)/2] })
		}},
		{"body-same-length-corrupt", func(t *testing.T, dir string) {
			forEach(t, dir, ".body", func(b []byte) []byte {
				c := append([]byte{}, b...)
				for i := range c {
					if i%7 == 0 {
						c[i] ^= 0x55
					}
				}
				return c
			})
		}},
		{"body-empty", func(t *testing.T, dir string) { forEach(t, dir, ".body", func(b []byte) []byte { return nil }) }},
		{"format-missing", func(t *testing.T, dir string) { setFormat(t, dir, nil) }},
		{"format-zero", func(t *testing.T, dir string) { f := 0.0; setFormat(t, dir, &f) }},
		{"format-newer", func(t *testing.T, dir string) { f := 99.0; setFormat(t, dir, &f) }},
		{"format-negative", func(t *testing.T, dir string) { f := -1.0; setFormat(t, dir, &f) }},
	} {
		t.Run(v.name, func(t *testing.T) {
			dir := t.TempDir()
			e1 := newFaultEnv(t, envOpts{dir: dir})
			e1.warm()
			if len(listDir(t, dir)) < 8 {
				t.Fatalf("cache not written: %v", listDir(t, dir))
			}
			v.f(t, dir)
			// a restart one minute later: everything on disk is fresh, so if
			// any of it were trusted there would be no upstream call at all
			e2 := newFaultEnv(t, envOpts{dir: dir, clk: e1.clk})
			e2.clk.add(time.Minute)
			start := time.Now()
			e2.get()
			waitIdle(t, e2.s)
			snap, _ := e2.get()
			if time.Since(start) > 2*faultDeadline {
				t.Fatalf("restart took %s", time.Since(start))
			}
			if e2.calls() == 0 {
				t.Fatal("a corrupt cache was trusted: no upstream call after restart")
			}
			if snap.Status != "live" || snap.Bend == nil {
				t.Fatalf("after restart over a corrupt cache: %s", snap.Status)
			}
			if strings.HasPrefix(v.name, "format") {
				n := e2.loggedMsg("upstream store: unknown format, entry ignored")
				if n == 0 {
					t.Fatal("unknown format not logged")
				}
				// once per file, not once per request
				for i := 0; i < 20; i++ {
					e2.get()
				}
				if m := e2.loggedMsg("upstream store: unknown format, entry ignored"); m != n {
					t.Fatalf("logged %d times, then %d after more requests: want once", n, m)
				}
			}
		})
	}
	t.Run("corrupt-cache-and-upstream-down", func(t *testing.T) {
		dir := t.TempDir()
		e1 := newFaultEnv(t, envOpts{dir: dir})
		e1.warm()
		forEach(t, dir, ".body", func(b []byte) []byte { return []byte("garbage") })
		e2 := newFaultEnv(t, envOpts{dir: dir, clk: e1.clk})
		e2.setHandler(down503)
		e2.clk.add(time.Minute)
		e2.get()
		waitIdle(t, e2.s)
		if snap, _ := e2.get(); snap.Status != "unavailable" || snap.Bend != nil || snap.Radar != nil {
			t.Fatalf("garbage from disk was shown: %s", snap.Status)
		}
	})
}

func forEach(t *testing.T, dir, suffix string, f func(b []byte) []byte) {
	t.Helper()
	files, _ := filepath.Glob(filepath.Join(dir, "*"+suffix))
	if len(files) == 0 {
		t.Fatalf("no %s files in %s", suffix, dir)
	}
	for _, p := range files {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, f(b), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// setFormat rewrites the format of every meta file; nil removes the field.
func setFormat(t *testing.T, dir string, v *float64) {
	forEach(t, dir, ".json", func(b []byte) []byte {
		var m map[string]any
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatal(err)
		}
		if v == nil {
			delete(m, "format")
		} else {
			m["format"] = *v
		}
		out, _ := json.Marshal(m)
		return out
	})
}

// Row 17: process restart, warm and cold.
func TestFaultRestartWarm(t *testing.T) {
	dir := t.TempDir()
	e1 := newFaultEnv(t, envOpts{dir: dir})
	first := e1.warm()
	e2 := newFaultEnv(t, envOpts{dir: dir, clk: e1.clk})
	e2.clk.add(time.Minute) // inside every refresh interval
	snap, d := e2.get()
	if d > faultDeadline {
		t.Fatalf("first answer after restart took %s", d)
	}
	if snap.Status != "live" || snap.Reason != "" || snap.Bend == nil || snap.Radar == nil || snap.Forecast == nil {
		t.Fatalf("restart with a cache: %s reason %q", snap.Status, snap.Reason)
	}
	waitIdle(t, e2.s)
	if n := e2.calls(); n != 0 {
		t.Fatalf("%d upstream calls after a restart inside the refresh interval, want 0", n)
	}
	if !snap.Bend.Time.Equal(first.Bend.Time) || !snap.Radar.Time.Equal(first.Radar.Time) {
		t.Fatal("restored data does not carry its original times")
	}
	// and the cache keeps its normal schedule afterwards
	e2.visit(6 * time.Minute)
	e2.checkCeilings()
}

func TestFaultRestartCold(t *testing.T) {
	shortTimeouts(t, 3*time.Second)
	e := newFaultEnv(t, envOpts{dir: "-"})
	good := e.serve(nil)
	e.setHandler(func(w http.ResponseWriter, r *http.Request) {
		select { // slower than the answer budget, faster than the timeout
		case <-time.After(faultBudget + 400*time.Millisecond):
		case <-e.stop:
			return
		}
		good(w, r)
	})
	snap, d := e.get()
	if d > faultDeadline {
		t.Fatalf("cold answer took %s", d)
	}
	if snap.Status != "unavailable" || snap.Reason != "warming" {
		t.Fatalf("cold start: %s reason %q, want warming", snap.Status, snap.Reason)
	}
	again, d := e.get()
	if again.Reason != "warming" || d > faultDeadline {
		t.Fatalf("second visitor during the build: %q in %s", again.Reason, d)
	}
	waitIdle(t, e.s)
	snap, _ = e.get()
	if snap.Status != "live" || snap.Reason != "" {
		t.Fatalf("after the build: %s %q", snap.Status, snap.Reason)
	}
	for k, n := range e.snapshotCalls() {
		if n != 1 {
			t.Errorf("%s called %d times for one cold start", k, n)
		}
	}
}

// Row 18: a thousand visitors in the middle of a full outage.
func TestFaultManyVisitorsDuringOutage(t *testing.T) {
	for _, v := range []struct {
		name    string
		timeout time.Duration
		h       func(e *faultEnv) http.HandlerFunc
	}{
		{"hang", 300 * time.Millisecond, func(e *faultEnv) http.HandlerFunc {
			return func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(200)
				w.(http.Flusher).Flush()
				select {
				case <-r.Context().Done():
				case <-e.stop:
				}
			}
		}},
		{"errors", 0, func(e *faultEnv) http.HandlerFunc { return down503 }},
	} {
		t.Run(v.name, func(t *testing.T) {
			if v.timeout > 0 {
				shortTimeouts(t, v.timeout)
			}
			e := newFaultEnv(t)
			e.setHandler(v.h(e))
			r := router(e.s)
			runtime.GC()
			base := runtime.NumGoroutine()
			var peak atomic.Int64
			stop := make(chan struct{})
			sampled := make(chan struct{})
			go func() {
				defer close(sampled)
				for {
					if n := int64(runtime.NumGoroutine()); n > peak.Load() {
						peak.Store(n)
					}
					select {
					case <-stop:
						return
					case <-time.After(time.Millisecond):
					}
				}
			}()
			wave := func(label string, limit time.Duration) {
				const n = 1000
				var wg sync.WaitGroup
				var worst atomic.Int64
				var bad atomic.Int32
				start := make(chan struct{})
				for i := 0; i < n; i++ {
					wg.Add(1)
					go func() {
						defer wg.Done()
						<-start
						t1 := time.Now()
						w := get(r)
						d := int64(time.Since(t1))
						for {
							o := worst.Load()
							if d <= o || worst.CompareAndSwap(o, d) {
								break
							}
						}
						var s Snapshot
						if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &s) != nil || s.Status != "unavailable" || s.Bend != nil {
							bad.Add(1)
						}
					}()
				}
				close(start)
				wg.Wait()
				if bad.Load() != 0 {
					t.Errorf("%s: %d of %d answers were not a clean 200 unavailable", label, bad.Load(), n)
				}
				if w := time.Duration(worst.Load()); w > limit {
					t.Errorf("%s: slowest of %d visitors took %s, limit %s", label, n, w, limit)
				}
			}
			wave("cold", faultDeadline+150*time.Millisecond)
			waitIdle(t, e.s)
			e.clk.add(31 * time.Second)
			wave("stale", memDeadline+150*time.Millisecond)
			waitIdle(t, e.s)
			e.clk.add(31 * time.Second)
			wave("stale-again", memDeadline+150*time.Millisecond)
			waitIdle(t, e.s)
			close(stop)
			<-sampled
			for k, n := range e.snapshotCalls() {
				if n > 2 {
					t.Errorf("%s called %d times for three waves of 1000 visitors", k, n)
				}
			}
			e.checkCeilings()
			if p := int(peak.Load()) - base; p > 1000+200 {
				t.Errorf("goroutine peak %d above baseline, want at most the 1000 visitors plus 200", p)
			}
			waitGoroutines(t, base+2)
		})
	}
}
