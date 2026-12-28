package upstream

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type upstreamStub struct {
	srv   *httptest.Server
	calls atomic.Int32
	h     atomic.Value // http.HandlerFunc
	last  atomic.Value // *http.Request headers
}

func newStub(t *testing.T, h http.HandlerFunc) *upstreamStub {
	s := &upstreamStub{}
	s.h.Store(h)
	s.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.calls.Add(1)
		s.last.Store(r.Header.Clone())
		s.h.Load().(http.HandlerFunc)(w, r)
	}))
	t.Cleanup(s.srv.Close)
	return s
}

func (s *upstreamStub) set(h http.HandlerFunc) { s.h.Store(h) }
func (s *upstreamStub) host() string {
	u, _ := url.Parse(s.srv.URL)
	return u.Host
}
func (s *upstreamStub) header() http.Header { return s.last.Load().(http.Header) }

func testClient(t *testing.T, dir string) (*Client, *clock) {
	ck := &clock{t: time.Date(2026, 12, 27, 1, 0, 0, 0, time.UTC)}
	c := NewClient("(test.example, contact@test.example)", dir)
	c.now = ck.now
	c.jitter = func() float64 { return 0.5 }
	c.allowHTTP = true
	return c, ck
}

func testSource(host string) *Source {
	return &Source{
		Name: "test", Hosts: []string{host},
		MinInterval: 5 * time.Minute, MaxStale: 2 * time.Hour,
		Timeout: 2 * time.Second, MaxBytes: 1 << 10, HourlyCeiling: 20,
	}
}

func ok(body string, hdr ...string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		for i := 0; i+1 < len(hdr); i += 2 {
			w.Header().Set(hdr[i], hdr[i+1])
		}
		w.Write([]byte(body))
	}
}

var ctx = context.Background()

func TestFreshEntryIsServedWithoutCall(t *testing.T) {
	s := newStub(t, ok("one"))
	c, ck := testClient(t, "")
	src := testSource(s.host())
	for i := 0; i < 10; i++ {
		r, err := c.Get(ctx, src, "k", s.srv.URL+"/x")
		if err != nil || string(r.Body) != "one" || r.Stale {
			t.Fatalf("get %d: %v %q %v", i, err, r.Body, r.Stale)
		}
		ck.add(25 * time.Second) // 10 x 25 s = 250 s < 5 min
	}
	if n := s.calls.Load(); n != 1 {
		t.Fatalf("calls = %d, want 1", n)
	}
	ck.add(time.Minute)
	c.Get(ctx, src, "k", s.srv.URL+"/x")
	if n := s.calls.Load(); n != 2 {
		t.Fatalf("calls after interval = %d, want 2", n)
	}
}

func TestNoDemandNoCalls(t *testing.T) {
	s := newStub(t, ok("one"))
	_, ck := testClient(t, t.TempDir())
	ck.add(48 * time.Hour)
	time.Sleep(50 * time.Millisecond)
	if n := s.calls.Load(); n != 0 {
		t.Fatalf("calls without demand = %d", n)
	}
}

func TestSingleFlight(t *testing.T) {
	release := make(chan struct{})
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		<-release
		w.Write([]byte("shared"))
	})
	c, _ := testClient(t, "")
	src := testSource(s.host())
	var wg sync.WaitGroup
	errs := make(chan error, 50)
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, err := c.Get(ctx, src, "k", s.srv.URL)
			if err == nil && string(r.Body) != "shared" {
				err = errors.New("wrong body " + string(r.Body))
			}
			errs <- err
		}()
	}
	time.Sleep(100 * time.Millisecond)
	close(release)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if n := s.calls.Load(); n != 1 {
		t.Fatalf("calls = %d, want 1", n)
	}
}

func TestConditionalRequestAndNotModified(t *testing.T) {
	s := newStub(t, ok("body", "ETag", `"v1"`, "Last-Modified", "Sun, 27 Dec 2026 00:35:00 GMT"))
	c, ck := testClient(t, "")
	src := testSource(s.host())
	c.Get(ctx, src, "k", s.srv.URL)
	s.set(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("If-None-Match") != `"v1"` || r.Header.Get("If-Modified-Since") == "" {
			t.Errorf("conditional headers missing: %v", r.Header)
		}
		w.WriteHeader(http.StatusNotModified)
	})
	ck.add(6 * time.Minute)
	r, err := c.Get(ctx, src, "k", s.srv.URL)
	if err != nil || string(r.Body) != "body" || r.Stale {
		t.Fatalf("304: %v %q stale=%v", err, r.Body, r.Stale)
	}
	if !r.Fetched.Equal(ck.now()) {
		t.Fatalf("304 did not refresh Fetched")
	}
	if got := s.header().Get("User-Agent"); got != "(test.example, contact@test.example)" {
		t.Fatalf("User-Agent = %q", got)
	}
}

func TestProviderCacheLifetimeHonoured(t *testing.T) {
	s := newStub(t, ok("grid", "Cache-Control", "public, max-age=1605, s-maxage=3600"))
	c, ck := testClient(t, "")
	src := testSource(s.host())
	c.Get(ctx, src, "k", s.srv.URL)
	ck.add(59 * time.Minute)
	c.Get(ctx, src, "k", s.srv.URL)
	if n := s.calls.Load(); n != 1 {
		t.Fatalf("calls within s-maxage = %d", n)
	}
	ck.add(2 * time.Minute)
	c.Get(ctx, src, "k", s.srv.URL)
	if n := s.calls.Load(); n != 2 {
		t.Fatalf("calls after s-maxage = %d", n)
	}
}

// Refresh longer than MinInterval: a good answer lasts for Refresh, a failure
// is tried again after MinInterval.
func TestRefreshLongerThanMinInterval(t *testing.T) {
	s := newStub(t, ok("one"))
	c, ck := testClient(t, "")
	src := testSource(s.host())
	src.Refresh = 6 * time.Hour
	src.MaxStale = 24 * time.Hour
	get := func(after time.Duration, calls int32) {
		t.Helper()
		ck.add(after)
		if r, err := c.Get(ctx, src, "k", s.srv.URL+"/x"); err != nil || string(r.Body) != "one" {
			t.Fatalf("%v %q", err, r.Body)
		}
		if n := s.calls.Load(); n != calls {
			t.Fatalf("calls = %d, want %d", n, calls)
		}
	}
	get(0, 1)
	get(6*time.Hour-time.Second, 1)
	s.set(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) })
	get(time.Second, 2)
	get(4*time.Minute, 2)
	s.set(ok("one"))
	get(time.Minute, 3)
	get(5*time.Hour, 3)
}

func TestCacheDir(t *testing.T) {
	t.Setenv("WEATHER_CACHE_DIR", "/some/where")
	if d := CacheDir(); d != "/some/where" {
		t.Errorf("CacheDir %q", d)
	}
}

func TestProviderShorterThanMinIntervalIsIgnored(t *testing.T) {
	s := newStub(t, ok("obs", "Cache-Control", "max-age=1"))
	c, ck := testClient(t, "")
	src := testSource(s.host())
	c.Get(ctx, src, "k", s.srv.URL)
	ck.add(4 * time.Minute)
	c.Get(ctx, src, "k", s.srv.URL)
	if n := s.calls.Load(); n != 1 {
		t.Fatalf("calls = %d, min interval not enforced", n)
	}
}

func TestExpiresHeader(t *testing.T) {
	now := time.Date(2026, 12, 27, 1, 0, 0, 0, time.UTC)
	h := http.Header{"Expires": {now.Add(20 * time.Minute).Format(http.TimeFormat)}}
	if d := providerTTL(h, now); d != 20*time.Minute {
		t.Fatalf("Expires ttl = %v", d)
	}
	if d := providerTTL(http.Header{"Cache-Control": {"max-age=abc, s-maxage=-4"}}, now); d != 0 {
		t.Fatalf("garbage cache-control ttl = %v", d)
	}
	src := testSource("x")
	if got := freshUntil(src, http.Header{"Cache-Control": {"max-age=99999999"}}, now); got.Sub(now) != 5*time.Minute {
		// 99999999 is above the 1e7 sanity bound, so it is ignored
		t.Fatalf("huge max-age: %v", got.Sub(now))
	}
	if got := freshUntil(src, http.Header{"Cache-Control": {"max-age=900000"}}, now); got.Sub(now) != providerTTLMax {
		t.Fatalf("clamp: %v", got.Sub(now))
	}
}

func TestRetryAfterAndStale(t *testing.T) {
	s := newStub(t, ok("good"))
	c, ck := testClient(t, "")
	src := testSource(s.host())
	c.Get(ctx, src, "k", s.srv.URL)
	s.set(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", "3600")
		w.WriteHeader(http.StatusTooManyRequests)
	})
	ck.add(6 * time.Minute)
	r, err := c.Get(ctx, src, "k", s.srv.URL)
	if err != nil || !r.Stale || string(r.Body) != "good" {
		t.Fatalf("stale after 429: %v stale=%v %q", err, r.Stale, r.Body)
	}
	for i := 0; i < 11; i++ { // 55 minutes inside Retry-After
		ck.add(5 * time.Minute)
		c.Get(ctx, src, "k", s.srv.URL)
	}
	if n := s.calls.Load(); n != 2 {
		t.Fatalf("calls during Retry-After = %d, want 2", n)
	}
	ck.add(6 * time.Minute)
	c.Get(ctx, src, "k", s.srv.URL)
	if n := s.calls.Load(); n != 3 {
		t.Fatalf("calls after Retry-After = %d, want 3", n)
	}
	// Past MaxStale (2 h since the last good fetch): unavailable.
	ck.add(2 * time.Hour)
	if _, err := c.Get(ctx, src, "k", s.srv.URL); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("past MaxStale: %v", err)
	}
	if retryAfter(http.Header{"Retry-After": {"999999"}}, ck.now()) != retryAfterMax {
		t.Fatal("Retry-After not clamped")
	}
	date := ck.now().Add(10 * time.Minute).Format(http.TimeFormat)
	if d := retryAfter(http.Header{"Retry-After": {date}}, ck.now()); d != 10*time.Minute {
		t.Fatalf("Retry-After date = %v", d)
	}
	if d := retryAfter(http.Header{"Retry-After": {ck.now().Add(-time.Hour).Format(http.TimeFormat)}}, ck.now()); d != 0 {
		t.Fatalf("past Retry-After = %v", d)
	}
}

func TestBackoffAndBreaker(t *testing.T) {
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) })
	c, ck := testClient(t, "")
	src := testSource(s.host())
	src.MinInterval = time.Second
	// Never had data: unavailable, and attempts are spaced by backoff.
	var attempts []time.Time
	for i := 0; i < 240; i++ { // 4 hours in 1-minute steps
		before := s.calls.Load()
		if _, err := c.Get(ctx, src, "k", s.srv.URL); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("want unavailable, got %v", err)
		}
		if s.calls.Load() != before {
			attempts = append(attempts, ck.now())
		}
		ck.add(time.Minute)
	}
	// With jitter 0.5: gaps 22.5 s, 45 s, 90 s, 3 min (rounded up to the
	// 1-minute steps here), then the breaker holds 30 min between probes.
	if len(attempts) < 6 || len(attempts) > 12 {
		t.Fatalf("attempts in 4 h = %d (%v)", len(attempts), attempts)
	}
	for i := 5; i < len(attempts); i++ {
		if gap := attempts[i].Sub(attempts[i-1]); gap < breakerOpen {
			t.Fatalf("breaker gap %d = %v", i, gap)
		}
	}
	// Recovery resets the breaker.
	s.set(ok("back"))
	ck.add(breakerOpen)
	r, err := c.Get(ctx, src, "k", s.srv.URL)
	if err != nil || string(r.Body) != "back" {
		t.Fatalf("recovery: %v %q", err, r.Body)
	}
}

func TestHourlyCeiling(t *testing.T) {
	n := 0
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		n++
		w.Write([]byte{byte('a' + n%26)})
	})
	c, ck := testClient(t, "")
	src := testSource(s.host())
	src.MinInterval = time.Second
	src.HourlyCeiling = 3
	for i := 0; i < 60; i++ {
		c.Get(ctx, src, "k", s.srv.URL)
		ck.add(time.Minute)
	}
	if got := s.calls.Load(); got != 3 {
		t.Fatalf("calls in one hour = %d, ceiling 3", got)
	}
	ck.add(time.Minute)
	c.Get(ctx, src, "k", s.srv.URL)
	if got := s.calls.Load(); got != 4 {
		t.Fatalf("calls after the window rolled = %d", got)
	}
}

func TestBodyLimitsAndDecode(t *testing.T) {
	s := newStub(t, ok(strings.Repeat("x", 2048)))
	c, ck := testClient(t, "")
	src := testSource(s.host())
	if _, err := c.Get(ctx, src, "k", s.srv.URL); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("oversize body: %v", err)
	}
	// Chunked (no Content-Length) oversize body.
	s.set(func(w http.ResponseWriter, r *http.Request) {
		for i := 0; i < 4; i++ {
			w.Write([]byte(strings.Repeat("y", 512)))
			w.(http.Flusher).Flush()
		}
	})
	ck.add(time.Hour)
	if _, err := c.Get(ctx, src, "k2", s.srv.URL); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("chunked oversize: %v", err)
	}
	src.Decode = func(b []byte) ([]byte, error) {
		if string(b) != "valid" {
			return nil, errors.New("bad")
		}
		return []byte("decoded"), nil
	}
	s.set(ok("valid"))
	r, err := c.Get(ctx, src, "k3", s.srv.URL)
	if err != nil || string(r.Body) != "decoded" {
		t.Fatalf("decode: %v %q", err, r.Body)
	}
	s.set(ok("garbage"))
	ck.add(6 * time.Minute)
	r, err = c.Get(ctx, src, "k3", s.srv.URL)
	if err != nil || string(r.Body) != "decoded" || !r.Stale {
		t.Fatalf("invalid body must keep the last good entry: %v %q %v", err, r.Body, r.Stale)
	}
}

func TestURLChecksAndRedirects(t *testing.T) {
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://evil.example/x", http.StatusFound)
	})
	c, _ := testClient(t, "")
	src := testSource(s.host())
	for _, u := range []string{"https://other.example/x", "ftp://" + s.host(), "http://user:pw@" + s.host() + "/", "::bad"} {
		if _, err := c.Get(ctx, src, "k", u); err == nil || errors.Is(err, ErrUnavailable) {
			t.Fatalf("%s: want refusal, got %v", u, err)
		}
	}
	c.allowHTTP = false
	if _, err := c.Get(ctx, src, "k", s.srv.URL); err == nil || errors.Is(err, ErrUnavailable) {
		t.Fatalf("plain http in production must be refused: %v", err)
	}
	c.allowHTTP = true
	if _, err := c.Get(ctx, src, "k", s.srv.URL+"/r?secret=1"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("redirect: %v", err)
	}
	if n := s.calls.Load(); n != 1 {
		t.Fatalf("redirect followed: %d calls", n)
	}
	if err := scrub(&url.Error{Op: "Get", URL: "https://h/x?secret=1", Err: errors.New("boom")}); strings.Contains(err.Error(), "secret") {
		t.Fatalf("scrub leaked the query: %v", err)
	}
}

func TestContextCancelWhileWaiting(t *testing.T) {
	release := make(chan struct{})
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) { <-release; w.Write([]byte("x")) })
	defer close(release)
	c, _ := testClient(t, "")
	src := testSource(s.host())
	go c.Get(ctx, src, "k", s.srv.URL)
	time.Sleep(50 * time.Millisecond)
	cctx, cancel := context.WithTimeout(ctx, 30*time.Millisecond)
	defer cancel()
	if _, err := c.Get(cctx, src, "k", s.srv.URL); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("waiter: %v", err)
	}
}

func TestVersionedObjects(t *testing.T) {
	s := newStub(t, ok("obj"))
	c, ck := testClient(t, "")
	src := testSource(s.host())
	c.GetVersion(ctx, src, "k", s.srv.URL, "v1")
	ck.add(time.Hour)
	r, _ := c.GetVersion(ctx, src, "k", s.srv.URL, "v1")
	if s.calls.Load() != 1 || r.Version != "v1" {
		t.Fatalf("same version refetched: %d", s.calls.Load())
	}
	c.GetVersion(ctx, src, "k", s.srv.URL, "v2")
	if s.calls.Load() != 2 {
		t.Fatalf("new version not fetched")
	}
	if s.header().Get("If-None-Match") != "" {
		t.Fatal("conditional headers sent for a different object")
	}
	// A new version inside the min interval serves the previous object.
	c.GetVersion(ctx, src, "k", s.srv.URL, "v3")
	if s.calls.Load() != 2 {
		t.Fatalf("min interval ignored for versions")
	}
}

func TestPersistenceAcrossRestart(t *testing.T) {
	dir := t.TempDir()
	s := newStub(t, ok("persisted", "ETag", `"e1"`))
	c1, ck := testClient(t, dir)
	src := testSource(s.host())
	c1.Get(ctx, src, "k", s.srv.URL)
	c2, ck2 := testClient(t, dir)
	ck2.t = ck.now().Add(time.Minute)
	r, err := c2.Get(ctx, src, "k", s.srv.URL)
	if err != nil || string(r.Body) != "persisted" || r.ETag != `"e1"` {
		t.Fatalf("restart: %v %q %q", err, r.Body, r.ETag)
	}
	if n := s.calls.Load(); n != 1 {
		t.Fatalf("restart refetched: %d calls", n)
	}
	// A peer process refreshes the store; we pick it up without a call.
	c3, ck3 := testClient(t, dir)
	ck3.t = ck.now().Add(10 * time.Minute)
	s.set(ok("newer"))
	c3.Get(ctx, src, "k", s.srv.URL)
	ck2.t = ck3.now().Add(time.Second)
	r, _ = c2.Get(ctx, src, "k", s.srv.URL)
	if string(r.Body) != "newer" || s.calls.Load() != 2 {
		t.Fatalf("peer refresh not shared: %q calls=%d", r.Body, s.calls.Load())
	}
	// A torn entry (body length mismatch) is ignored.
	matches, _ := filepath.Glob(filepath.Join(dir, "*.body"))
	os.WriteFile(matches[0], []byte("x"), 0o600)
	if _, err := OpenStore(dir).Load("test", "k"); err == nil {
		t.Fatal("torn entry accepted")
	}
}

func TestCrossProcessLock(t *testing.T) {
	dir := t.TempDir()
	s := newStub(t, ok("x"))
	c, ck := testClient(t, dir)
	src := testSource(s.host())
	st := OpenStore(dir)
	unlock, okLock := st.Lock("test", "k", ck.now())
	if !okLock {
		t.Fatal("first lock failed")
	}
	if _, err := c.Get(ctx, src, "k", s.srv.URL); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("peer holds the lock: %v", err)
	}
	if s.calls.Load() != 0 {
		t.Fatal("called upstream while a peer held the lock")
	}
	if _, again := st.Lock("test", "k", ck.now()); again {
		t.Fatal("lock taken twice")
	}
	unlock()
	// A lock left by a crashed process expires.
	st.Lock("test", "k2", ck.now())
	old := time.Now().Add(-time.Hour)
	mp, _, _ := st.paths("test", "k2")
	os.Chtimes(mp+".lock", old, old)
	if _, got := st.Lock("test", "k2", time.Now()); !got {
		t.Fatal("stale lock not reclaimed")
	}
}

func TestMemoryOnlyFallback(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "ro")
	os.Mkdir(dir, 0o500)
	if os.Geteuid() != 0 {
		if OpenStore(dir).Persistent() {
			t.Fatal("unwritable dir reported persistent")
		}
	}
	if OpenStore(filepath.Join(dir, "sub")).Persistent() && os.Geteuid() != 0 {
		t.Fatal("uncreatable dir reported persistent")
	}
	if OpenStore("").Persistent() {
		t.Fatal("empty dir reported persistent")
	}
	if _, _, err := OpenStore(t.TempDir()).paths("../x", "k"); err == nil {
		t.Fatal("unsafe name accepted")
	}
}
