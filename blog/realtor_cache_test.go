package main

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

// The realtor build hashes the names in assets/ only: those are kept for a
// year, the files that keep their names (theme-init.js, icons) for a day.
func TestStaticCacheRealtorFiles(t *testing.T) {
	silenceLogrus(t)
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(staticCacheMiddleware())
	router.NoRoute(func(c *gin.Context) { c.String(http.StatusOK, "file") })
	for path, want := range map[string]string{
		"/realtor/assets/index-DyO1yLG3.js":  "public, max-age=31536000, immutable",
		"/realtor/assets/index-vP5o2k2d.css": "public, max-age=31536000, immutable",
		"/realtor/js/theme-init.js":          "public, max-age=86400",
		"/realtor/css/theme.css":             "public, max-age=86400",
		"/realtor/images/favicon-32x32.png":  "public, max-age=86400",
		"/realtor":                           "",
		"/realtor/search":                    "",
	} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if got := rec.Header().Get("Cache-Control"); got != want {
			t.Errorf("%s: Cache-Control %q, want %q", path, got, want)
		}
		if want != "" && rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: no nosniff", path)
		}
		if n := len(rec.Header().Values("Vary")); n > 1 {
			t.Errorf("%s: %d Vary headers, want at most one", path, n)
		}
	}
}
