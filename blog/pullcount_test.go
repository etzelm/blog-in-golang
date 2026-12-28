package main

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/ddbfake"
	"github.com/etzelm/blog-in-golang/src/handlers"
	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/pulls"
	"github.com/etzelm/blog-in-golang/src/upstream"
)

type github func() (int, string)

func (g github) RoundTrip(r *http.Request) (*http.Response, error) {
	code, body := g()
	return &http.Response{StatusCode: code, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), ContentLength: -1, Request: r}, nil
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("did not happen in 10 s")
		}
	}
}

// The whole path: GitHub's answer reaches a home page that was already in the
// page cache, in every place that states the count, and only there.
func TestPullCountReachesTheCachedHomePage(t *testing.T) {
	silenceLogrus(t)
	integrationServer(t) // fixture environment
	t.Cleanup(func() { handlers.MergedPulls.Store(0) })
	engine, pages, err := newEngine("templates/*")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(engine)
	defer srv.Close()
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	floor := pulls.Floor(resume)
	written, current := "over "+strconv.Itoa(floor), strconv.Itoa(floor+14)
	page := func(state, count string) {
		t.Helper()
		g := fetch(t, srv.URL, "/", false)
		if g.status != 200 || g.header.Get("X-Page-Cache") != state || g.header.Get("Cache-Control") != handlers.HomeCacheControl {
			t.Errorf("home: %d %q %q, want %s", g.status, g.header.Get("X-Page-Cache"), g.header.Get("Cache-Control"), state)
		}
		// three descriptions in the head, the hero summary, the featured item
		if n := bytes.Count(bytes.ToLower(g.body), []byte(count+" merged pull requests since september 2026")); n != 5 {
			t.Errorf("%q appears %d times, want 5", count, n)
		}
		if n := bytes.Count(g.body, []byte("merged pull requests")); n != 5 {
			t.Errorf("%d counts on the page, want 5", n)
		}
	}
	page("miss", written)
	if g := fetch(t, srv.URL, "/posts", false); g.status != 200 {
		t.Fatalf("/posts: %d", g.status)
	}

	dir := t.TempDir()
	client := upstream.NewClientWith("test", dir, github(func() (int, string) {
		return 200, `{"total_count":` + current + `,"incomplete_results":false,"items":[]}`
	}), time.Now)
	ctx := t.Context()
	counter := pulls.New(client, floor, showPullCount(pages))
	counter.Restore()
	page("hit", written)
	go counter.Run(ctx)
	waitFor(t, func() bool { return handlers.MergedPulls.Load() == int64(floor+14) })
	waitFor(t, func() bool { // Expire follows the new number at once
		return !bytes.Contains(fetch(t, srv.URL, "/", false).body, []byte(written))
	})
	page("hit", current)
	if g := fetch(t, srv.URL, "/posts", false); g.header.Get("X-Page-Cache") != "hit" {
		t.Errorf("/posts was dropped too: %q", g.header.Get("X-Page-Cache"))
	}

	// A restart with GitHub down: the first page already has the number.
	handlers.MergedPulls.Store(0)
	down := upstream.NewClientWith("test", dir, github(func() (int, string) { return 503, "" }), time.Now)
	pulls.New(down, floor, showPullCount(pages)).Restore()
	page("miss", current)
}

// A new count while the article source is down must not cost the stored page.
func TestNewPullCountDuringADataOutageKeepsThePage(t *testing.T) {
	silenceLogrus(t)
	integrationServer(t)
	t.Cleanup(func() { handlers.MergedPulls.Store(0) })
	engine, pages, err := newEngine("templates/*")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(engine)
	defer srv.Close()
	fetch(t, srv.URL, "/", false)
	f := ddbfake.New(nil)
	fs := httptest.NewServer(f)
	defer fs.Close()
	t.Setenv(models.ArticlesFixtureEnv, "")
	t.Setenv("AWS_ENDPOINT_URL_DYNAMODB", fs.URL)
	t.Setenv("AWS_ACCESS_KEY_ID", "fake-count")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "fake")
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
	f.SetMode(ddbfake.Error500, 0)
	showPullCount(pages)(190)
	g := fetch(t, srv.URL, "/", false)
	if g.status != 200 || g.header.Get("X-Page-Cache") != "stale" || !bytes.Contains(g.body, []byte(`href="/article/2"`)) {
		t.Errorf("home: %d %q, want the stored page with its articles", g.status, g.header.Get("X-Page-Cache"))
	}
}
