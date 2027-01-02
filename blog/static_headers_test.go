package main

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

// Scripts, pictures, fonts and data files lose the rules that only a page
// reads; pages, SVG and other static files keep them, and every static file
// keeps nosniff and its referrer policy.
func TestStaticPageOnlyHeaders(t *testing.T) {
	silenceLogrus(t)
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(securityHeadersMiddleware())
	router.Use(staticCacheMiddleware())
	ok := func(c *gin.Context) { c.String(http.StatusOK, "x") }
	paths := map[string]bool{
		"/public/js/terrain/moon.js": false, "/public/css/site-min.css": false, "/public/terrain/water.bin": false,
		"/public/terrain/peaks.json": false, "/public/terrain/stills/hero-wide-dark.avif": false,
		"/public/terrain/ground.webp": false, "/public/terrain/detail/terrain-detail-t3.jpg": false,
		"/public/images/favicon-32x32.png": false, "/public/fonts/geist-latin-wght-normal.woff2": false,
		"/public/images/logo.svg": true, "/public/site.webmanifest": true, "/favicon.ico": true, "/": true, "/api/data": true,
	}
	for p := range paths {
		router.GET(p, ok)
	}
	for p, page := range paths {
		rr := httptest.NewRecorder()
		router.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, p, nil))
		for _, k := range pageOnlyHeaders {
			if got := rr.Header().Get(k) != ""; got != page {
				t.Errorf("%s: %s present = %v, want %v", p, k, got, page)
			}
		}
		if rr.Header().Get("X-Content-Type-Options") != "nosniff" || rr.Header().Get("Referrer-Policy") == "" {
			t.Errorf("%s: lost nosniff or Referrer-Policy", p)
		}
	}
}
