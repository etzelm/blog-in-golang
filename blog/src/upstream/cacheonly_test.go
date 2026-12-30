package upstream

import (
	"errors"
	"net/http"
	"testing"
	"time"
)

// CacheOnly never calls upstream, never waits on a call in flight and never
// touches failure counts; it serves what the cache holds, marked stale past
// its refresh time, and nothing past MaxStale.
func TestCacheOnlyNeverCalls(t *testing.T) {
	s := newStub(t, ok("good"))
	dir := t.TempDir()
	c, ck := testClient(t, dir)
	src := testSource(s.host())
	co := CacheOnly(ctx)

	if _, err := c.Get(co, src, "k", s.srv.URL); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("empty cache: %v", err)
	}
	if n := s.calls.Load(); n != 0 {
		t.Fatalf("empty cache made %d calls", n)
	}

	c.Get(ctx, src, "k", s.srv.URL)
	r, err := c.Get(co, src, "k", s.srv.URL)
	if err != nil || r.Stale || string(r.Body) != "good" {
		t.Fatalf("fresh: %v stale=%v %q", err, r.Stale, r.Body)
	}

	// due for a refresh: still no call, the entry comes back marked stale,
	// and nothing about the source's health changes
	ck.add(6 * time.Minute)
	r, err = c.Get(co, src, "k", s.srv.URL)
	if err != nil || !r.Stale || string(r.Body) != "good" {
		t.Fatalf("due: %v stale=%v %q", err, r.Stale, r.Body)
	}
	c.mu.Lock()
	st := c.stateFor(src, "k")
	f, calls := st.failures, len(st.calls)
	c.mu.Unlock()
	if f != 0 || calls != 1 {
		t.Fatalf("failures=%d calls=%d after cache-only reads, want 0 and 1", f, calls)
	}

	// a call in flight that hangs: cache-only answers at once
	release := make(chan struct{})
	s.set(func(w http.ResponseWriter, r *http.Request) { <-release; w.Write([]byte("late")) })
	done := make(chan struct{})
	go func() { c.Get(ctx, src, "k", s.srv.URL); close(done) }()
	for i := 0; ; i++ {
		c.mu.Lock()
		busy := c.stateFor(src, "k").inflight != nil
		c.mu.Unlock()
		if busy {
			break
		}
		if i > 200 {
			t.Fatal("call never started")
		}
		time.Sleep(5 * time.Millisecond)
	}
	start := time.Now()
	r, err = c.Get(co, src, "k", s.srv.URL)
	if err != nil || string(r.Body) != "good" || time.Since(start) > 100*time.Millisecond {
		t.Fatalf("during a hanging call: %v %q after %s", err, r.Body, time.Since(start))
	}
	close(release)
	<-done

	// a restart: the disk store answers, still without a call
	before := s.calls.Load()
	c2, ck2 := testClient(t, dir)
	ck2.t = ck.now().Add(10 * time.Minute)
	r, err = c2.Get(co, src, "k", s.srv.URL)
	if err != nil || !r.Stale || string(r.Body) != "late" {
		t.Fatalf("after restart: %v stale=%v %q", err, r.Stale, r.Body)
	}
	if s.calls.Load() != before {
		t.Fatal("cache-only read after restart made a call")
	}

	// past MaxStale: unavailable, and still no call
	ck2.add(3 * time.Hour)
	if _, err := c2.Get(co, src, "k", s.srv.URL); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("past MaxStale: %v", err)
	}
	if s.calls.Load() != before {
		t.Fatal("cache-only read past MaxStale made a call")
	}
}
