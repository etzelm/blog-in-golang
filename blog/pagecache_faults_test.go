package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/etzelm/blog-in-golang/src/models"
)

// Regression tests for the page cache faults (card f45d9838). They run the
// production middleware chain on a real HTTP server (httptest.NewServer, not a
// ResponseRecorder: only a real server enforces Content-Length).

// pageRoutes are the routes served through the page cache.
var pageRoutes = []string{"/", "/posts", "/article/2", "/category/Disciplines"}

// rawClient never adds or decodes Accept-Encoding by itself.
func rawClient() *http.Client {
	return &http.Client{Transport: &http.Transport{DisableCompression: true}}
}

type fetched struct {
	status   int
	header   http.Header
	body     []byte // decoded body
	wire     int    // bytes on the wire
	readErr  error
	encoding string
}

func fetch(t *testing.T, base, path string, gz bool) fetched {
	t.Helper()
	return fetchMethod(t, http.MethodGet, base, path, gz)
}

func fetchMethod(t *testing.T, method, base, path string, gz bool) fetched {
	t.Helper()
	req, err := http.NewRequest(method, base+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	if gz {
		req.Header.Set("Accept-Encoding", "gzip")
	}
	resp, err := rawClient().Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(resp.Body)
	f := fetched{status: resp.StatusCode, header: resp.Header, wire: len(raw), readErr: readErr,
		encoding: resp.Header.Get("Content-Encoding")}
	f.body = raw
	if f.encoding == "gzip" && len(raw) > 0 {
		zr, err := gzip.NewReader(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("%s %s: gzip header: %v", method, path, err)
		}
		dec, err := io.ReadAll(zr)
		if err != nil {
			t.Fatalf("%s %s: gzip body: %v", method, path, err)
		}
		f.body = dec
	}
	return f
}

// referenceBodies renders every page route once on a fresh server with a
// plain client: the expected bytes.
func referenceBodies(t *testing.T) map[string][]byte {
	t.Helper()
	r, _ := integrationServer(t)
	srv := httptest.NewServer(r)
	defer srv.Close()
	out := map[string][]byte{}
	for _, p := range pageRoutes {
		f := fetch(t, srv.URL, p, false)
		if f.status != 200 || len(f.body) == 0 {
			t.Fatalf("reference %s: status %d, %d bytes", p, f.status, len(f.body))
		}
		out[p] = f.body
	}
	return out
}

// Fault 1: a gzip client warms the cache, then a plain client must still get
// the full, uncompressed page (it used to get a 200 with an empty body).
func TestPageCache_GzipWarmsThenPlainClient(t *testing.T) {
	silenceLogrus(t)
	ref := referenceBodies(t)
	r, _ := integrationServer(t)
	srv := httptest.NewServer(r)
	defer srv.Close()
	for _, p := range pageRoutes {
		g := fetch(t, srv.URL, p, true)
		if g.status != 200 || !bytes.Equal(g.body, ref[p]) {
			t.Errorf("%s gzip first hit: status %d, %d bytes, want %d", p, g.status, len(g.body), len(ref[p]))
		}
		for hit := 1; hit <= 2; hit++ {
			f := fetch(t, srv.URL, p, false)
			if f.status != 200 || f.encoding != "" || f.readErr != nil || !bytes.Equal(f.body, ref[p]) {
				t.Errorf("%s plain hit %d after gzip warm-up: status %d, Content-Encoding %q, %d bytes (err %v), want %d plain bytes",
					p, hit, f.status, f.encoding, len(f.body), f.readErr, len(ref[p]))
			}
		}
	}
}

// The reverse order: a plain client warms, then gzip clients get a valid gzip
// body of the same page with Vary: Accept-Encoding.
func TestPageCache_PlainWarmsThenGzipClient(t *testing.T) {
	silenceLogrus(t)
	ref := referenceBodies(t)
	r, _ := integrationServer(t)
	srv := httptest.NewServer(r)
	defer srv.Close()
	for _, p := range pageRoutes {
		f := fetch(t, srv.URL, p, false)
		if f.status != 200 || f.encoding != "" || !bytes.Equal(f.body, ref[p]) {
			t.Errorf("%s plain first hit: status %d, encoding %q, %d bytes", p, f.status, f.encoding, len(f.body))
		}
		for hit := 1; hit <= 2; hit++ {
			g := fetch(t, srv.URL, p, true)
			if g.status != 200 || g.encoding != "gzip" || !bytes.Equal(g.body, ref[p]) {
				t.Errorf("%s gzip hit %d: status %d, encoding %q, %d bytes, want %d", p, hit, g.status, g.encoding, len(g.body), len(ref[p]))
			}
			if !strings.Contains(strings.Join(g.header.Values("Vary"), ","), "Accept-Encoding") {
				t.Errorf("%s gzip hit %d: Vary %q lacks Accept-Encoding", p, hit, g.header.Values("Vary"))
			}
		}
	}
}

// Fault 2: N parallel first hits on an uncached page must not store a body
// stitched together from several renders.
func TestPageCache_ParallelFirstHitsStoreOneCleanBody(t *testing.T) {
	silenceLogrus(t)
	ref := referenceBodies(t)
	r, _ := integrationServer(t)
	srv := httptest.NewServer(r)
	defer srv.Close()
	const n = 12
	for _, p := range pageRoutes {
		var wg sync.WaitGroup
		bodies := make([][]byte, n)
		for i := 0; i < n; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				req, _ := http.NewRequest(http.MethodGet, srv.URL+p, nil)
				resp, err := rawClient().Do(req)
				if err != nil {
					return
				}
				defer resp.Body.Close()
				bodies[i], _ = io.ReadAll(resp.Body)
			}(i)
		}
		wg.Wait()
		for i, b := range bodies {
			if !bytes.Equal(b, ref[p]) {
				t.Errorf("%s parallel request %d: %d bytes, want %d", p, i, len(b), len(ref[p]))
			}
		}
		after := fetch(t, srv.URL, p, false)
		if !bytes.Equal(after.body, ref[p]) {
			t.Errorf("%s after %d parallel first hits: cached body %d bytes, want %d", p, n, len(after.body), len(ref[p]))
		}
	}
}

// Fault 3: the cache key must ignore query strings. Proof without reaching
// into the cache: after /posts?x=1 is cached, the article source changes; a
// request with a different query string must still get the cached page. If
// every query string made its own entry, it would render the changed source.
func TestPageCache_QueryStringDoesNotCreateEntries(t *testing.T) {
	silenceLogrus(t)
	r, _ := integrationServer(t)
	srv := httptest.NewServer(r)
	defer srv.Close()
	first := fetch(t, srv.URL, "/posts?x=1", false)
	if first.status != 200 {
		t.Fatalf("/posts?x=1: %d", first.status)
	}
	path := os.Getenv(models.ArticlesFixtureEnv)
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var items []models.Item
	if err := json.Unmarshal(raw, &items); err != nil {
		t.Fatal(err)
	}
	for i := range items {
		items[i].PostTitle = "CHANGED-SOURCE-MARKER"
	}
	changed, _ := json.Marshal(items)
	if err := os.WriteFile(path, changed, 0o644); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{"/posts?x=2", "/posts?utm_source=a&y=3", "/posts"} {
		f := fetch(t, srv.URL, q, false)
		if bytes.Contains(f.body, []byte("CHANGED-SOURCE-MARKER")) {
			t.Errorf("%s rendered a fresh page: the query string made a new cache entry", q)
		}
		if !bytes.Equal(f.body, first.body) {
			t.Errorf("%s: %d bytes, want the cached %d", q, len(f.body), len(first.body))
		}
	}
}
