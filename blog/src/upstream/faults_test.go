package upstream

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	log "github.com/sirupsen/logrus"
	logtest "github.com/sirupsen/logrus/hooks/test"
)

// Fetch layer fault rows. The weather package runs the same faults through
// the endpoint; here the client and the store are checked directly, with the
// production transport where the fault is in the transport (TLS, resets).

func counter(t *testing.T, name string, labels map[string]string) float64 {
	t.Helper()
	fams, err := prometheus.DefaultGatherer.Gather()
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range fams {
		if f.GetName() != name {
			continue
		}
	next:
		for _, m := range f.GetMetric() {
			got := map[string]string{}
			for _, l := range m.GetLabel() {
				got[l.GetName()] = l.GetValue()
			}
			for k, v := range labels {
				if got[k] != v {
					continue next
				}
			}
			if m.Counter != nil {
				return m.Counter.GetValue()
			}
		}
	}
	return 0
}

func hook(t *testing.T) *logtest.Hook {
	h := logtest.NewGlobal()
	t.Cleanup(func() { log.StandardLogger().ReplaceHooks(make(log.LevelHooks)) })
	return h
}

func has(h *logtest.Hook, msg, errPart string) bool {
	for _, e := range h.AllEntries() {
		if e.Message == msg {
			s, _ := e.Data["error"].(string)
			if strings.Contains(s, errPart) {
				return true
			}
		}
	}
	return false
}

func uniqueSource(host, name string) *Source {
	s := testSource(host)
	s.Name = name // own metric labels per test
	return s
}

// Row 5: an untrusted certificate, with the production transport.
func TestFaultTLSUntrustedCertProductionTransport(t *testing.T) {
	h := hook(t)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("secret")) }))
	defer srv.Close()
	c := NewClient("(test.example, contact@test.example)", "")
	ck := &clock{t: time.Date(2026, 12, 27, 1, 0, 0, 0, time.UTC)}
	c.now = ck.now
	src := uniqueSource(strings.TrimPrefix(srv.URL, "https://"), "fault-tls")
	_, err := c.Get(ctx, src, "k", srv.URL+"/x")
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("untrusted certificate: %v", err)
	}
	if !has(h, "upstream call failed", "x509") && !has(h, "upstream call failed", "certificate") {
		t.Fatalf("TLS failure not logged: %v", h.AllEntries())
	}
	if counter(t, "blog_upstream_errors_total", map[string]string{"source": "fault-tls"}) != 1 {
		t.Fatal("error not counted")
	}
	// backoff: no second attempt for the next 15 seconds whatever the visitors do
	for i := 0; i < 20; i++ {
		c.Get(ctx, src, "k", srv.URL+"/x")
	}
	if counter(t, "blog_upstream_calls_total", map[string]string{"source": "fault-tls", "result": "backoff"}) < 20 {
		t.Fatal("backoff refusals not counted")
	}
}

// Row 3: reset in the middle of the body, with the production transport.
func TestFaultConnectionResetProductionTransport(t *testing.T) {
	h := hook(t)
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		conn, buf, _ := w.(http.Hijacker).Hijack()
		buf.WriteString("HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\npartial")
		buf.Flush()
		conn.(*net.TCPConn).SetLinger(0)
		conn.Close()
	})
	c, _ := testClient(t, "")
	src := uniqueSource(s.host(), "fault-reset")
	if _, err := c.Get(ctx, src, "k", s.srv.URL); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("reset: %v", err)
	}
	if !has(h, "upstream call failed", "EOF") && !has(h, "upstream call failed", "reset") {
		t.Fatal("reset not logged")
	}
	if counter(t, "blog_upstream_calls_total", map[string]string{"source": "fault-reset", "result": "error"}) != 1 {
		t.Fatal("error call not counted")
	}
}

// Row 2: headers, then silence. The call ends at Timeout, not before and
// not much after, and the previous good entry survives.
func TestFaultHangAfterHeadersEndsAtTimeout(t *testing.T) {
	s := newStub(t, ok("good"))
	c, ck := testClient(t, "")
	src := uniqueSource(s.host(), "fault-hang")
	src.Timeout = 150 * time.Millisecond
	if _, err := c.Get(ctx, src, "k", s.srv.URL); err != nil {
		t.Fatal(err)
	}
	stop := make(chan struct{})
	defer close(stop)
	s.set(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
		case <-stop:
		}
	})
	ck.add(6 * time.Minute)
	start := time.Now()
	r, err := c.Get(ctx, src, "k", s.srv.URL)
	took := time.Since(start)
	if err != nil || !r.Stale || string(r.Body) != "good" {
		t.Fatalf("hang: %v stale=%v %q", err, r.Stale, r.Body)
	}
	if took < 100*time.Millisecond || took > time.Second {
		t.Fatalf("hang ended after %s, Timeout is 150ms", took)
	}
}

// Row 6: Retry-After forms.
func TestFaultRetryAfterForms(t *testing.T) {
	now := time.Date(2026, 12, 27, 1, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		v    string
		want time.Duration
	}{
		{"120", 120 * time.Second},
		{"0", 0},
		{"-5", 0},
		{"", 0},
		{"soon", 0},
		{"99999999", retryAfterMax},
		{now.Add(90 * time.Second).Format(http.TimeFormat), 90 * time.Second},
		{now.Add(-time.Hour).Format(http.TimeFormat), 0},
		{now.Add(1000 * time.Hour).Format(http.TimeFormat), retryAfterMax},
		{"12 gnomes", 12 * time.Second}, // Sscanf stops at the number: accepted, harmless
	} {
		if got := retryAfter(http.Header{"Retry-After": {c.v}}, now); got != c.want {
			t.Errorf("Retry-After %q = %s, want %s", c.v, got, c.want)
		}
	}
}

// Row 15: the breaker on an exact timeline.
func TestFaultBreakerTimeline(t *testing.T) {
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) })
	// Five failures, each as soon as backoff allows; the clock stands still
	// after the fifth so the timeline below is exact.
	c, ck := testClient(t, "")
	c.jitter = func() float64 { return 0 }
	src := uniqueSource(s.host(), "fault-breaker")
	src.MinInterval = time.Second
	src.HourlyCeiling = 1000
	s.calls.Store(0)
	get := func() error { _, err := c.Get(ctx, src, "k", s.srv.URL); return err }
	for i := 1; i <= 5; i++ {
		get()
		if i < 5 {
			ck.add(backoffMax)
		}
	}
	if s.calls.Load() != 5 {
		t.Fatalf("calls = %d, want 5", s.calls.Load())
	}
	opened := ck.now()
	for _, off := range []time.Duration{time.Second, 10 * time.Minute, 29*time.Minute + 59*time.Second} {
		ck.t = opened.Add(off)
		get()
		if s.calls.Load() != 5 {
			t.Fatalf("a call %s after the breaker opened", off)
		}
	}
	if n := counter(t, "blog_upstream_calls_total", map[string]string{"source": "fault-breaker", "result": "breaker"}); n != 3 {
		t.Fatalf("breaker refusals counted = %v, want 3", n)
	}
	// half-open: exactly one probe at 30 minutes, 500 callers
	ck.t = opened.Add(breakerOpen)
	runConcurrently(500, func() { get() })
	if s.calls.Load() != 6 {
		t.Fatalf("probe calls = %d, want exactly 1", s.calls.Load()-5)
	}
	// the probe failed: open again for another 30 minutes
	ck.t = opened.Add(breakerOpen + 29*time.Minute)
	runConcurrently(50, func() { get() })
	if s.calls.Load() != 6 {
		t.Fatal("breaker did not re-open after a failed probe")
	}
	// a probe that succeeds closes it and resets the failures
	s.set(ok("back"))
	ck.t = opened.Add(2*breakerOpen + time.Second)
	if err := get(); err != nil {
		t.Fatalf("successful probe: %v", err)
	}
	st := c.states[src.Name+"/k"]
	if st.failures != 0 || !st.nextTry.IsZero() {
		t.Fatalf("breaker state after success: failures=%d nextTry=%v", st.failures, st.nextTry)
	}
}

func runConcurrently(n int, f func()) {
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); <-start; f() }()
	}
	close(start)
	wg.Wait()
}

// Row 14: 500 visitors the moment the breaker window ends, three keys: one
// call per key, everyone gets an answer.
func TestFaultRecoveryNoHerd(t *testing.T) {
	var down atomic.Bool
	down.Store(true)
	var perKey sync.Map
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		n, _ := perKey.LoadOrStore(r.URL.Path, new(atomic.Int32))
		n.(*atomic.Int32).Add(1)
		time.Sleep(20 * time.Millisecond) // a visible window for a herd to form in
		if down.Load() {
			w.WriteHeader(503)
			return
		}
		w.Write([]byte("up"))
	})
	c, ck := testClient(t, "")
	src := uniqueSource(s.host(), "fault-herd")
	src.MinInterval = time.Second
	src.HourlyCeiling = 1000
	keys := []string{"a", "b", "c"}
	for i := 0; i < 6; i++ {
		for _, k := range keys {
			c.Get(ctx, src, k, s.srv.URL+"/"+k)
		}
		ck.add(backoffMax + time.Second)
	}
	for _, k := range keys {
		n, _ := perKey.Load("/" + k)
		n.(*atomic.Int32).Store(0)
	}
	down.Store(false)
	var failed atomic.Int32
	var stale atomic.Int32
	runConcurrently(500, func() {
		for _, k := range keys {
			r, err := c.Get(ctx, src, k, s.srv.URL+"/"+k)
			if err != nil || string(r.Body) != "up" {
				failed.Add(1)
			}
			if r.Stale {
				stale.Add(1)
			}
		}
	})
	for _, k := range keys {
		n, _ := perKey.Load("/" + k)
		if got := n.(*atomic.Int32).Load(); got != 1 {
			t.Errorf("key %s: %d calls at recovery, want 1", k, got)
		}
	}
	if failed.Load() != 0 {
		t.Fatalf("%d of 1500 gets did not return the recovered data (stale %d)", failed.Load(), stale.Load())
	}
}

// Row 11: lying and oversized bodies.
func TestFaultOversizeAndLyingLength(t *testing.T) {
	h := hook(t)
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/lie":
			w.Header().Set("Content-Length", "99999999")
			w.Write([]byte("tiny"))
		case "/chunked":
			for i := 0; i < 100; i++ {
				if _, err := w.Write(bytes.Repeat([]byte("x"), 1024)); err != nil {
					return
				}
			}
		default:
			w.Write(bytes.Repeat([]byte("x"), 1025)) // one byte over the 1 KiB limit
		}
	})
	c, ck := testClient(t, "")
	src := uniqueSource(s.host(), "fault-size")
	for _, p := range []string{"/lie", "/chunked", "/plain"} {
		if _, err := c.Get(ctx, src, "k", s.srv.URL+p); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("%s: %v", p, err)
		}
		ck.add(backoffMax)
	}
	if !has(h, "upstream call failed", "over limit") {
		t.Fatal("size rejection not logged")
	}
	if n := counter(t, "blog_upstream_errors_total", map[string]string{"source": "fault-size"}); n != 3 {
		t.Fatalf("errors counted = %v, want 3", n)
	}
}

// Row 12: every redirect form is refused and its target never requested.
func TestFaultRedirectsNeverFollowed(t *testing.T) {
	var landed atomic.Int32
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/landed" {
			landed.Add(1)
			w.Write([]byte("ok"))
			return
		}
		http.Redirect(w, r, r.URL.Query().Get("to"), 301)
	})
	c, ck := testClient(t, "")
	src := uniqueSource(s.host(), "fault-redirect")
	for _, to := range []string{"/landed", "http://" + s.host() + "/landed", "http://other.example.com/landed", "http://" + s.host() + "/landed?x=1#f"} {
		for _, code := range []int{301, 302, 303, 307, 308} {
			s.set(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/landed" {
					landed.Add(1)
					return
				}
				http.Redirect(w, r, to, code)
			})
			if _, err := c.Get(ctx, src, "k", s.srv.URL+"/start"); !errors.Is(err, ErrUnavailable) {
				t.Fatalf("%s %d: %v", to, code, err)
			}
			ck.add(backoffMax)
		}
	}
	if landed.Load() != 0 {
		t.Fatalf("redirect followed %d times", landed.Load())
	}
}

// Row 16, store side: every kind of damaged entry loads as an error, never
// as data, never as a panic.
func TestFaultStoreDamagedEntries(t *testing.T) {
	good := &Entry{Body: []byte("payload"), Fetched: time.Unix(1766800000, 0).UTC(), FreshUntil: time.Unix(1766800300, 0).UTC()}
	meta := func(dir string) map[string]any {
		b, _ := os.ReadFile(filepath.Join(dir, "s--k.json"))
		var m map[string]any
		json.Unmarshal(b, &m)
		return m
	}
	put := func(dir string, m map[string]any) {
		b, _ := json.Marshal(m)
		os.WriteFile(filepath.Join(dir, "s--k.json"), b, 0o600)
	}
	for _, v := range []struct {
		name string
		f    func(t *testing.T, dir string)
	}{
		{"meta-garbage", func(t *testing.T, d string) { os.WriteFile(filepath.Join(d, "s--k.json"), []byte("\x00\x01{"), 0o600) }},
		{"meta-empty", func(t *testing.T, d string) { os.WriteFile(filepath.Join(d, "s--k.json"), nil, 0o600) }},
		{"meta-missing", func(t *testing.T, d string) { os.Remove(filepath.Join(d, "s--k.json")) }},
		{"body-missing", func(t *testing.T, d string) { os.Remove(filepath.Join(d, "s--k.body")) }},
		{"body-shorter", func(t *testing.T, d string) { os.WriteFile(filepath.Join(d, "s--k.body"), []byte("pay"), 0o600) }},
		{"body-longer", func(t *testing.T, d string) { os.WriteFile(filepath.Join(d, "s--k.body"), []byte("payload+"), 0o600) }},
		{"body-same-length-different", func(t *testing.T, d string) { os.WriteFile(filepath.Join(d, "s--k.body"), []byte("payloaD"), 0o600) }},
		{"body-length-lies", func(t *testing.T, d string) { m := meta(d); m["body_len"] = 3; put(d, m) }},
		{"format-missing", func(t *testing.T, d string) { m := meta(d); delete(m, "format"); put(d, m) }},
		{"format-zero", func(t *testing.T, d string) { m := meta(d); m["format"] = 0; put(d, m) }},
		{"format-newer", func(t *testing.T, d string) { m := meta(d); m["format"] = storeFormat + 1; put(d, m) }},
		{"format-wrong-type", func(t *testing.T, d string) { m := meta(d); m["format"] = "one"; put(d, m) }},
	} {
		t.Run(v.name, func(t *testing.T) {
			h := hook(t)
			dir := t.TempDir()
			st := OpenStore(dir)
			if err := st.Save("s", "k", good); err != nil {
				t.Fatal(err)
			}
			if e, err := st.Load("s", "k"); err != nil || string(e.Body) != "payload" {
				t.Fatalf("undamaged entry: %v", err)
			}
			v.f(t, dir)
			for i := 0; i < 5; i++ {
				if e, err := st.Load("s", "k"); err == nil {
					t.Fatalf("damaged entry loaded: %q", e.Body)
				}
			}
			if strings.HasPrefix(v.name, "format") && v.name != "format-wrong-type" {
				n := 0
				for _, e := range h.AllEntries() {
					if strings.Contains(e.Message, "unknown format") {
						n++
					}
				}
				if n != 1 {
					t.Fatalf("unknown format logged %d times, want once", n)
				}
			}
			// the client treats it as cold and overwrites it with the next good fetch
			s := newStub(t, ok("fresh"))
			c, _ := testClient(t, dir)
			r, err := c.Get(ctx, uniqueSource(s.host(), "s"), "k", s.srv.URL)
			if err != nil || string(r.Body) != "fresh" || s.calls.Load() != 1 {
				t.Fatalf("cold start over a damaged entry: %v %q calls=%d", err, r.Body, s.calls.Load())
			}
			if e, err := OpenStore(dir).Load("s", "k"); err != nil || string(e.Body) != "fresh" {
				t.Fatalf("entry not repaired: %v", err)
			}
		})
	}
}

// Row 16: a full disk (injected write error) and a read-only directory.
func TestFaultStoreDiskFullAndReadOnly(t *testing.T) {
	t.Run("write-error-keeps-old-entry-and-memory", func(t *testing.T) {
		h := hook(t)
		dir := t.TempDir()
		s := newStub(t, ok("one"))
		c, ck := testClient(t, dir)
		src := uniqueSource(s.host(), "s")
		if _, err := c.Get(ctx, src, "k", s.srv.URL); err != nil {
			t.Fatal(err)
		}
		old := writeFile
		defer func() { writeFile = old }()
		writeFile = func(path string, b []byte) error {
			return fmt.Errorf("write %s: no space left on device", filepath.Base(path))
		}
		s.set(ok("two"))
		ck.add(6 * time.Minute)
		r, err := c.Get(ctx, src, "k", s.srv.URL)
		if err != nil || string(r.Body) != "two" || r.Stale {
			t.Fatalf("a full disk must not hurt the caller: %v %q stale=%v", err, r.Body, r.Stale)
		}
		if !has(h, "upstream store", "no space left") {
			t.Fatal("failed save not logged")
		}
		// the old entry on disk is whole, not torn
		e, err := OpenStore(dir).Load("s", "k")
		if err != nil || string(e.Body) != "one" {
			t.Fatalf("disk entry after a failed save: %v %q", err, e)
		}
		if m, _ := filepath.Glob(filepath.Join(dir, ".tmp-*")); len(m) != 0 {
			t.Fatalf("temp files left behind: %v", m)
		}
	})
	t.Run("failure-between-body-and-meta-is-torn-not-trusted", func(t *testing.T) {
		dir := t.TempDir()
		st := OpenStore(dir)
		st.Save("s", "k", &Entry{Body: []byte("old-body"), Fetched: time.Unix(1, 0)})
		old := writeFile
		defer func() { writeFile = old }()
		n := 0
		writeFile = func(path string, b []byte) error {
			n++
			if n == 2 { // body written, meta fails
				return errors.New("disk full")
			}
			return writeAtomic(path, b)
		}
		if err := st.Save("s", "k", &Entry{Body: []byte("new-body!!"), Fetched: time.Unix(2, 0)}); err == nil {
			t.Fatal("save error swallowed")
		}
		if e, err := st.Load("s", "k"); err == nil {
			t.Fatalf("new body with old meta was accepted: %q", e.Body)
		}
	})
	t.Run("read-only-dir", func(t *testing.T) {
		if os.Geteuid() == 0 {
			t.Skip("root ignores directory modes")
		}
		h := hook(t)
		dir := filepath.Join(t.TempDir(), "cache")
		os.Mkdir(dir, 0o755)
		os.Chmod(dir, 0o500)
		defer os.Chmod(dir, 0o755)
		st := OpenStore(dir)
		if st.Persistent() {
			t.Fatal("a read-only dir must degrade to memory only")
		}
		if !has(h, "upstream store: memory only", "") {
			t.Fatal("fallback not logged")
		}
		s := newStub(t, ok("data"))
		c, _ := testClient(t, dir)
		if r, err := c.Get(ctx, uniqueSource(s.host(), "s"), "k", s.srv.URL); err != nil || string(r.Body) != "data" {
			t.Fatalf("memory only: %v", err)
		}
	})
	t.Run("dir-turns-read-only-after-start-lock-does-not-block", func(t *testing.T) {
		if os.Geteuid() == 0 {
			t.Skip("root ignores directory modes")
		}
		dir := filepath.Join(t.TempDir(), "cache")
		s := newStub(t, ok("one"))
		c, ck := testClient(t, dir)
		src := uniqueSource(s.host(), "s")
		c.Get(ctx, src, "k", s.srv.URL)
		os.Chmod(dir, 0o500)
		defer os.Chmod(dir, 0o755)
		s.set(ok("two"))
		ck.add(6 * time.Minute)
		r, err := c.Get(ctx, src, "k", s.srv.URL)
		if err != nil || string(r.Body) != "two" {
			t.Fatalf("a lock file that cannot be created must not stop fetching: %v %q stale=%v", err, r.Body, r.Stale)
		}
	})
}
