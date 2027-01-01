package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/gin-gonic/gin"
)

func sitemapRecorder(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/sitemap.xml", Sitemap)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/sitemap.xml", nil))
	return w
}

func TestSitemapListsThePosts(t *testing.T) {
	items := []models.Item{
		{PostID: 2, PostType: "post", Categories: "Disciplines", ModifiedDate: "March 18th, 2022"},
		{PostID: 1, PostType: "quote", Categories: "Quotes", ModifiedDate: "March 19th, 2022"},
	}
	raw, _ := json.Marshal(items)
	path := filepath.Join(t.TempDir(), "articles.json")
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv(models.ArticlesFixtureEnv, path)
	w := sitemapRecorder(t)
	if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "application/xml; charset=utf-8" || w.Header().Get("Cache-Control") != HTMLCacheControl {
		t.Fatalf("sitemap: %d %q %q", w.Code, w.Header().Get("Content-Type"), w.Header().Get("Cache-Control"))
	}
	body := w.Body.String()
	for _, want := range []string{"<loc>https://mitchelletzel.com/article/2</loc>", "<lastmod>2022-03-18</lastmod>", "<loc>https://mitchelletzel.com/category/Disciplines</loc>"} {
		if !strings.Contains(body, want) {
			t.Errorf("sitemap missing %s", want)
		}
	}
	if strings.Contains(body, "/article/1<") {
		t.Error("sitemap lists the quote")
	}
}

func TestSitemapUnavailable(t *testing.T) {
	t.Setenv(models.ArticlesFixtureEnv, filepath.Join(t.TempDir(), "missing.json"))
	w := sitemapRecorder(t)
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Cache-Control") != "no-store" || w.Body.Len() != 0 {
		t.Errorf("sitemap without articles: %d %q %q", w.Code, w.Header().Get("Cache-Control"), w.Body.String())
	}
}
