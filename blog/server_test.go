package main

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/ddbfake"
	"github.com/etzelm/blog-in-golang/src/handlers"
	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/pagecache"
	"github.com/etzelm/blog-in-golang/src/view"
	"github.com/gin-gonic/gin"
	"github.com/prometheus/client_golang/prometheus/testutil"
)

// A failed start must not end the test binary (the main() tests start the
// server with deliberately incomplete environments).
func TestMain(m *testing.M) {
	exit = func(int) {}
	os.Exit(m.Run())
}

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestLoadConfig(t *testing.T) {
	cases := []struct {
		name    string
		env     map[string]string
		wantErr string
		tls     bool
		addr    string
	}{
		{"default plain", map[string]string{}, "", false, ":8080"},
		{"local with port", map[string]string{"DEPLOYMENT": "local", "PORT": "9000"}, "", false, ":9000"},
		{"GCP", map[string]string{"DEPLOYMENT": "GCP", "DOMAIN": "example.org"}, "", true, ":8080"},
		{"NAS without domain", map[string]string{"DEPLOYMENT": "NAS"}, "needs DOMAIN", false, ""},
		{"unknown deployment", map[string]string{"DEPLOYMENT": "prod"}, "is not one of", false, ""},
		{"bad port", map[string]string{"PORT": "http"}, "not a TCP port", false, ""},
		{"port zero", map[string]string{"PORT": "0"}, "not a TCP port", false, ""},
		{"bad grace", map[string]string{"SHUTDOWN_GRACE": "soon"}, "SHUTDOWN_GRACE", false, ""},
	}
	for _, tc := range cases {
		cfg, _, err := loadConfig(env(tc.env))
		if tc.wantErr != "" {
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Errorf("%s: err %v, want %q", tc.name, err, tc.wantErr)
			}
			continue
		}
		if err != nil || cfg.tls != tc.tls || cfg.addr != tc.addr {
			t.Errorf("%s: %+v %v", tc.name, cfg, err)
		}
	}
	cfg, _, _ := loadConfig(env(map[string]string{"SHUTDOWN_GRACE": "3s"}))
	if cfg.grace != 3*time.Second {
		t.Errorf("grace %s", cfg.grace)
	}
}

func TestLoadConfigWarnsAndDegrades(t *testing.T) {
	_, warn, err := loadConfig(env(map[string]string{"ENV_NAME": "prod"}))
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(warn, "\n")
	for _, want := range []string{"AWS credentials are not set", "METRICS_TOKEN is not set in prod"} {
		if !strings.Contains(joined, want) {
			t.Errorf("warnings lack %q: %v", want, warn)
		}
	}
	_, warn, _ = loadConfig(env(map[string]string{"AWS_ACCESS_KEY_ID": "a", "AWS_SECRET_ACCESS_KEY": "b", "ENV_NAME": "dev"}))
	if len(warn) != 0 {
		t.Errorf("healthy env warned: %v", warn)
	}
}

func TestLoadConfigWarnsWhenResumeIsBroken(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "data", "resume.json"), []byte("{broken"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Chdir(dir)
	_, warn, err := loadConfig(env(map[string]string{"AWS_ACCESS_KEY_ID": "a", "AWS_SECRET_ACCESS_KEY": "b"}))
	if err != nil || len(warn) != 1 || !strings.Contains(warn[0], "résumé data does not load") {
		t.Errorf("warn %v err %v", warn, err)
	}
}

func TestNewEngineTemplateFailures(t *testing.T) {
	silenceLogrus(t)
	gin.SetMode(gin.TestMode)
	if _, _, err := newEngine(filepath.Join(t.TempDir(), "*")); err == nil || !strings.Contains(err.Error(), "no templates") {
		t.Errorf("missing templates: %v", err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "bad.html"), []byte("{{ if }"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := newEngine(filepath.Join(dir, "*")); err == nil || !strings.Contains(err.Error(), "do not parse") {
		t.Errorf("broken template: %v", err)
	}
	e, pages, err := newEngine("templates/*")
	if err != nil || e == nil || pages == nil {
		t.Fatalf("real templates: %v", err)
	}
}

func TestPanicGives500PageAndServerKeepsServing(t *testing.T) {
	silenceLogrus(t)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(recoveryMiddleware())
	r.SetFuncMap(view.Funcs())
	r.LoadHTMLGlob("templates/*")
	r.GET("/boom", func(c *gin.Context) { panic("injected") })
	r.GET("/half", func(c *gin.Context) { c.String(200, "partial"); panic("after write") })
	r.GET("/ok", func(c *gin.Context) { c.String(200, "fine") })
	srv := httptest.NewServer(r)
	defer srv.Close()
	before := testutil.ToFloat64(panicsTotal)
	res, err := http.Get(srv.URL + "/boom")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 500 || !bytes.Contains(body, []byte("500")) || res.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("panic: %d, no-store %q, body %d bytes", res.StatusCode, res.Header.Get("Cache-Control"), len(body))
	}
	if res, err := http.Get(srv.URL + "/half"); err == nil {
		res.Body.Close()
	}
	if got := testutil.ToFloat64(panicsTotal) - before; got != 2 {
		t.Errorf("blog_panics_total grew by %v, want 2", got)
	}
	res, err = http.Get(srv.URL + "/ok")
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("after panics: %v", err)
	}
	res.Body.Close()
}

func TestNewServerLimits(t *testing.T) {
	s := newServer(http.NotFoundHandler())
	if s.ReadHeaderTimeout != readHeaderTimeout || s.ReadTimeout != readTimeout || s.WriteTimeout != writeTimeout ||
		s.IdleTimeout != idleTimeout || s.MaxHeaderBytes != maxHeaderBytes || s.ReadHeaderTimeout <= 0 {
		t.Errorf("limits %+v", s)
	}
}

// slowHandler blocks each request until release is closed.
type slowHandler struct {
	started chan struct{}
	release chan struct{}
	served  atomic.Int32
}

func (h *slowHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.started <- struct{}{}
	<-h.release
	h.served.Add(1)
	_, _ = w.Write([]byte("done"))
}

func TestServeDrainsInFlightRequestsOnShutdown(t *testing.T) {
	silenceLogrus(t)
	h := &slowHandler{started: make(chan struct{}, 1), release: make(chan struct{})}
	ls, err := plainListeners("127.0.0.1:0", h)
	if err != nil {
		t.Fatal(err)
	}
	addr := ls[0].ln.Addr().String()
	ctx, cancel := context.WithCancel(context.Background())
	served := make(chan error, 1)
	go func() { served <- serve(ctx, ls, 5*time.Second) }()

	type result struct {
		code int
		body string
		err  error
	}
	inflight := make(chan result, 1)
	go func() {
		res, err := http.Get("http://" + addr + "/slow")
		if err != nil {
			inflight <- result{err: err}
			return
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		inflight <- result{code: res.StatusCode, body: string(b)}
	}()
	<-h.started
	cancel() // SIGTERM arrives while a request is in flight
	// The listener closes at once: new connections are refused.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		c, err := net.DialTimeout("tcp", addr, 100*time.Millisecond)
		if err != nil {
			break
		}
		c.Close()
		time.Sleep(5 * time.Millisecond)
	}
	if c, err := net.DialTimeout("tcp", addr, 100*time.Millisecond); err == nil {
		c.Close()
		t.Fatal("listener still accepts connections during shutdown")
	}
	close(h.release)
	r := <-inflight
	if r.err != nil || r.code != 200 || r.body != "done" {
		t.Errorf("in-flight request: %+v", r)
	}
	if err := <-served; err != nil {
		t.Errorf("serve after a clean drain: %v", err)
	}
}

func TestServeReportsADrainThatTimesOut(t *testing.T) {
	silenceLogrus(t)
	h := &slowHandler{started: make(chan struct{}, 1), release: make(chan struct{})}
	defer close(h.release)
	ls, err := plainListeners("127.0.0.1:0", h)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	served := make(chan error, 1)
	go func() { served <- serve(ctx, ls, 50*time.Millisecond) }()
	go func() {
		if res, err := http.Get("http://" + ls[0].ln.Addr().String() + "/"); err == nil {
			res.Body.Close()
		}
	}()
	<-h.started
	cancel()
	if err := <-served; err == nil || !strings.Contains(err.Error(), "drain did not finish") {
		t.Errorf("err %v", err)
	}
}

func TestServeStopsWhenAServerFails(t *testing.T) {
	silenceLogrus(t)
	ls, err := plainListeners("127.0.0.1:0", http.NotFoundHandler())
	if err != nil {
		t.Fatal(err)
	}
	ls[0].ln.Close() // the socket dies under the server
	if err := serve(context.Background(), ls, time.Second); err == nil {
		t.Error("serve returned nil after its listener failed")
	}
}

func TestHTTPSRedirect(t *testing.T) {
	w := httptest.NewRecorder()
	httpsRedirect(w, httptest.NewRequest("GET", "http://example.org:80/posts?x=1", nil))
	if w.Code != 301 || w.Header().Get("Location") != "https://example.org/posts?x=1" {
		t.Errorf("%d %q", w.Code, w.Header().Get("Location"))
	}
}

func freePort(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return strconv.Itoa(ln.Addr().(*net.TCPAddr).Port)
}

// The real process path: run() serves, SIGHUP purges the page cache, SIGTERM
// drains and run returns nil.
func TestRunHandlesSIGHUPAndSIGTERM(t *testing.T) {
	silenceLogrus(t)
	integrationServer(t) // fixture environment
	port := freePort(t)
	t.Setenv("PORT", port)
	t.Setenv("DEPLOYMENT", "")
	done := make(chan error, 1)
	go func() { done <- run(context.Background(), os.Getenv) }()
	base := "http://127.0.0.1:" + port
	deadline := time.Now().Add(10 * time.Second)
	for {
		res, err := http.Get(base + "/healthz")
		if err == nil {
			res.Body.Close()
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("server did not start: %v", err)
		}
		time.Sleep(20 * time.Millisecond)
	}
	res, err := http.Get(base + "/posts")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if testutil.ToFloat64(pageCacheEntries) != 1 {
		t.Fatalf("entries %v after one page", testutil.ToFloat64(pageCacheEntries))
	}
	if err := syscall.Kill(os.Getpid(), syscall.SIGHUP); err != nil {
		t.Fatal(err)
	}
	for testutil.ToFloat64(pageCacheEntries) != 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if testutil.ToFloat64(pageCacheEntries) != 0 {
		t.Error("SIGHUP did not purge the page cache")
	}
	if err := syscall.Kill(os.Getpid(), syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("run after SIGTERM: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("run did not return after SIGTERM")
	}
}

func TestRunFailsFastOnBadConfig(t *testing.T) {
	err := run(context.Background(), env(map[string]string{"DEPLOYMENT": "GCP"}))
	if err == nil || !strings.Contains(err.Error(), "needs DOMAIN") {
		t.Errorf("err %v", err)
	}
}

func TestBodyLimits(t *testing.T) {
	silenceLogrus(t)
	r, _ := integrationServer(t)
	post := func(path string, n int, declared bool) int {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader("name="+strings.Repeat("a", n)))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if !declared {
			req.ContentLength = -1
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Code
	}
	if c := post("/contact", 100<<10, true); c != http.StatusRequestEntityTooLarge {
		t.Errorf("declared 100 KiB contact: %d", c)
	}
	if c := post("/auth", 100<<10, true); c != http.StatusRequestEntityTooLarge {
		t.Errorf("declared 100 KiB auth: %d", c)
	}
	if c := post("/contact", 100<<10, false); c != http.StatusRequestEntityTooLarge {
		t.Errorf("undeclared 100 KiB contact: %d, want 413 from the capped read", c)
	}
	if c := post("/contact", 100, true); c == http.StatusRequestEntityTooLarge {
		t.Errorf("small form refused")
	}
	req := httptest.NewRequest(http.MethodPost, "/upload/image/u", strings.NewReader("x"))
	req.ContentLength = 11 << 20
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("declared 11 MiB upload: %d", w.Code)
	}
}

// Data source down and nothing stored: the résumé home page renders (200,
// no-store, degraded); /posts, articles and categories answer 503 with
// Retry-After and the "temporarily unavailable" page, no-store and marked
// degraded, so nothing negative is cached.
// When the source returns, pages are whole again and cacheable.
func TestDataOutageDegradesAsDesigned(t *testing.T) {
	silenceLogrus(t)
	r, _ := integrationServer(t)
	f := ddbfake.New([]ddbfake.Record{ddbfake.Article(2, "Two", "standard", "Disciplines")})
	fs := httptest.NewServer(f)
	defer fs.Close()
	t.Setenv(models.ArticlesFixtureEnv, "")
	t.Setenv("AWS_ENDPOINT_URL_DYNAMODB", fs.URL)
	t.Setenv("AWS_ACCESS_KEY_ID", "fake-outage")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "fake")
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
	f.SetMode(ddbfake.Error500, 0)
	srv := httptest.NewServer(r)
	defer srv.Close()

	before := testutil.ToFloat64(pageCacheRequests.WithLabelValues("degraded"))
	home := fetch(t, srv.URL, "/", false)
	if home.status != 200 || !bytes.Contains(home.body, []byte("Mitchell Etzel")) || home.header.Get("Cache-Control") != "no-store" ||
		home.header.Get("X-Page-Cache") != "degraded" {
		t.Errorf("home during outage: %d, Cache-Control %q, state %q", home.status, home.header.Get("Cache-Control"), home.header.Get("X-Page-Cache"))
	}
	for i, p := range []string{"/posts", "/posts", "/article/2", "/category/Disciplines"} {
		g := fetch(t, srv.URL, p, i == 1)
		if g.status != 503 || g.header.Get("Cache-Control") != "no-store" || g.header.Get("Retry-After") != handlers.UnavailableRetryAfter ||
			g.header.Get("X-Page-Cache") != "degraded" {
			t.Errorf("%s during outage: %d, Cache-Control %q, Retry-After %q, state %q", p, g.status, g.header.Get("Cache-Control"), g.header.Get("Retry-After"), g.header.Get("X-Page-Cache"))
		}
		for _, want := range []string{"Posts are temporarily unavailable", `href="/"`, "Read the résumé", `href="` + p + `"`} {
			if !bytes.Contains(g.body, []byte(want)) {
				t.Errorf("%s during outage: page lacks %q", p, want)
			}
		}
		if bytes.Contains(g.body, []byte("InternalServerError")) {
			t.Errorf("%s during outage: AWS error leaked to the visitor", p)
		}
	}
	if got := testutil.ToFloat64(pageCacheRequests.WithLabelValues("degraded")) - before; got < 5 {
		t.Errorf("degraded results counted %v, want at least 5", got)
	}
	f.SetMode(ddbfake.OK, 0)
	if g := fetch(t, srv.URL, "/posts", false); g.status != 200 || g.header.Get("X-Page-Cache") != "miss" || g.header.Get("Cache-Control") != handlers.HTMLCacheControl {
		t.Errorf("/posts after recovery: %d %q %q (a negative result was cached)", g.status, g.header.Get("X-Page-Cache"), g.header.Get("Cache-Control"))
	}
	if g := fetch(t, srv.URL, "/", false); g.status != 200 || g.header.Get("Cache-Control") != handlers.HTMLCacheControl {
		t.Errorf("home after recovery: %d %q", g.status, g.header.Get("Cache-Control"))
	}
	if g := fetch(t, srv.URL, "/article/99", false); g.status != 404 || g.header.Get("Cache-Control") != "no-store" {
		t.Errorf("missing article: %d %q", g.status, g.header.Get("Cache-Control"))
	}
}

// With a stored page, an outage after its TTL serves the stale page with a
// short CDN lifetime instead of the 503.
func TestDataOutageServesStalePage(t *testing.T) {
	silenceLogrus(t)
	integrationServer(t)
	f := ddbfake.New([]ddbfake.Record{ddbfake.Article(2, "Two", "standard", "Disciplines")})
	fs := httptest.NewServer(f)
	defer fs.Close()
	t.Setenv(models.ArticlesFixtureEnv, "")
	t.Setenv("AWS_ENDPOINT_URL_DYNAMODB", fs.URL)
	t.Setenv("AWS_ACCESS_KEY_ID", "fake-stale")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "fake")
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
	now := time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)
	pc := pagecache.New(pagecache.Options{TTL: time.Hour, Now: func() time.Time { return now }})
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.SetFuncMap(view.Funcs())
	r.LoadHTMLGlob("templates/*")
	r.GET("/posts", pc.Handler(), handlers.PostPage)
	srv := httptest.NewServer(r)
	defer srv.Close()
	if g := fetch(t, srv.URL, "/posts", false); g.status != 200 {
		t.Fatalf("warm: %d", g.status)
	}
	f.SetMode(ddbfake.Blackhole, 0)
	now = now.Add(2 * time.Hour)
	g := fetch(t, srv.URL, "/posts", false)
	if g.status != 200 || g.header.Get("X-Page-Cache") != "stale" || g.header.Get("Cache-Control") != pagecache.StaleCacheControl {
		t.Errorf("outage with a stored page: %d %q %q", g.status, g.header.Get("X-Page-Cache"), g.header.Get("Cache-Control"))
	}
}
