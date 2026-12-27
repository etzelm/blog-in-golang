package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/ddbfake"
	"github.com/etzelm/blog-in-golang/src/models"
)

// useFakeDynamo points the article source at a fake DynamoDB endpoint
// (src/ddbfake) for one test. The test is then hermetic: it gives the same
// answer with or without AWS credentials in the environment (the CI image
// build has real ones, a laptop has none). With tables given, only those
// tables exist; others answer ResourceNotFoundException.
func useFakeDynamo(t *testing.T, records []ddbfake.Record, tables ...string) *ddbfake.Fake {
	t.Helper()
	f := ddbfake.New(records)
	if len(tables) > 0 {
		f.SetTables(tables...)
	}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	t.Setenv("AWS_ENDPOINT_URL_DYNAMODB", srv.URL)
	t.Setenv("AWS_ACCESS_KEY_ID", "fake-key-id")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "fake-secret")
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
	t.Setenv(models.ArticlesFixtureEnv, "")
	return f
}

// During an outage with no stored page, /posts, /category/:c and
// /article/:id answer 503 with Retry-After and the unavailable page, never
// cacheable; a missing article is still 404 once the source answers.
func TestPagesAnswer503WhileArticlesUnavailable(t *testing.T) {
	silenceLogrus(t)
	f := useFakeDynamo(t, []ddbfake.Record{ddbfake.Article(2, "Two", "standard", "Disciplines")})
	t.Setenv("ARTICLES", "Test-Articles")
	router, _, _ := setupTestRouterWithHTMLTemplates(t, map[string]string{
		"index.html":       "<title>{{.title}}</title>{{range .payload}}<div>{{.PostTitle}}</div>{{end}}",
		"article.html":     "<title>{{.title}}</title>",
		"error.html":       "<title>{{.title}}</title>{{.error}}",
		"unavailable.html": "<title>{{.title}}</title>{{.error}} retry={{.retry}}",
	})
	router.GET("/posts", PostPage)
	router.GET("/category/:category", CategoryPage)
	router.GET("/article/:article_id", ArticlePage)

	f.SetMode(ddbfake.Error500, 0)
	for _, p := range []string{"/posts", "/category/Disciplines", "/article/2"} {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, p, nil))
		if w.Code != http.StatusServiceUnavailable {
			t.Errorf("%s during outage: status %d, want 503", p, w.Code)
		}
		if got := w.Header().Get("Retry-After"); got != UnavailableRetryAfter {
			t.Errorf("%s: Retry-After %q, want %q", p, got, UnavailableRetryAfter)
		}
		if got := w.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("%s: Cache-Control %q, want no-store", p, got)
		}
		body := w.Body.String()
		if !strings.Contains(body, "<title>503 (Service Unavailable)</title>") || !strings.Contains(body, "retry="+p) {
			t.Errorf("%s: body %q is not the unavailable page", p, body)
		}
		if strings.Contains(body, "InternalServerError") {
			t.Errorf("%s: AWS error leaked to the visitor: %q", p, body)
		}
	}

	f.SetMode(ddbfake.OK, 0)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/article/99", nil))
	if w.Code != http.StatusNotFound || w.Header().Get("Retry-After") != "" {
		t.Errorf("missing article with the source up: %d Retry-After %q, want 404 without Retry-After", w.Code, w.Header().Get("Retry-After"))
	}
	w = httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/posts", nil))
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != HTMLCacheControl || !strings.Contains(w.Body.String(), "<div>Two</div>") {
		t.Errorf("/posts after recovery: %d %q %q", w.Code, w.Header().Get("Cache-Control"), w.Body.String())
	}
}
