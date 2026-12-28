package main

import (
	"bufio"
	"encoding/json"
	"html"
	"html/template"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/dev/fixture"
	"github.com/etzelm/blog-in-golang/src/handlers"
	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/view"
	"github.com/gin-gonic/gin"
)

// Integration tests: the real Gin engine (production middlewares, static
// routes, server routes and templates) serving the 5 articles from
// daemon/articles and the realtor test-data listings through the fixture
// sources, so no AWS call is made.

const articlesDir = "../daemon/articles"

func integrationServer(t *testing.T) (*gin.Engine, []models.Item) {
	t.Helper()
	if _, err := os.Stat(articlesDir); err != nil {
		t.Skip("daemon/articles not available (the Docker build copies only blog/)")
	}
	items, err := fixture.Build(articlesDir)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(items)
	path := filepath.Join(t.TempDir(), "articles.json")
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv(models.ArticlesFixtureEnv, path)
	t.Setenv(models.ListingsFixtureEnv, "../realtor/test-data")
	t.Setenv("METRICS_TOKEN", "")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.SetFuncMap(view.Funcs())
	r.LoadHTMLGlob("templates/*")
	LoadMiddlewares(r)
	LoadStaticFileRoutes(r)
	LoadServerRoutes(r)
	return r, items
}

func get(r *gin.Engine, method, path string, body string) *httptest.ResponseRecorder {
	var req *http.Request
	if body != "" {
		req = httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	} else {
		req = httptest.NewRequest(method, path, nil)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestIntegrationRouteStatusesAndHeaders(t *testing.T) {
	r, _ := integrationServer(t)
	cases := []struct {
		path string
		code int
	}{
		{"/", 200}, {"/posts", 200}, {"/article/0", 200}, {"/article/2", 200}, {"/article/3", 200},
		{"/article/4", 200}, {"/article/5", 200}, {"/article/999", 404}, {"/article/abc", 404},
		{"/category/Disciplines", 200}, {"/category/Distributed%20Systems", 200}, {"/category/My%20Projects", 200},
		{"/category/Cloud%20Services", 200}, {"/category/Frontend%20Development", 200}, {"/category/Nope", 404},
		{"/contact", 200}, {"/auth", 200}, {"/secure", 401}, {"/healthz", 200}, {"/listings", 200},
		{"/listing/1234567890", 200}, {"/wp-login.php", 401}, {"/robots.txt", 200}, {"/sitemap.xml", 200},
		{"/favicon.ico", 200}, {"/public/site.webmanifest", 200},
	}
	for _, c := range cases {
		w := get(r, http.MethodGet, c.path, "")
		if w.Code != c.code {
			t.Errorf("GET %s = %d, want %d", c.path, w.Code, c.code)
		}
		csp := w.Header().Get("Content-Security-Policy")
		if c.path != "/wp-login.php" && (!strings.Contains(csp, "default-src 'self'") || !strings.Contains(csp, "frame-ancestors 'none'")) {
			t.Errorf("GET %s: CSP header missing or changed: %q", c.path, csp)
		}
		if c.path != "/wp-login.php" && w.Header().Get("X-Frame-Options") != "DENY" {
			t.Errorf("GET %s: X-Frame-Options missing", c.path)
		}
	}
}

func TestIntegrationHomeIsTheResume(t *testing.T) {
	r, items := integrationServer(t)
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	w := get(r, http.MethodGet, "/", "")
	body := html.UnescapeString(w.Body.String())
	for _, want := range []string{resume.Basics.Name, resume.Basics.Label, resume.Summary, `href="/contact"`,
		`<meta name="description" content="` + resume.Summary + `">`, `<meta property="og:title" content="Mitchell Etzel">`,
		`aria-current="page">Résumé`, `href="/posts"`} {
		if !strings.Contains(body, want) {
			t.Errorf("home missing %q", want)
		}
	}
	if strings.Contains(body, `href="/realtor"`) {
		t.Error("home must not link /realtor in the nav, footer or page")
	}
	for _, job := range resume.Work {
		if job.Company != "" && !strings.Contains(body, job.Company) {
			t.Errorf("home missing employer %q", job.Company)
		}
	}
	for _, it := range items {
		if !strings.Contains(body, `href="/article/`+strconv.Itoa(it.PostID)+`"`) {
			t.Errorf("home writing strip missing post %d", it.PostID)
		}
	}
}

func TestIntegrationAllFiveArticlesRenderInFull(t *testing.T) {
	r, items := integrationServer(t)
	if len(items) != 5 {
		t.Fatalf("want 5 articles, got %d", len(items))
	}
	posts := get(r, http.MethodGet, "/posts", "").Body.String()
	for _, it := range items {
		if !strings.Contains(posts, template.HTMLEscapeString(it.PostTitle)) {
			t.Errorf("/posts missing %q", it.PostTitle)
		}
		w := get(r, http.MethodGet, "/article/"+strconv.Itoa(it.PostID), "")
		body := w.Body.String()
		// stored HTML plus only lazy images and keyboard-reachable slide tracks
		if !strings.Contains(body, string(view.FocusableSliders(view.LazyImages(template.HTML(it.HTMLHold))))) {
			t.Errorf("article %d body not rendered verbatim", it.PostID)
		}
		if !strings.Contains(body, string(view.HeroImage(template.HTML(it.ArticlePicture)))) {
			t.Errorf("article %d hero picture missing", it.PostID)
		}
		for _, want := range []string{"<title>" + template.HTMLEscapeString(it.ShortTitle) + "</title>", `<meta property="og:type" content="article">`, "min read", `id="article-body"`} {
			if !strings.Contains(body, want) {
				t.Errorf("article %d missing %q", it.PostID, want)
			}
		}
	}
}

var (
	pictureTag  = regexp.MustCompile(`(?s)<img\s[^>]*>`)
	pictureFile = regexp.MustCompile(`/public/images/posts/([\w-]+\.webp)`)
)

// The posts, category and article pages missed their speed and weight limits on
// PNG covers and heroes of up to 1 MiB on a phone. Each picture has a budget,
// and only the first one of a page is asked for before it is scrolled to.
func TestPostPicturesStayLight(t *testing.T) {
	r, items := integrationServer(t)
	budgetKiB := map[string]int64{"cover-800": 70, "cover-1000": 100, "cover-1200": 120, "article-750": 85, "article-960": 130, "article-1200": 160, "article-1600": 230, "article-2000": 300}
	// These still come from files.mitchelletzel.com, for want of their originals
	// when the copies were made. Take a name out when its copies are added.
	remote := map[string]bool{"EMR": true, "IAC": true, "RG": true}

	pages := []string{"/posts"}
	for _, cat := range []string{"Cloud Services", "Disciplines", "Distributed Systems", "Frontend Development", "My Projects"} {
		pages = append(pages, "/category/"+url.PathEscape(cat))
	}
	for _, it := range items {
		pages = append(pages, "/article/"+strconv.Itoa(it.PostID))
	}
	for _, page := range pages {
		imgs := pictureTag.FindAllString(get(r, http.MethodGet, page, "").Body.String(), -1)
		if len(imgs) == 0 {
			t.Fatalf("%s: no pictures", page)
		}
		for i, img := range imgs {
			first, lazy := strings.Contains(img, `fetchpriority="high"`), strings.Contains(img, `loading="lazy"`)
			if first != (i == 0) || lazy == (i == 0) {
				t.Errorf("%s: picture %d must be %s: %s", page, i, map[bool]string{true: "first in line", false: "lazy"}[i == 0], img)
			}
			if strings.HasPrefix(page, "/article/") && i > 0 {
				continue // inside the text, loaded on scroll
			}
			if m := regexp.MustCompile(`/posts/(\w+)/`).FindStringSubmatch(img); m != nil {
				if !remote[m[1]] {
					t.Errorf("%s: %s has no copies in public/images/posts: %s", page, m[1], img)
				}
				continue
			}
			files := pictureFile.FindAllStringSubmatch(img, -1)
			if len(files) == 0 {
				t.Errorf("%s: unknown picture %s", page, img)
			}
			for _, f := range files {
				name, kind, _ := strings.Cut(strings.TrimSuffix(f[1], ".webp"), "-")
				info, err := os.Stat("public/images/posts/" + f[1])
				if err != nil {
					t.Fatal(err)
				}
				if limit, ok := budgetKiB[kind]; !ok || info.Size() > limit*1024 {
					t.Errorf("%s: %s is %d KiB, limit %d", page, f[1], info.Size()/1024, limit)
				}
				if remote[name] {
					t.Errorf("%s has copies now: take it out of remote", name)
				}
			}
		}
	}
}

func TestIntegrationCategoryPagesFilter(t *testing.T) {
	r, items := integrationServer(t)
	for _, cat := range []string{"Disciplines", "Distributed Systems", "My Projects"} {
		body := get(r, http.MethodGet, "/category/"+url.PathEscape(cat), "").Body.String()
		for _, it := range items {
			in := strings.Contains(it.Categories, cat)
			has := strings.Contains(body, `href="/article/`+strconv.Itoa(it.PostID)+`"`)
			if in != has {
				t.Errorf("category %q: post %d listed=%v, want %v", cat, it.PostID, has, in)
			}
		}
	}
}

func TestIntegrationListingsFromTestData(t *testing.T) {
	r, _ := integrationServer(t)
	var all []models.Listing
	if err := json.Unmarshal(get(r, http.MethodGet, "/listings", "").Body.Bytes(), &all); err != nil || len(all) != 5 {
		t.Fatalf("want 5 listings, got %d (%v)", len(all), err)
	}
	var one []models.Listing
	_ = json.Unmarshal(get(r, http.MethodGet, "/listing/1234567890", "").Body.Bytes(), &one)
	if len(one) != 1 || one[0].MLS != "1234567890" {
		t.Errorf("listing lookup: %+v", one)
	}
}

func TestIntegrationContactCaptchaRejectsRobots(t *testing.T) {
	r, _ := integrationServer(t)
	w := get(r, http.MethodPost, "/contact", "name=Jane&email=a%40b.c&message=hi&number=0&robot=1")
	if w.Code != http.StatusUnauthorized || !strings.Contains(html.UnescapeString(w.Body.String()), "Don't be a robot please!") {
		t.Errorf("wrong captcha: status %d", w.Code)
	}
}

var assetRef = regexp.MustCompile(`(?:src|href)="(/public/[^"]+)"`)

func TestIntegrationStaticAssets(t *testing.T) {
	r, _ := integrationServer(t)
	seen := map[string]bool{}
	for _, page := range []string{"/", "/posts", "/article/4", "/contact", "/article/999"} {
		for _, m := range assetRef.FindAllStringSubmatch(get(r, http.MethodGet, page, "").Body.String(), -1) {
			seen[html.UnescapeString(m[1])] = true
		}
	}
	if len(seen) < 8 {
		t.Fatalf("expected the pages to reference assets, found %v", seen)
	}
	fx := false
	for asset := range seen {
		fx = fx || strings.HasPrefix(asset, "/public/js/fx.js?v=")
	}
	if !fx {
		t.Errorf("pages must reference /public/js/fx.js via the asset helper, found %v", seen)
	}
	for asset := range seen {
		w := get(r, http.MethodGet, asset, "")
		if w.Code != http.StatusOK {
			t.Errorf("GET %s = %d", asset, w.Code)
		}
		if !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
			t.Errorf("GET %s: missing immutable cache header", asset)
		}
	}
	if ct := get(r, http.MethodGet, "/public/js/site.js", "").Header().Get("Content-Type"); !strings.Contains(ct, "javascript") {
		t.Errorf("site.js content type %q (module scripts need a JS MIME type)", ct)
	}
}

// Every non-realtor URL in the deploy smoke list must resolve against the
// real router, so local-urls.txt stays in step with the assets and routes.
func TestIntegrationLocalURLList(t *testing.T) {
	r, _ := integrationServer(t)
	f, err := os.Open("../.github/workflows/local-urls.txt")
	if err != nil {
		t.Skip("local-urls.txt not available")
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	n := 0
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		path := strings.TrimPrefix(line, "http://$STUDIO_ADDR:85")
		if line == "" || strings.HasPrefix(path, "/realtor") {
			continue
		}
		if path == "" {
			path = "/"
		}
		n++
		if w := get(r, http.MethodGet, path, ""); w.Code != http.StatusOK {
			t.Errorf("local-urls.txt %s = %d", path, w.Code)
		}
	}
	if n < 40 {
		t.Errorf("only %d URLs checked", n)
	}
}

// Only the reactRealtor article carries the live demo call to action: once
// after the hero and once before the pager.
func TestIntegrationLiveDemoOnlyOnReactRealtorArticle(t *testing.T) {
	r, items := integrationServer(t)
	for _, it := range items {
		body := get(r, http.MethodGet, "/article/"+strconv.Itoa(it.PostID), "").Body.String()
		got := strings.Count(body, `<aside class="live-demo" aria-label="Live demo">`) + strings.Count(body, `<aside class="live-demo live-demo--end" aria-label="Live demo, end of post">`)
		// The stored article body already links /realtor once; count only the CTA links.
		links := strings.Count(body, `live-demo-link" href="/realtor"`)
		if it.PostID == handlers.ReactRealtorPostID {
			if got != 2 || links != 2 {
				t.Errorf("article %d: want 2 live demo blocks and 2 live demo links, got %d and %d", it.PostID, got, links)
			}
			for _, w := range []string{`<p class="live-demo-eyebrow">Live demo</p>`, "Realtor web app", "React and Vite front end served by this site&#39;s Go server.", `class="btn btn-primary live-demo-link" href="/realtor">Open the live demo</a>`} {
				if !strings.Contains(body, w) {
					t.Errorf("article %d missing %q", it.PostID, w)
				}
			}
			if strings.Index(body, `class="live-demo"`) > strings.Index(body, `id="article-body"`) {
				t.Error("first live demo block must come before the body")
			}
			continue
		}
		if got != 0 || links != 0 {
			t.Errorf("article %d must not have a live demo (blocks %d, links %d)", it.PostID, got, links)
		}
	}
}

// Cached HTML pages revalidate in the browser and cache at the CDN, on the
// first (rendered) hit and on the second (served by the cache store) hit.
// The query string keeps each URL out of the store until its first request.
func TestIntegrationCachedPagesSendHTMLCacheControl(t *testing.T) {
	r, _ := integrationServer(t)
	for _, path := range []string{"/", "/posts", "/article/4", "/category/Disciplines"} {
		url := path + "?cachehdr=1"
		for _, hit := range []string{"first", "second"} {
			w := get(r, http.MethodGet, url, "")
			if w.Code != http.StatusOK {
				t.Fatalf("GET %s (%s hit) = %d", url, hit, w.Code)
			}
			if got := w.Header().Get("Cache-Control"); got != handlers.HTMLCacheControl {
				t.Errorf("GET %s (%s hit): Cache-Control %q, want %q", url, hit, got, handlers.HTMLCacheControl)
			}
		}
	}
	const immutable = "public, max-age=31536000, immutable"
	if got := get(r, http.MethodGet, "/public/site.webmanifest", "").Header().Get("Cache-Control"); got != immutable {
		t.Errorf("/public Cache-Control %q, want %q", got, immutable)
	}
}
