package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-contrib/gzip"
	"github.com/gin-contrib/static"
	"github.com/gin-gonic/gin"
)

// Real files through the file server and gzip: a file kept for a year carries
// no date, one that is asked again keeps it, and every answer names
// Accept-Encoding once, whether gzip is asked for or not.
func TestStaticFilesDateAndVary(t *testing.T) {
	silenceLogrus(t)
	gin.SetMode(gin.TestMode)
	dir := t.TempDir()
	body := strings.Repeat("const a = 1;\n", 200)
	for _, f := range []string{"js/site.js", "js/terrain/none.js", "terrain/forest.bin"} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, f)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, f), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	router := gin.New()
	router.Use(securityHeadersMiddleware(), staticCacheMiddleware())
	router.Use(gzip.Gzip(gzip.BestCompression, gzip.WithExcludedPathsRegexs(piecewiseFiles)))
	router.Use(static.Serve("/public", static.LocalFile(dir, true)))
	cases := []struct {
		path  string
		dated bool
	}{
		{"/public/js/site.js?v=1", false},
		{"/public/js/terrain/none.js", true},
		{"/public/terrain/forest.bin", false},
	}
	for _, c := range cases {
		for _, gz := range []bool{false, true} {
			req := httptest.NewRequest(http.MethodGet, c.path, nil)
			if gz {
				req.Header.Set("Accept-Encoding", "gzip")
			}
			rr := httptest.NewRecorder()
			router.ServeHTTP(rr, req)
			if rr.Code != http.StatusOK {
				t.Fatalf("%s gzip=%v: %d", c.path, gz, rr.Code)
			}
			if got := rr.Header().Get("Last-Modified") != ""; got != c.dated {
				t.Errorf("%s gzip=%v: Last-Modified present = %v, want %v", c.path, gz, got, c.dated)
			}
			vary := rr.Header().Values("Vary")
			compressed := rr.Header().Get("Content-Encoding") == "gzip"
			if compressed != (gz && !strings.HasSuffix(c.path, ".bin")) {
				t.Errorf("%s gzip=%v: compressed = %v", c.path, gz, compressed)
			}
			if want := !gz || compressed; (len(vary) == 1 && vary[0] == "Accept-Encoding") != want || len(vary) > 1 {
				t.Errorf("%s gzip=%v: Vary %q", c.path, gz, vary)
			}
		}
	}
	// an old copy asked again with its date still gets a 304
	req := httptest.NewRequest(http.MethodGet, "/public/js/terrain/none.js", nil)
	req.Header.Set("If-Modified-Since", "Sun, 01 Jan 2090 00:00:00 GMT")
	rr := httptest.NewRecorder()
	router.ServeHTTP(rr, req)
	if rr.Code != http.StatusNotModified {
		t.Errorf("revalidation: %d, want 304", rr.Code)
	}
}
