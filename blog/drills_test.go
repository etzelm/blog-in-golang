package main

// Failure drills on the whole server (newEngine: tracing, middleware, page
// cache, weather, pull count), in tests, never on a live server. Each drill
// takes a dependency away and checks what a visitor gets: the page renders,
// the answer says clearly what is missing, and the signal the alerts read
// moves. Finer-grained faults per dependency live next to their code
// (src/weather faults_*_test.go, src/pulls, src/pagecache, server_test.go).

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/ddbfake"
	"github.com/etzelm/blog-in-golang/src/handlers"
	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/pulls"
	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/gin-gonic/gin"
	"github.com/prometheus/client_golang/prometheus/testutil"
)

// drillData points the article and contact reads at a fake DynamoDB.
func drillData(t *testing.T, mode ddbfake.Mode) *ddbfake.Fake {
	t.Helper()
	f := ddbfake.New([]ddbfake.Record{ddbfake.Article(2, "Two", "standard", "Disciplines")})
	fs := httptest.NewServer(f)
	t.Cleanup(fs.Close)
	t.Setenv(models.ArticlesFixtureEnv, "")
	t.Setenv("AWS_ENDPOINT_URL_DYNAMODB", fs.URL)
	t.Setenv("AWS_ACCESS_KEY_ID", "fake-drill")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "fake")
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
	f.SetMode(mode, 0)
	return f
}

// drillServer is the server as main builds it, with the given weather mode.
func drillServer(t *testing.T, weatherMode string) (*httptest.Server, func(int)) {
	t.Helper()
	t.Setenv(models.ListingsFixtureEnv, "../realtor/test-data")
	t.Setenv("METRICS_TOKEN", "")
	t.Setenv("WEATHER", weatherMode)
	gin.SetMode(gin.TestMode)
	engine, pages, err := newEngine("templates/*")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(engine)
	t.Cleanup(srv.Close)
	return srv, showPullCount(pages)
}

func weatherStatus(t *testing.T, body []byte) string {
	t.Helper()
	var snap struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(body, &snap); err != nil {
		t.Fatalf("/api/weather body: %v", err)
	}
	return snap.Status
}

// Everything the site depends on is down at once, on a cold start: DynamoDB
// answers 500, every weather source is gone with nothing cached, GitHub
// answers 503 and nothing is stored for the PR count. The résumé still
// renders, with the count written in it; the article pages say they are
// unavailable and ask to come back; the weather says "unavailable" and lets
// the CDN keep that only a minute; a contact message that cannot be saved
// gets the 500 page that blog-contact-unsaved counts; liveness stays green.
func TestDrillEveryDependencyDown(t *testing.T) {
	silenceLogrus(t)
	t.Cleanup(func() { handlers.MergedPulls.Store(0) })
	srv, publish := drillServer(t, "fixture:unavailable")
	f := drillData(t, ddbfake.Error500)

	var asked atomic.Int64
	down := upstream.NewClientWith("test", t.TempDir(), github(func() (int, string) {
		asked.Add(1)
		return 503, ""
	}), time.Now)
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	floor := pulls.Floor(resume)
	counter := pulls.New(down, floor, publish)
	counter.Restore()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { counter.Run(ctx); close(done) }()
	waitFor(t, func() bool { return asked.Load() >= 1 })
	cancel()
	<-done

	errorsBefore := testutil.ToFloat64(upstreamRequests.WithLabelValues("dynamodb", "scan_panels", "error"))
	home := fetch(t, srv.URL, "/", true)
	if home.status != 200 || !bytes.Contains(home.body, []byte("Mitchell Etzel")) || home.header.Get("X-Page-Cache") != "degraded" || home.header.Get("Cache-Control") != "no-store" {
		t.Errorf("home: %d, state %q, Cache-Control %q", home.status, home.header.Get("X-Page-Cache"), home.header.Get("Cache-Control"))
	}
	if want := "over " + strconv.Itoa(floor) + " merged pull requests"; !bytes.Contains(bytes.ToLower(home.body), []byte(want)) {
		t.Errorf("home lacks %q with GitHub down", want)
	}
	if got := testutil.ToFloat64(upstreamRequests.WithLabelValues("dynamodb", "scan_panels", "error")) - errorsBefore; got < 1 {
		t.Errorf("DynamoDB errors counted %v, want at least 1 (BlogDynamoDBFailing reads this)", got)
	}
	for _, p := range []string{"/posts", "/article/2", "/category/Disciplines"} {
		g := fetch(t, srv.URL, p, false)
		if g.status != 503 || g.header.Get("Retry-After") != handlers.UnavailableRetryAfter || !bytes.Contains(g.body, []byte("Posts are temporarily unavailable")) {
			t.Errorf("%s: %d, Retry-After %q", p, g.status, g.header.Get("Retry-After"))
		}
	}

	wx := fetch(t, srv.URL, "/api/weather", true)
	if wx.status != 200 || weatherStatus(t, wx.body) != "unavailable" || wx.header.Get("Cache-Control") != "public, max-age=30, s-maxage=60" {
		t.Errorf("/api/weather: %d %q %q", wx.status, wx.body[:min(len(wx.body), 60)], wx.header.Get("Cache-Control"))
	}

	if g := fetch(t, srv.URL, "/contact", false); g.status != 200 {
		t.Errorf("contact page: %d", g.status)
	}
	unsaved := httpRequestsTotal.WithLabelValues(http.MethodPost, "/contact", "500")
	before, writes := testutil.ToFloat64(unsaved), f.Requests()
	form := url.Values{"name": {"Ann"}, "email": {"ann@example.com"}, "message": {"hello"}, "robot": {"1"}, "number": {strconv.Itoa(RandomOne + RandomTwo)}}
	resp, err := http.Post(srv.URL+"/contact", "application/x-www-form-urlencoded", strings.NewReader(form.Encode()))
	if err != nil {
		t.Fatal(err)
	}
	var page bytes.Buffer
	page.ReadFrom(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 500 || !strings.Contains(page.String(), "could not be saved") {
		t.Errorf("unsaved contact message: %d", resp.StatusCode)
	}
	if f.Requests() == writes {
		t.Error("the contact write did not reach the fake table")
	}
	if got := testutil.ToFloat64(unsaved) - before; got != 1 {
		t.Errorf("POST /contact 500 counted %v, want 1 (blog-contact-unsaved reads this)", got)
	}

	if g := fetch(t, srv.URL, "/healthz", false); g.status != 200 {
		t.Errorf("/healthz: %d", g.status)
	}
}

// drillCrowd sends n parallel first requests, spread over paths, half of them
// asking for gzip, and returns the answers by path.
func drillCrowd(t *testing.T, base string, paths []string, n int) map[string][]fetched {
	t.Helper()
	out := make([]fetched, n)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := range n {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			out[i] = fetch(t, base, paths[i%len(paths)], i%2 == 0)
		}(i)
	}
	close(start)
	wg.Wait()
	by := map[string][]fetched{}
	for i, g := range out {
		p := paths[i%len(paths)]
		by[p] = append(by[p], g)
	}
	return by
}

var drillPages = []string{"/", "/posts", "/article/2", "/category/Disciplines"}

// A cold start meets 100 visitors at once while DynamoDB is slow (150 ms a
// call): every visitor gets the whole page, the same bytes per page, and the
// data source is asked no more often than for one visitor per page.
func TestDrillColdStartHundredVisitors(t *testing.T) {
	silenceLogrus(t)
	f := drillData(t, ddbfake.OK)
	f.SetLatency(150 * time.Millisecond)

	ref, _ := drillServer(t, "fixture:clear")
	before := f.Requests()
	want := map[string][]byte{}
	for _, p := range drillPages {
		g := fetch(t, ref.URL, p, false)
		if g.status != 200 {
			t.Fatalf("reference %s: %d", p, g.status)
		}
		want[p] = g.body
	}
	perVisitor := f.Requests() - before

	srv, _ := drillServer(t, "fixture:clear")
	before = f.Requests()
	began := time.Now()
	by := drillCrowd(t, srv.URL, append(drillPages, "/api/weather"), 100)
	took := time.Since(began)
	for p, answers := range by {
		for i, g := range answers {
			if g.status != 200 || g.readErr != nil || len(g.body) == 0 {
				t.Fatalf("%s visitor %d: %d, %d bytes, %v", p, i, g.status, len(g.body), g.readErr)
			}
			if w, ok := want[p]; ok && !bytes.Equal(g.body, w) {
				t.Fatalf("%s visitor %d: %d bytes, want the reference %d", p, i, len(g.body), len(w))
			}
			if p == "/api/weather" && !bytes.Equal(g.body, answers[0].body) {
				t.Fatalf("/api/weather visitor %d got another snapshot", i)
			}
		}
	}
	got := f.Requests() - before
	t.Logf("DynamoDB calls: %d for 100 cold visitors, %d for one per page; %v", got, perVisitor, took)
	if got > perVisitor {
		t.Errorf("100 cold visitors made %d DynamoDB calls, one visitor per page makes %d", got, perVisitor)
	}
	if took > 10*time.Second {
		t.Errorf("100 cold visitors took %v", took)
	}
}

// The same crowd while DynamoDB never answers: nobody waits much past the
// data budget, the résumé renders for all, the other pages say they are
// unavailable, and the waiters share the leader's answer instead of each
// calling the dead table.
func TestDrillColdStartHundredVisitorsDuringOutage(t *testing.T) {
	silenceLogrus(t)
	f := drillData(t, ddbfake.Blackhole)
	srv, _ := drillServer(t, "fixture:clear")
	began := time.Now()
	by := drillCrowd(t, srv.URL, drillPages, 100)
	took := time.Since(began)
	for p, answers := range by {
		for i, g := range answers {
			switch {
			case p == "/" && (g.status != 200 || !bytes.Contains(g.body, []byte("Mitchell Etzel"))):
				t.Fatalf("home visitor %d: %d", i, g.status)
			case p != "/" && (g.status != 503 || g.header.Get("Retry-After") != handlers.UnavailableRetryAfter):
				t.Fatalf("%s visitor %d: %d", p, i, g.status)
			}
		}
	}
	t.Logf("%d calls to the dead table for 100 visitors in %v", f.Requests(), took)
	if limit := 2*models.DataTimeout + time.Second; took > limit {
		t.Errorf("100 visitors during the outage took %v, want under %v", took, limit)
	}
	if got := f.Requests(); got >= 100 {
		t.Errorf("%d calls to the dead table for 100 visitors: waiters did not share", got)
	}
}
