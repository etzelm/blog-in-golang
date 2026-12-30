package pagecache

import (
	"bytes"
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) Add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

func newClock() *clock { return &clock{t: time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)} }

// page is a handler whose body, status and headers the test controls.
type page struct {
	calls  atomic.Int32
	status atomic.Int32
	body   atomic.Value // string
	gate   chan struct{}
	setHdr func(c *gin.Context)
}

func newPage(body string) *page {
	p := &page{}
	p.status.Store(200)
	p.body.Store(body)
	return p
}

func (p *page) handle(c *gin.Context) {
	p.calls.Add(1)
	if p.gate != nil {
		<-p.gate
	}
	c.Header("Cache-Control", "public, max-age=0, s-maxage=31536000, must-revalidate")
	if p.setHdr != nil {
		p.setHdr(c)
	}
	b := p.body.Load().(string)
	c.Status(int(p.status.Load()))
	c.Header("Content-Type", "text/html; charset=utf-8")
	// Write in chunks, as html/template does.
	for i := 0; i < len(b); i += 100 {
		end := min(i+100, len(b))
		_, _ = c.Writer.Write([]byte(b[i:end]))
	}
}

func server(t *testing.T, pc *Cache, p *page) *httptest.Server {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(gin.RecoveryWithWriter(io.Discard))
	r.Use(func(c *gin.Context) { c.Header("X-Frame-Options", "DENY"); c.Next() })
	h := []gin.HandlerFunc{pc.Handler(), p.handle}
	r.GET("/page/*rest", h...)
	r.HEAD("/page/*rest", h...)
	r.GET("/panic", pc.Handler(), func(c *gin.Context) { panic("boom") })
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

type resp struct {
	status int
	h      http.Header
	wire   []byte
	body   []byte
}

func do(t *testing.T, method, url string, hdr map[string]string) resp {
	t.Helper()
	req, _ := http.NewRequest(method, url, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	cl := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	res, err := cl.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	wire, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("%s %s: body: %v", method, url, err)
	}
	out := resp{status: res.StatusCode, h: res.Header, wire: wire, body: wire}
	if res.Header.Get("Content-Encoding") == "gzip" && len(wire) > 0 {
		zr, err := gzip.NewReader(bytes.NewReader(wire))
		if err != nil {
			t.Fatal(err)
		}
		out.body, _ = io.ReadAll(zr)
	}
	return out
}

var gz = map[string]string{"Accept-Encoding": "gzip, deflate, br"}

func longBody(tag string) string { return strings.Repeat("<p>"+tag+" résumé page</p>\n", 200) }

func TestHitAfterMissRendersOnce(t *testing.T) {
	pc := New(Options{})
	p := newPage(longBody("a"))
	srv := server(t, pc, p)
	r1 := do(t, "GET", srv.URL+"/page/a", nil)
	r2 := do(t, "GET", srv.URL+"/page/a", nil)
	if p.calls.Load() != 1 {
		t.Fatalf("handler ran %d times, want 1", p.calls.Load())
	}
	if r1.h.Get(HeaderState) != "miss" || r2.h.Get(HeaderState) != "hit" {
		t.Errorf("states %q, %q", r1.h.Get(HeaderState), r2.h.Get(HeaderState))
	}
	if string(r2.body) != longBody("a") || r2.h.Get("X-Frame-Options") != "DENY" {
		t.Errorf("hit body %d bytes, XFO %q", len(r2.body), r2.h.Get("X-Frame-Options"))
	}
	if pc.Len() != 1 || pc.Bytes() <= len(longBody("a")) {
		t.Errorf("Len %d Bytes %d", pc.Len(), pc.Bytes())
	}
}

func TestGzipAndPlainClientsGetMatchingBodies(t *testing.T) {
	for _, order := range [][]bool{{true, false, true, false}, {false, true, false, true}} {
		pc := New(Options{})
		p := newPage(longBody("b"))
		srv := server(t, pc, p)
		for i, useGz := range order {
			var h map[string]string
			if useGz {
				h = gz
			}
			r := do(t, "GET", srv.URL+"/page/b", h)
			if string(r.body) != longBody("b") {
				t.Fatalf("order %v step %d: body %d bytes", order, i, len(r.body))
			}
			if cl, _ := strconv.Atoi(r.h.Get("Content-Length")); cl != len(r.wire) {
				t.Errorf("order %v step %d: Content-Length %d, wire %d", order, i, cl, len(r.wire))
			}
			if useGz != (r.h.Get("Content-Encoding") == "gzip") {
				t.Errorf("order %v step %d: Content-Encoding %q", order, i, r.h.Get("Content-Encoding"))
			}
			if vs := r.h.Values("Vary"); len(vs) != 1 || vs[0] != "Accept-Encoding" {
				t.Errorf("order %v step %d: Vary %q", order, i, vs)
			}
		}
	}
}

func TestAcceptsGzip(t *testing.T) {
	cases := map[string]bool{
		"": false, "gzip": true, "GZIP": true, "br, gzip;q=0.5": true, "gzip;q=0": false,
		"*": true, "*;q=0": false, "identity": false, "x-gzip": true, "deflate, *": true, "gzip;q=0, *": false,
	}
	for ae, want := range cases {
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set("Accept-Encoding", ae)
		if got := AcceptsGzip(r); got != want {
			t.Errorf("AcceptsGzip(%q) = %v, want %v", ae, got, want)
		}
	}
}

func TestSingleFlightRendersOncePerKey(t *testing.T) {
	pc := New(Options{})
	p := newPage(longBody("c"))
	p.gate = make(chan struct{})
	srv := server(t, pc, p)
	const n = 12
	var wg sync.WaitGroup
	bodies := make([][]byte, n)
	states := make([]string, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			r := do(t, "GET", srv.URL+"/page/c", nil)
			bodies[i], states[i] = r.body, r.h.Get(HeaderState)
		}(i)
	}
	// Wait (bounded) until one request renders and the rest wait on it.
	deadline := time.Now().Add(10 * time.Second)
	for (p.calls.Load() != 1 || pc.waiting.Load() != n-1) && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if p.calls.Load() != 1 || pc.waiting.Load() != n-1 {
		t.Fatalf("calls %d waiting %d", p.calls.Load(), pc.waiting.Load())
	}
	close(p.gate)
	wg.Wait()
	coalesced := 0
	for i := range bodies {
		if string(bodies[i]) != longBody("c") {
			t.Errorf("request %d: %d bytes", i, len(bodies[i]))
		}
		if states[i] == "coalesced" {
			coalesced++
		}
	}
	if p.calls.Load() != 1 || coalesced != n-1 {
		t.Errorf("handler ran %d times, %d coalesced", p.calls.Load(), coalesced)
	}
}

func TestWaiterWhoseLeaderFailedRendersItself(t *testing.T) {
	pc := New(Options{})
	p := newPage("not found")
	p.status.Store(404)
	p.gate = make(chan struct{})
	srv := server(t, pc, p)
	var wg sync.WaitGroup
	codes := make([]int, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) { defer wg.Done(); codes[i] = do(t, "GET", srv.URL+"/page/x", nil).status }(i)
	}
	deadline := time.Now().Add(10 * time.Second)
	for (p.calls.Load() != 1 || pc.waiting.Load() != 1) && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	close(p.gate)
	wg.Wait()
	if codes[0] != 404 || codes[1] != 404 || p.calls.Load() != 2 || pc.Len() != 0 {
		t.Errorf("codes %v calls %d len %d", codes, p.calls.Load(), pc.Len())
	}
}

func TestWaiterGivesUpWhenItsRequestIsCancelled(t *testing.T) {
	pc := New(Options{})
	p := newPage(longBody("w"))
	p.gate = make(chan struct{})
	srv := server(t, pc, p)
	leaderDone := make(chan struct{})
	go func() { defer close(leaderDone); _ = do(t, "GET", srv.URL+"/page/w", nil) }()
	deadline := time.Now().Add(10 * time.Second)
	for p.calls.Load() != 1 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/page/w", nil)
	errc := make(chan error, 1)
	go func() {
		_, err := http.DefaultClient.Do(req)
		errc <- err
	}()
	for pc.waiting.Load() != 1 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	cancel()
	if err := <-errc; err == nil {
		t.Error("cancelled request returned no error")
	}
	for pc.waiting.Load() != 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if pc.waiting.Load() != 0 {
		t.Error("waiter still blocked after its request was cancelled")
	}
	close(p.gate)
	<-leaderDone
}

func TestTTLExpiryRerenders(t *testing.T) {
	clk := newClock()
	pc := New(Options{TTL: time.Hour, Now: clk.Now})
	p := newPage(longBody("v1"))
	srv := server(t, pc, p)
	do(t, "GET", srv.URL+"/page/t", nil)
	p.body.Store(longBody("v2"))
	clk.Add(59 * time.Minute)
	if r := do(t, "GET", srv.URL+"/page/t", nil); string(r.body) != longBody("v1") {
		t.Error("entry expired before its TTL")
	}
	clk.Add(2 * time.Minute)
	if r := do(t, "GET", srv.URL+"/page/t", nil); string(r.body) != longBody("v2") || r.h.Get(HeaderState) != "miss" {
		t.Errorf("after TTL: state %q", r.h.Get(HeaderState))
	}
}

func TestStaleServedOn5xxWithinMaxStaleOnly(t *testing.T) {
	clk := newClock()
	pc := New(Options{TTL: time.Hour, MaxStale: 24 * time.Hour, Now: clk.Now})
	p := newPage(longBody("good"))
	srv := server(t, pc, p)
	do(t, "GET", srv.URL+"/page/s", nil)
	p.status.Store(503)
	p.body.Store("unavailable")
	p.setHdr = func(c *gin.Context) { c.Header("Cache-Control", "no-store") }
	clk.Add(2 * time.Hour)
	r := do(t, "GET", srv.URL+"/page/s", nil)
	if r.status != 200 || string(r.body) != longBody("good") || r.h.Get(HeaderState) != "stale" {
		t.Errorf("stale: %d %q %d bytes", r.status, r.h.Get(HeaderState), len(r.body))
	}
	if r.h.Get("Cache-Control") != StaleCacheControl {
		t.Errorf("stale Cache-Control %q", r.h.Get("Cache-Control"))
	}
	clk.Add(24 * time.Hour)
	r = do(t, "GET", srv.URL+"/page/s", nil)
	if r.status != 503 || r.h.Get("Cache-Control") != "no-store" {
		t.Errorf("past MaxStale: %d %q", r.status, r.h.Get("Cache-Control"))
	}
	// A 4xx is a real answer, never replaced by a stale page.
	p.status.Store(200)
	p.setHdr = nil
	p.body.Store(longBody("good"))
	do(t, "GET", srv.URL+"/page/s4", nil)
	p.status.Store(404)
	clk.Add(2 * time.Hour)
	if r := do(t, "GET", srv.URL+"/page/s4", nil); r.status != 404 {
		t.Errorf("4xx replaced by stale: %d", r.status)
	}
}

// waitOnLeader starts n requests for path, waits (bounded) until one renders
// and the rest wait on it, releases the render and returns the responses.
func waitOnLeader(t *testing.T, pc *Cache, p *page, srv *httptest.Server, path string, n int) []resp {
	t.Helper()
	p.gate = make(chan struct{})
	defer func() { p.gate = nil }()
	start := p.calls.Load()
	out := make([]resp, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) { defer wg.Done(); out[i] = do(t, "GET", srv.URL+path, nil) }(i)
	}
	deadline := time.Now().Add(10 * time.Second)
	for (p.calls.Load()-start != 1 || pc.waiting.Load() != int32(n-1)) && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if p.calls.Load()-start != 1 || pc.waiting.Load() != int32(n-1) {
		t.Fatalf("calls %d waiting %d", p.calls.Load()-start, pc.waiting.Load())
	}
	close(p.gate)
	wg.Wait()
	return out
}

func TestWaitersShareTheLeadersOutageResponse(t *testing.T) {
	pc := New(Options{})
	p := newPage(longBody("partial"))
	p.setHdr = func(c *gin.Context) { MarkDegraded(c) }
	srv := server(t, pc, p)
	for i, r := range waitOnLeader(t, pc, p, srv, "/page/o", 10) {
		if r.status != 200 || string(r.body) != longBody("partial") || r.h.Get("Cache-Control") != "no-store" || r.h.Get(HeaderState) != "degraded" {
			t.Errorf("request %d: %d %q %q %d bytes", i, r.status, r.h.Get("Cache-Control"), r.h.Get(HeaderState), len(r.body))
		}
	}
	if p.calls.Load() != 1 || pc.Len() != 0 {
		t.Errorf("handler ran %d times, len %d", p.calls.Load(), pc.Len())
	}
	// A 5xx is shared the same way and is never cacheable downstream.
	p.setHdr = nil
	p.status.Store(503)
	for i, r := range waitOnLeader(t, pc, p, srv, "/page/o5", 4) {
		if r.status != 503 || r.h.Get("Cache-Control") != "no-store" {
			t.Errorf("5xx request %d: %d %q", i, r.status, r.h.Get("Cache-Control"))
		}
	}
	if p.calls.Load() != 2 {
		t.Errorf("handler ran %d times in total, want 2", p.calls.Load())
	}
	// A failure that carries a cookie is per request: waiters render alone.
	p.setHdr = func(c *gin.Context) { c.Header("Set-Cookie", "s=1") }
	waitOnLeader(t, pc, p, srv, "/page/oc", 2)
	if p.calls.Load() != 4 {
		t.Errorf("handler ran %d times in total, want 4", p.calls.Load())
	}
}

func TestWaitersShareTheStalePageWhenTheLeaderFails(t *testing.T) {
	clk := newClock()
	pc := New(Options{TTL: time.Hour, MaxStale: time.Hour, Now: clk.Now})
	p := newPage(longBody("whole"))
	srv := server(t, pc, p)
	do(t, "GET", srv.URL+"/page/s", nil)
	clk.Add(90 * time.Minute)
	p.status.Store(500)
	for i, r := range waitOnLeader(t, pc, p, srv, "/page/s", 6) {
		if r.status != 200 || string(r.body) != longBody("whole") || r.h.Get(HeaderState) != "stale" {
			t.Errorf("request %d: %d %q %d bytes", i, r.status, r.h.Get(HeaderState), len(r.body))
		}
	}
	if p.calls.Load() != 2 {
		t.Errorf("handler ran %d times, want 2", p.calls.Load())
	}
}

func TestDegradedResponsesAreNeverStoredAndPreferAStoredPage(t *testing.T) {
	clk := newClock()
	var results []Result
	pc := New(Options{TTL: time.Hour, MaxStale: time.Hour, Now: clk.Now, Observe: func(r Result) { results = append(results, r) }})
	p := newPage(longBody("degraded"))
	degrade := atomic.Bool{}
	p.setHdr = func(c *gin.Context) {
		if degrade.Load() {
			MarkDegraded(c)
		}
	}
	srv := server(t, pc, p)
	// Nothing stored: the degraded page goes out no-store and is not kept.
	degrade.Store(true)
	r := do(t, "GET", srv.URL+"/page/d", nil)
	if r.status != 200 || r.h.Get("Cache-Control") != "no-store" || r.h.Get(HeaderState) != "degraded" || pc.Len() != 0 {
		t.Fatalf("cold degraded: %d %q %q len %d", r.status, r.h.Get("Cache-Control"), r.h.Get(HeaderState), pc.Len())
	}
	// Healthy render is stored; a later degraded render after the TTL serves
	// the stored page as stale instead.
	degrade.Store(false)
	p.body.Store(longBody("whole"))
	do(t, "GET", srv.URL+"/page/d", nil)
	degrade.Store(true)
	p.body.Store(longBody("partial"))
	clk.Add(90 * time.Minute)
	r = do(t, "GET", srv.URL+"/page/d", nil)
	if string(r.body) != longBody("whole") || r.h.Get(HeaderState) != "stale" {
		t.Errorf("degraded with a stored page: state %q, body %d bytes", r.h.Get(HeaderState), len(r.body))
	}
	// Session requests that render degraded are marked no-store too.
	r = do(t, "GET", srv.URL+"/page/d", map[string]string{"Authorization": "Bearer x"})
	if r.h.Get("Cache-Control") != "no-store" || r.h.Get(HeaderState) != "bypass" {
		t.Errorf("bypass degraded: %q %q", r.h.Get("Cache-Control"), r.h.Get(HeaderState))
	}
	want := []Result{Degraded, Miss, Stale, Bypass}
	if fmt.Sprint(results) != fmt.Sprint(want) {
		t.Errorf("results %v, want %v", results, want)
	}
}

func TestOnlyCleanSuccessesAreStored(t *testing.T) {
	cases := []struct {
		name   string
		status int
		hdr    func(c *gin.Context)
	}{
		{"404", 404, nil},
		{"500", 500, nil},
		{"301", 301, nil},
		{"set-cookie", 200, func(c *gin.Context) { c.SetCookie("user", "a", 60, "/", "", true, true) }},
		{"no-store", 200, func(c *gin.Context) { c.Header("Cache-Control", "no-store") }},
		{"private", 200, func(c *gin.Context) { c.Header("Cache-Control", "private, max-age=0") }},
	}
	for _, tc := range cases {
		pc := New(Options{})
		p := newPage(longBody(tc.name))
		p.status.Store(int32(tc.status))
		p.setHdr = tc.hdr
		srv := server(t, pc, p)
		do(t, "GET", srv.URL+"/page/n", nil)
		do(t, "GET", srv.URL+"/page/n", nil)
		if pc.Len() != 0 || p.calls.Load() != 2 {
			t.Errorf("%s: stored %d entries, handler ran %d times", tc.name, pc.Len(), p.calls.Load())
		}
	}
}

func TestStoredHeadersAreAllowListed(t *testing.T) {
	pc := New(Options{})
	p := newPage(longBody("h"))
	p.setHdr = func(c *gin.Context) {
		c.Header("X-Request-Secret", "per-request")
		c.Header("Content-Encoding", "br")
		c.Header("Content-Length", "1")
	}
	srv := server(t, pc, p)
	do(t, "GET", srv.URL+"/page/h", nil)
	r := do(t, "GET", srv.URL+"/page/h", nil)
	if r.h.Get("X-Request-Secret") != "" || r.h.Get("Content-Encoding") != "" || string(r.body) != longBody("h") {
		t.Errorf("hit replayed request headers: %v", r.h)
	}
	if r.h.Get("Content-Type") != "text/html; charset=utf-8" || !strings.Contains(r.h.Get("Cache-Control"), "s-maxage") {
		t.Errorf("allowed headers missing: %v", r.h)
	}
}

func TestSessionRequestsBypassTheCache(t *testing.T) {
	pc := New(Options{BypassCookies: []string{"userToken"}})
	p := newPage(longBody("s"))
	srv := server(t, pc, p)
	for _, h := range []map[string]string{{"Cookie": "userToken=abc"}, {"Authorization": "Bearer x"}} {
		r := do(t, "GET", srv.URL+"/page/b", h)
		if r.h.Get(HeaderState) != "bypass" || string(r.body) != longBody("s") {
			t.Errorf("%v: state %q", h, r.h.Get(HeaderState))
		}
	}
	if pc.Len() != 0 {
		t.Errorf("session responses stored: %d", pc.Len())
	}
	// An empty or unrelated cookie does not bypass.
	if r := do(t, "GET", srv.URL+"/page/b", map[string]string{"Cookie": "theme=dark"}); r.h.Get(HeaderState) != "miss" {
		t.Errorf("unrelated cookie: %q", r.h.Get(HeaderState))
	}
}

func TestKeyIgnoresQueryUnlessAllowListed(t *testing.T) {
	pc := New(Options{})
	for i := 0; i < 50; i++ {
		r := httptest.NewRequest("GET", fmt.Sprintf("/posts?x=%d&utm_source=y", i), nil)
		if k := pc.Key(r); k != "GET /posts" {
			t.Fatalf("key %q", k)
		}
	}
	pa := New(Options{AllowQuery: []string{"page", "tag"}})
	a := pa.Key(httptest.NewRequest("GET", "/posts?tag=b&tag=a&page=2&x=1", nil))
	b := pa.Key(httptest.NewRequest("GET", "/posts?page=2&tag=a&tag=b", nil))
	if a != b || a != "GET /posts?page=2&tag=a&tag=b" {
		t.Errorf("allow-listed keys %q %q", a, b)
	}
	if k := pa.Key(httptest.NewRequest("GET", "/posts?x=1", nil)); k != "GET /posts" {
		t.Errorf("unlisted only: %q", k)
	}
	if k := pc.Key(httptest.NewRequest("HEAD", "/a/../posts/", nil)); k != "GET /posts" {
		t.Errorf("HEAD/clean key %q", k)
	}
}

func TestManyDistinctPathsStayBounded(t *testing.T) {
	var lastEntries, lastBytes int
	pc := New(Options{MaxEntries: 16, MaxBytes: 1 << 20, OnSize: func(e, b int) { lastEntries, lastBytes = e, b }})
	p := newPage(longBody("m"))
	srv := server(t, pc, p)
	for i := 0; i < 200; i++ {
		do(t, "GET", fmt.Sprintf("%s/page/%d?q=%d", srv.URL, i, i), nil)
	}
	if pc.Len() != 16 || lastEntries != 16 || lastBytes != pc.Bytes() {
		t.Errorf("Len %d, OnSize %d/%d, Bytes %d", pc.Len(), lastEntries, lastBytes, pc.Bytes())
	}
	// Least recently used goes first: /page/199 is kept, /page/0 is gone.
	if r := do(t, "GET", srv.URL+"/page/199", nil); r.h.Get(HeaderState) != "hit" {
		t.Errorf("most recent entry evicted")
	}
	if r := do(t, "GET", srv.URL+"/page/0", nil); r.h.Get(HeaderState) != "miss" {
		t.Errorf("oldest entry kept")
	}
	// Byte bound: entries larger than MaxBytes are served but not kept.
	small := New(Options{MaxBytes: 1000})
	srv2 := server(t, small, newPage(longBody("big")))
	if r := do(t, "GET", srv2.URL+"/page/big", nil); string(r.body) != longBody("big") || small.Len() != 0 {
		t.Errorf("oversized entry: %d bytes served, Len %d", len(r.body), small.Len())
	}
}

func TestETagAndNotModified(t *testing.T) {
	pc := New(Options{})
	p := newPage(longBody("e"))
	srv := server(t, pc, p)
	plain := do(t, "GET", srv.URL+"/page/e", nil)
	zipped := do(t, "GET", srv.URL+"/page/e", gz)
	if plain.h.Get("ETag") == "" || plain.h.Get("ETag") == zipped.h.Get("ETag") {
		t.Fatalf("ETags %q %q", plain.h.Get("ETag"), zipped.h.Get("ETag"))
	}
	for _, tag := range []string{plain.h.Get("ETag"), zipped.h.Get("ETag"), "W/" + plain.h.Get("ETag"), `"other", *`} {
		r := do(t, "GET", srv.URL+"/page/e", map[string]string{"If-None-Match": tag, "Accept-Encoding": "gzip"})
		if r.status != 304 || len(r.wire) != 0 || r.h.Get("Content-Encoding") != "" || r.h.Get("Vary") != "Accept-Encoding" {
			t.Errorf("If-None-Match %s: %d, %d bytes, %v", tag, r.status, len(r.wire), r.h)
		}
	}
	if r := do(t, "GET", srv.URL+"/page/e", map[string]string{"If-None-Match": `"nope"`}); r.status != 200 {
		t.Errorf("non-matching tag: %d", r.status)
	}
}

func TestHEADSendsHeadersOnly(t *testing.T) {
	pc := New(Options{})
	p := newPage(longBody("head"))
	srv := server(t, pc, p)
	h1 := do(t, "HEAD", srv.URL+"/page/h", nil) // miss, stores the GET entry
	g := do(t, "GET", srv.URL+"/page/h", nil)   // hit
	h2 := do(t, "HEAD", srv.URL+"/page/h", gz)
	gg := do(t, "GET", srv.URL+"/page/h", gz)
	if len(h1.wire) != 0 || len(h2.wire) != 0 || g.h.Get(HeaderState) != "hit" || p.calls.Load() != 1 {
		t.Fatalf("HEAD body %d/%d, GET state %q, calls %d", len(h1.wire), len(h2.wire), g.h.Get(HeaderState), p.calls.Load())
	}
	if h1.h.Get("Content-Length") != strconv.Itoa(len(g.wire)) || h2.h.Get("Content-Length") != strconv.Itoa(len(gg.wire)) {
		t.Errorf("HEAD Content-Length %s/%s, GET %d/%d", h1.h.Get("Content-Length"), h2.h.Get("Content-Length"), len(g.wire), len(gg.wire))
	}
}

func TestPurgeAndInvalidate(t *testing.T) {
	var sizes []int
	pc := New(Options{AllowQuery: []string{"page"}, OnSize: func(e, _ int) { sizes = append(sizes, e) }})
	p := newPage(longBody("p"))
	srv := server(t, pc, p)
	for _, u := range []string{"/page/a", "/page/a?page=2", "/page/b"} {
		do(t, "GET", srv.URL+u, nil)
	}
	pc.Invalidate("/page/a")
	if pc.Len() != 1 {
		t.Fatalf("after Invalidate: %d", pc.Len())
	}
	pc.Purge()
	if pc.Len() != 0 || pc.Bytes() != 0 || sizes[len(sizes)-1] != 0 {
		t.Errorf("after Purge: %d entries %d bytes", pc.Len(), pc.Bytes())
	}
	if r := do(t, "GET", srv.URL+"/page/b", nil); r.h.Get(HeaderState) != "miss" {
		t.Errorf("purged page served as %q", r.h.Get(HeaderState))
	}
}

func TestExpireRendersAgainButKeepsTheOldPage(t *testing.T) {
	clk := newClock()
	pc := New(Options{AllowQuery: []string{"page"}, TTL: time.Hour, MaxStale: 24 * time.Hour, Now: clk.Now})
	p := newPage(longBody("old"))
	srv := server(t, pc, p)
	for _, u := range []string{"/page/a", "/page/a?page=2", "/page/ab"} {
		do(t, "GET", srv.URL+u, nil)
	}
	size := pc.Bytes()
	clk.Add(time.Minute)
	pc.Expire("/page/a")
	pc.Expire("/page/none")
	if pc.Len() != 3 || pc.Bytes() != size {
		t.Errorf("after Expire: %d entries, %d bytes, want 3 and %d", pc.Len(), pc.Bytes(), size)
	}
	p.body.Store(longBody("new"))
	p.status.Store(500)
	if r := do(t, "GET", srv.URL+"/page/a", nil); r.h.Get(HeaderState) != "stale" || string(r.body) != longBody("old") {
		t.Errorf("failed render: %q", r.h.Get(HeaderState))
	}
	p.status.Store(200)
	for u, want := range map[string]string{"/page/a": "new", "/page/a?page=2": "new", "/page/ab": "old"} {
		if r := do(t, "GET", srv.URL+u, nil); string(r.body) != longBody(want) {
			t.Errorf("%s is not the %s page (%s)", u, want, r.h.Get(HeaderState))
		}
	}
	if pc.Len() != 3 || pc.Bytes() != size {
		t.Errorf("after the renders: %d entries, %d bytes, want 3 and %d", pc.Len(), pc.Bytes(), size)
	}
	// Expiring twice, or after the hour, does not shorten the time a page may be served stale.
	clk.Add(2 * time.Hour)
	pc.Expire("/page/a")
	p.status.Store(500)
	clk.Add(22*time.Hour + 30*time.Minute)
	if r := do(t, "GET", srv.URL+"/page/a", nil); r.h.Get(HeaderState) != "stale" {
		t.Errorf("within MaxStale: %q", r.h.Get(HeaderState))
	}
}

func TestPanicInHandlerLeavesNoStuckFlight(t *testing.T) {
	pc := New(Options{})
	srv := server(t, pc, newPage("x"))
	for i := 0; i < 2; i++ {
		if r := do(t, "GET", srv.URL+"/panic", nil); r.status != 500 {
			t.Errorf("panic request %d: %d", i, r.status)
		}
	}
	pc.mu.Lock()
	n := len(pc.inflight)
	pc.mu.Unlock()
	if n != 0 || pc.Len() != 0 {
		t.Errorf("inflight %d entries %d after panics", n, pc.Len())
	}
}

func TestNonGetMethodsPassThrough(t *testing.T) {
	pc := New(Options{})
	gin.SetMode(gin.TestMode)
	r := gin.New()
	calls := 0
	r.POST("/form", pc.Handler(), func(c *gin.Context) { calls++; c.String(200, "ok") })
	srv := httptest.NewServer(r)
	defer srv.Close()
	for i := 0; i < 2; i++ {
		res, err := http.Post(srv.URL+"/form", "text/plain", nil)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
	}
	if calls != 2 || pc.Len() != 0 {
		t.Errorf("POST calls %d, entries %d", calls, pc.Len())
	}
}

func TestDefaults(t *testing.T) {
	pc := New(Options{MaxStale: -1})
	if pc.opt.MaxEntries != 128 || pc.opt.MaxBytes != 16<<20 || pc.opt.TTL != time.Hour || pc.opt.MaxStale != 0 || pc.opt.MinGzip != 512 {
		t.Errorf("defaults %+v", pc.opt)
	}
	if New(Options{}).opt.MaxStale != 7*24*time.Hour {
		t.Error("default MaxStale")
	}
}

// stuckWriter is a client that takes no bytes until it is let go.
type stuckWriter struct {
	*httptest.ResponseRecorder
	writing chan struct{}
	letGo   chan struct{}
	once    sync.Once
}

func (w *stuckWriter) Write(b []byte) (int, error) {
	w.once.Do(func() { close(w.writing) })
	<-w.letGo
	return w.ResponseRecorder.Write(b)
}

// The requests that wait for a render get the page once it exists, not once
// the client that asked first has read all of it.
func TestSlowLeaderDoesNotHoldTheOthers(t *testing.T) {
	pc := New(Options{})
	p := newPage(longBody("s"))
	p.gate = make(chan struct{})
	h := server(t, pc, p).Config.Handler
	leader := &stuckWriter{ResponseRecorder: httptest.NewRecorder(), writing: make(chan struct{}), letGo: make(chan struct{})}
	leaderDone := make(chan struct{})
	go func() { defer close(leaderDone); h.ServeHTTP(leader, httptest.NewRequest("GET", "/page/s", nil)) }()
	for p.calls.Load() != 1 {
		time.Sleep(time.Millisecond)
	}
	waiter := httptest.NewRecorder()
	waiterDone := make(chan struct{})
	go func() { defer close(waiterDone); h.ServeHTTP(waiter, httptest.NewRequest("GET", "/page/s", nil)) }()
	for pc.waiting.Load() != 1 {
		time.Sleep(time.Millisecond)
	}
	close(p.gate)
	<-leader.writing
	select {
	case <-waiterDone:
	case <-time.After(5 * time.Second):
		t.Fatal("the waiter waits for the leader's client")
	}
	if waiter.Body.String() != longBody("s") || waiter.Header().Get(HeaderState) != "coalesced" {
		t.Errorf("waiter: %d bytes, %q", waiter.Body.Len(), waiter.Header().Get(HeaderState))
	}
	close(leader.letGo)
	<-leaderDone
	if leader.Body.String() != longBody("s") {
		t.Errorf("leader: %d bytes", leader.Body.Len())
	}
}
