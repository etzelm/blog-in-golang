package main

import (
	"html"
	"html/template"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/handlers"
	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/view"
	"github.com/gin-gonic/gin"
)

// renderPage renders one of the real templates in templates/ with data.
func renderPage(t *testing.T, name string, data gin.H) string {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.SetFuncMap(view.Funcs())
	r.LoadHTMLGlob("templates/*")
	r.GET("/", func(c *gin.Context) { c.HTML(http.StatusOK, name, data) })
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("%s: status %d", name, w.Code)
	}
	return w.Body.String()
}

var scriptTag = regexp.MustCompile(`<script[^>]*>`)

// assertShell checks what every page must have: responsive viewport, no
// inline scripts (the CSP must not need 'unsafe-inline'), cache-busted
// assets that exist on disk, landmarks and the skip link.
func assertShell(t *testing.T, name, body string) {
	t.Helper()
	if !strings.Contains(body, `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`) {
		t.Errorf("%s: responsive viewport missing", name)
	}
	if strings.Contains(body, "width=1024") {
		t.Errorf("%s: fixed 1024 viewport still present", name)
	}
	for _, tag := range scriptTag.FindAllString(body, -1) {
		if !strings.Contains(tag, " src=") {
			t.Errorf("%s: inline script %q", name, tag)
		}
	}
	for _, asset := range []string{"/public/js/theme-init.js?v=", "/public/css/site-min.css?v=", "/public/js/site.js?v=", "/public/js/fx.js?v="} {
		if !strings.Contains(body, asset) {
			t.Errorf("%s: missing cache-busted %s", name, asset)
		}
	}
	for _, f := range []string{"public/js/theme-init.js", "public/css/site-min.css", "public/js/site.js", "public/js/fx.js", "public/fonts/geist-latin-wght-normal.woff2", "public/fonts/geist-mono-latin-wght-normal.woff2"} {
		if _, err := os.Stat(f); err != nil {
			t.Errorf("asset %s missing: %v", f, err)
		}
	}
	for _, s := range []string{`<a class="skip-link" href="#main">`, `<main id="main"`, `<header class="site-header">`, `<footer class="site-footer">`, `<nav class="nav-links" aria-label="Primary" data-slide-group>`, `og:title`} {
		if !strings.Contains(body, s) {
			t.Errorf("%s: missing %q", name, s)
		}
	}
	// a test site behind a sign-in gives the manifest only to who is signed in
	if !strings.Contains(body, `<link rel="manifest" href="/public/site.webmanifest" crossorigin="use-credentials">`) {
		t.Errorf("%s: the manifest is asked for without cookies", name)
	}
	for _, s := range []string{"jquery", "modernizr", "plugins.js", "main-min.css"} {
		if strings.Contains(body, s) {
			t.Errorf("%s: still references %s", name, s)
		}
	}
}

func TestTemplatesHomeShowsWholeResume(t *testing.T) {
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	posts := []models.Article{{PostID: 4, PostTitle: "AWS's Elastic Map Reduce Offering", PostType: "standard", ModifiedDate: "November 26th, 2020", Categories: []models.Category{{Category: "Cloud Services"}}}}
	body := renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": resume, "nav": "resume", "posts": posts, "description": resume.Summary})
	assertShell(t, "about.html", body)
	if !strings.Contains(body, `href="https://files.mitchelletzel.com/Mitchell-Etzel's-Resume.pdf"`) {
		t.Error("home page missing the résumé PDF link")
	}
	// Compare text after unescaping so "C++" matches "C&#43;&#43;".
	body = html.UnescapeString(body)
	esc := func(s string) string { return s }
	want := []string{esc(resume.Basics.Name), esc(resume.Basics.Label), esc(resume.Summary), `href="/contact"`, "github.com/etzelm", "linkedin.com/in/etzelm", `aria-current="page">Résumé`, `href="/article/4"`, "What a journey it's been building and securing cloud systems"}
	if strings.Contains(body, `href="/realtor"`) {
		t.Error("home page must not link /realtor")
	}
	for _, w := range resume.Work {
		want = append(want, esc(w.Title), esc(w.Dates), esc(w.Company), esc(w.Intro))
		for _, b := range w.Bullets {
			want = append(want, esc(b))
		}
		for _, m := range w.Meta {
			want = append(want, esc(m.Label), esc(m.Value))
		}
		for _, s := range w.SubEntries {
			want = append(want, esc(view.TrimColon(s.Title)), esc(s.Dates))
			for _, b := range s.Bullets {
				want = append(want, esc(b))
			}
			for _, m := range s.Meta {
				want = append(want, esc(m.Label), esc(m.Value))
			}
		}
	}
	for _, e := range resume.Education {
		want = append(want, esc(e.Degree), esc(e.School), esc(e.AttendedShort))
	}
	for _, s := range resume.Skills {
		want = append(want, esc(s.Category))
		for _, item := range s.List() {
			want = append(want, esc(item))
		}
	}
	for _, w := range want {
		if w != "" && !strings.Contains(body, w) {
			t.Errorf("home page missing %q", w)
		}
	}
}

func TestTemplatesPostsAndCategory(t *testing.T) {
	panels := []models.Article{
		{PostID: 6, PostType: "quote", Excerpt: "A quote has no picture"},
		{PostID: 5, PostTitle: "IAC", PostType: "standard", Excerpt: "<i>ex</i>", ModifiedDate: "March 20th, 2022", PanelPicture: `<div class="entry__thumb"><img src="x.png" alt=""></div>`, Categories: []models.Category{{Category: "Distributed Systems"}}},
		{PostID: 4, PostTitle: "EMR", PostType: "standard", PanelPicture: `<img src="y.png" alt="">`},
	}
	body := renderPage(t, "index.html", gin.H{"title": "Blog Posts", "payload": panels, "nav": "posts", "categories": []string{"Distributed Systems"}})
	assertShell(t, "index.html", body)
	for _, w := range []string{`href="/article/5"`, "<i>ex</i>", `href="/category/Distributed%20Systems"`, `<img fetchpriority="high" src="x.png"`, `<img loading="lazy" decoding="async" src="y.png"`, `<div class="post-thumb" inert>`, `href="/posts" aria-current="page">All`} {
		if !strings.Contains(body, w) {
			t.Errorf("posts page missing %q", w)
		}
	}
	body = renderPage(t, "index.html", gin.H{"title": "Distributed Systems", "payload": panels, "category": "Distributed Systems", "IsCategory": true, "nav": "posts", "categories": []string{"Distributed Systems", "My Projects"}})
	if !strings.Contains(body, `href="/category/Distributed%20Systems" aria-current="page"`) || strings.Contains(body, `href="/posts" aria-current="page">All`) {
		t.Error("category page should mark its own chip as current")
	}
	empty := renderPage(t, "index.html", gin.H{"title": "Blog Posts", "payload": []models.Article{}})
	if !strings.Contains(empty, "No posts to show right now.") {
		t.Error("empty state missing")
	}
}

func TestTemplatesArticleKeepsBody(t *testing.T) {
	html := `<div class="entry__content"><p class="lead drop-cap">Body text.</p><pre><code>x := 1</code></pre><img src="a.png" alt=""></div>`
	a := &models.Article{PostID: 4, PostTitle: "AWS's Elastic Map Reduce Offering", ShortTitle: "Intro to AWS EMR", Author: `<a style="color:#9C6708;" href="/">Mitchell Etzel</a>`, CreatedDate: "November 26th, 2020", ModifiedDate: "November 26th, 2020", ArticlePicture: `<div class="media-wrap"><img src="hero.png" alt=""></div>`, HTMLHold: template.HTML(html), PostType: "standard", Categories: []models.Category{{Category: "Cloud Services"}}}
	older := &models.Article{PostID: 2, PostTitle: "Older post"}
	body := renderPage(t, "article.html", gin.H{"title": a.ShortTitle, "payload": a, "nav": "posts", "readingMinutes": 3, "older": older})
	assertShell(t, "article.html", body)
	for _, w := range []string{`<p class="lead drop-cap">Body text.</p><pre><code>x := 1</code></pre><img loading="lazy" decoding="async" src="a.png" alt="">`, `<img fetchpriority="high" src="hero.png" alt="">`, "AWS&#39;s Elastic Map Reduce Offering", "3 min read", `href="/article/2" rel="prev"`, `id="article-body"`, "First posted", "Last modified", `>Mitchell Etzel</a>`} {
		if !strings.Contains(body, w) {
			t.Errorf("article page missing %q", w)
		}
	}
	if strings.Contains(body, `rel="next"`) {
		t.Error("no newer link expected")
	}
	if strings.Contains(body, "live-demo") {
		t.Error("live demo block must not render without liveDemo data")
	}
	demo := renderPage(t, "article.html", gin.H{"title": a.ShortTitle, "payload": a, "nav": "posts", "readingMinutes": 3, "liveDemo": &handlers.LiveDemo{Href: "/realtor", Label: "Open the live demo", Heading: "Realtor web app", Text: "Text."}})
	if n := strings.Count(demo, `<a class="btn btn-primary live-demo-link" href="/realtor">Open the live demo</a>`); n != 2 {
		t.Errorf("want 2 live demo links, got %d", n)
	}
}

func TestTemplatesFormsAndStatusPages(t *testing.T) {
	contact := renderPage(t, "contact.html", gin.H{"title": "Contact Me", "RandomOne": 3, "RandomTwo": 5, "nav": "contact"})
	assertShell(t, "contact.html", contact)
	for _, w := range []string{`action="/contact"`, `name="name"`, `name="email"`, `name="website"`, `name="message"`, `name="number"`, `name="robot" value="1"`, "3 + 5 = ?", `<label for="cName">`, `class="field-error"`} {
		if !strings.Contains(contact, w) {
			t.Errorf("contact page missing %q", w)
		}
	}
	auth := renderPage(t, "auth.html", gin.H{"title": "Simple Auth Page"})
	assertShell(t, "auth.html", auth)
	for _, w := range []string{`action="/auth"`, `name="email"`, `name="password"`, `type="password"`} {
		if !strings.Contains(auth, w) {
			t.Errorf("auth page missing %q", w)
		}
	}
	errPage := renderPage(t, "error.html", gin.H{"title": "404 (Not Found)", "error": "Please provide a valid Article ID."})
	assertShell(t, "error.html", errPage)
	if !strings.Contains(errPage, `<p class="status-big" aria-hidden="true" data-text="404">404</p>`) {
		t.Error("error page must render the aria-hidden .status-big with the code")
	}
	if !strings.Contains(errPage, "404 (Not Found)") || !strings.Contains(errPage, "Please provide a valid Article ID.") {
		t.Error("error page must show the status title and message")
	}
	secure := renderPage(t, "secure.html", gin.H{"title": "Simple Secure Page", "payload": "a@b.c", "ip": "1.2.3.4"})
	if !strings.Contains(secure, "Thanks for reaching out a@b.c @ 1.2.3.4, you knew the secrets!") {
		t.Error("secure page text changed")
	}
	resp := renderPage(t, "response.html", gin.H{"title": "Thank You!"})
	if !strings.Contains(resp, "I'll be in touch as soon as I get around to reading the DynamoDB table!") {
		t.Error("response page text changed")
	}
}

// countOf counts exact occurrences of needle in body.
func countOf(body, needle string) int { return strings.Count(body, needle) }

// expectCounts asserts every needle appears exactly as often as the data says.
func expectCounts(t *testing.T, what, body string, want map[string]int) {
	t.Helper()
	for needle, n := range want {
		if got := countOf(body, needle); got != n {
			t.Errorf("%s: %q appears %d times, want %d", what, needle, got, n)
		}
	}
}

// The home content shows every résumé string exactly as many times as the
// data holds it.
func TestTemplatesHomeRendersEveryResumeStringOnce(t *testing.T) {
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	raw := renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": resume, "nav": "resume", "description": resume.Summary})
	body := html.UnescapeString(raw)
	body = body[strings.Index(body, `<main id="main"`):]

	g0 := strings.Index(body, `<div class="skills-grid bleed ruled">`)
	g1 := strings.Index(body, `id="writing"`) // skills is followed by writing
	if g0 < 0 || g1 < g0 {
		t.Fatal("skills grid missing")
	}
	grid := body[g0:g1]
	visible := body

	expectCounts(t, "hero", visible, map[string]int{
		`id="hero-name">` + resume.Basics.Name + `</h1>`:                          1,
		`<p class="hero-role rise" style="--i:1">` + resume.Basics.Label + `</p>`: 1,
		`<p class="hero-summary rise" style="--i:2">` + resume.Summary + `</p>`:   1,
		`<input type="checkbox" id="hero-more" class="hero-more">`:                1,
		`<label class="hero-more-label rise" style="--i:2" for="hero-more">`:      1,
	})

	titles, companies, dates, subDates := map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}
	intros, bullets, metas, heads := map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}
	addBody := func(intro string, ms []models.ResumeMeta, bs []string) {
		if intro != "" {
			intros[`<p class="tl-intro">`+intro+`</p>`]++
		}
		for _, m := range ms {
			metas[`<div><dt>`+m.Label+`</dt><dd>`+m.Value+`</dd></div>`]++
		}
		for _, b := range bs {
			bullets[`<li>`+b+`</li>`]++
		}
	}
	for _, w := range resume.Work {
		titles[`<h3 class="tl-title">`+w.Title+`</h3>`]++
		if w.Company != "" {
			companies[`<p class="tl-company">`+w.Company+`</p>`]++
		}
		dates[`<p class="tl-dates">`+w.Dates+`</p>`]++
		addBody(w.Intro, w.Meta, w.Bullets)
		for _, s := range w.SubEntries {
			heads[`<h4>`+view.TrimColon(s.Title)+`</h4>`]++
			subDates[`<span class="tl-sub-dates">`+s.Dates+`</span>`]++
			addBody(s.Intro, s.Meta, s.Bullets)
		}
	}
	for what, m := range map[string]map[string]int{"titles": titles, "companies": companies, "dates": dates, "sub dates": subDates, "intros": intros, "bullets": bullets, "meta": metas, "sub titles": heads} {
		expectCounts(t, what, visible, m)
	}
	for _, e := range resume.Education {
		for _, s := range []string{e.Degree, e.School, e.AttendedShort} {
			if !strings.Contains(visible, s) {
				t.Errorf("education missing %q", s)
			}
		}
	}

	// Every skill item shows once per occurrence in the grouped list.
	skills := map[string]int{}
	for _, s := range resume.Skills {
		expectCounts(t, "skill category", grid, map[string]int{`<h3 class="label">` + s.Category + `</h3>`: 1})
		for _, item := range s.List() {
			skills[`<li class="chip">`+item+`</li>`]++
		}
	}
	expectCounts(t, "skills grid", grid, skills)
}

// stripTags returns the text of an HTML fragment without its tags.
func stripTags(s string) string { return regexp.MustCompile(`<[^>]*>`).ReplaceAllString(s, "") }

// Each highlight keeps the résumé value exactly: the figure and the unit are
// split by view.SplitStat and, read as text, join back to the source string.
func TestTemplatesHomeStatsKeepExactSourceText(t *testing.T) {
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	body := html.UnescapeString(renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": resume, "nav": "resume"}))
	values := regexp.MustCompile(`(?s)<p class="stat-value">(.*?)</p>`).FindAllStringSubmatch(body, -1)
	var want []string
	for _, w := range resume.Work {
		for _, m := range w.Meta {
			if m.Label == "Operating Costs Reduced" {
				want = append(want, m.Value)
			}
		}
	}
	if len(want) < 2 {
		t.Fatalf("expected at least 2 cost stats, got %d", len(want))
	}
	if len(values) != len(want) {
		t.Fatalf("rendered %d .stat-value, want %d", len(values), len(want))
	}
	for i, v := range want {
		if got := stripTags(values[i][1]); got != v {
			t.Errorf("stat value text %q, want exactly %q", got, v)
		}
		s := view.SplitStat(v)
		wantHTML := `<span class="stat-figure" data-countup>` + s.Figure + `</span>`
		if s.Rest != "" {
			wantHTML += ` <span class="stat-unit">` + s.Rest + `</span>`
		}
		if values[i][1] != wantHTML {
			t.Errorf("stat markup %q, want %q", values[i][1], wantHTML)
		}
	}
}

// Home sections follow the résumé PDF: hero, highlights, experience,
// production order (Mitchell 12-26): hero, featured lead section, education,
// about, work history with the highlights strip as its lead-in, skills,
// writing.
func TestTemplatesHomeSectionOrder(t *testing.T) {
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	body := renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": resume, "nav": "resume"})
	last := -1
	for _, marker := range []string{`id="hero-name"`, `id="featured"`, `id="education"`, `id="about"`, `id="experience"`, `aria-label="Highlights"`, `id="skills"`, `id="writing"`} {
		i := strings.Index(body, marker)
		if i < 0 {
			t.Fatalf("home page missing %s", marker)
		}
		if i <= last {
			t.Errorf("%s appears out of order", marker)
		}
		last = i
	}
	for _, idx := range []string{"01", "02", "03", "04", "05"} {
		if !strings.Contains(body, `<span class="section-index">`+idx+`</span>`) {
			t.Errorf("section index %s missing", idx)
		}
	}
}

// The removed decorations must not come back in any page.
func TestTemplatesNoRemovedDecorations(t *testing.T) {
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	article := &models.Article{PostID: 4, PostTitle: "T", PostType: "standard"}
	pages := map[string]string{
		"about":   renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": resume, "nav": "resume"}),
		"posts":   renderPage(t, "index.html", gin.H{"title": "Blog Posts", "payload": []models.Article{}}),
		"article": renderPage(t, "article.html", gin.H{"title": "T", "payload": article, "nav": "posts"}),
		"contact": renderPage(t, "contact.html", gin.H{"title": "Contact Me", "RandomOne": 1, "RandomTwo": 2}),
		"error":   renderPage(t, "error.html", gin.H{"title": "404", "error": "x"}),
	}
	for name, body := range pages {
		for _, banned := range []string{"marquee", "hero-fx", "aurora", "hero-badge", "footer-wordmark", "hero-links", "tl-rail", "tl-dates-inline", "magnetic", "data-tilt"} {
			if strings.Contains(body, banned) {
				t.Errorf("%s page still contains %q", name, banned)
			}
		}
		if !strings.Contains(body, `class="frame-lines"`) {
			t.Errorf("%s page missing the frame lines", name)
		}
	}
}

func TestTemplatesTerrainMotifs(t *testing.T) {
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	article := &models.Article{PostID: 4, PostTitle: "T", PostType: "standard"}
	pages := map[string]string{
		"about":   renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": resume, "nav": "resume"}),
		"posts":   renderPage(t, "index.html", gin.H{"title": "Blog Posts", "payload": []models.Article{}}),
		"article": renderPage(t, "article.html", gin.H{"title": "T", "payload": article, "nav": "posts"}),
		"contact": renderPage(t, "contact.html", gin.H{"title": "Contact Me", "RandomOne": 1, "RandomTwo": 2}),
		"error":   renderPage(t, "error.html", gin.H{"title": "404 (Not Found)", "error": "x"}),
	}
	for name, body := range pages {
		if !strings.Contains(body, `<div class="container footer-skyline" aria-hidden="true"><span class="profile"></span></div>`) {
			t.Errorf("%s: footer skyline missing", name)
		}
		if !strings.Contains(body, `--profile-url: url(/public/terrain/skyline.svg?v=`) && !strings.Contains(body, `--profile-url: url(&#39;/public/terrain/skyline.svg?v=`) && !strings.Contains(body, `--profile-url: url(&#34;/public/terrain/skyline.svg?v=`) {
			t.Errorf("%s: skyline url must carry the content hash", name)
		}
		if !strings.Contains(body, `<a href="/public/terrain/NOTICE.md?v=`) || !strings.Contains(body, "Terrain: USGS 3DEP 1 and 1/3 arc-second DEMs. Names: USGS GNIS. Public domain.") {
			t.Errorf("%s: footer attribution link missing", name)
		}
		if !strings.Contains(body, "Public domain.</a> Vertical scale 1.25x.</p>") {
			t.Errorf("%s: footer must state the vertical scale of the terrain", name)
		}
	}
	if n := countOf(pages["about"], `<span class="profile" aria-hidden="true"></span>`); n != 5 {
		t.Errorf("home: want a divider profile on each of 5 sections, got %d", n)
	}
	for _, name := range []string{"posts", "article", "contact"} {
		if !strings.Contains(pages[name], `<div class="divider" aria-hidden="true"><span class="profile"></span></div>`) {
			t.Errorf("%s: divider missing", name)
		}
	}
	for _, name := range []string{"posts", "article", "contact", "error"} {
		if strings.Contains(pages[name], "/public/js/terrain") || strings.Contains(pages[name], "data-hero") {
			t.Errorf("%s: must not load the WebGL terrain", name)
		}
	}
	for _, w := range []string{`class="off-trail-map" aria-hidden="true"`, "contours.svg?v=", "Off trail", "This page is not on the map.", `href="/">Back to the résumé</a>`, `href="/posts">Browse posts</a>`, "<h1>Uh oh, something went wrong!</h1>", `class="status-code">404 (Not Found)`} {
		if !strings.Contains(pages["error"], w) {
			t.Errorf("404 page missing %q", w)
		}
	}
	other := renderPage(t, "error.html", gin.H{"title": "500 (Server Error)", "error": "x"})
	if strings.Contains(other, "off-trail") || !strings.Contains(other, "/public/images/error.png") {
		t.Error("only 404 gets the off trail map")
	}
}

// The header brand is the "ME" mark only; the accessible name carries the
// full name. The footer brand keeps its text.
func TestTemplatesHeaderBrandIsTheMarkOnly(t *testing.T) {
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	body := renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": resume, "nav": "resume"})
	h0 := strings.Index(body, `<header class="site-header">`)
	h1 := strings.Index(body, `</header>`)
	f0 := strings.Index(body, `<footer class="site-footer">`)
	if h0 < 0 || h1 < h0 || f0 < 0 {
		t.Fatal("header or footer missing")
	}
	header, footer := body[h0:h1], body[f0:]
	brand := regexp.MustCompile(`(?s)<a class="brand"[^>]*>.*?</a>`).FindString(header)
	// the accessible name comes from hidden text, not aria-label, so the
	// decorative mark cannot mismatch it (WCAG 2.5.3, axe label-content-name-mismatch)
	if !strings.Contains(brand, `href="/"`) || strings.Contains(brand, "aria-label") || !strings.Contains(brand, `<span class="visually-hidden">Mitchell Etzel, home</span>`) {
		t.Errorf("header brand needs href / and the hidden name text, no aria-label: %s", brand)
	}
	if !strings.Contains(brand, `<span class="brand-mark" aria-hidden="true">ME</span>`) {
		t.Errorf("header brand must show the ME mark: %s", brand)
	}
	if strings.Contains(brand, "brand-name") || strings.Contains(brand, ">Mitchell Etzel<") {
		t.Errorf("header brand must not show the name text: %s", brand)
	}
	if !strings.Contains(footer, `<span class="brand-name">Mitchell Etzel</span>`) {
		t.Error("footer brand must keep its text")
	}
}

// The featured lead section renders from resume.json, first after the hero.
func TestTemplatesFeaturedRendersFromResume(t *testing.T) {
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	if resume.Featured == nil || resume.Featured.Title == "" || len(resume.Featured.Items) == 0 {
		t.Fatalf("resume.json must carry a featured block: %+v", resume.Featured)
	}
	body := renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": resume, "nav": "resume"})
	sec := regexp.MustCompile(`(?s)<section class="container section featured" id="featured"[^>]*data-shot="featured">.*?</section>`).FindString(body)
	if sec == "" {
		t.Fatal("section#featured (class featured, data-shot featured) missing")
	}
	if strings.Count(body, `id="featured"`) != 1 {
		t.Error("exactly one #featured section expected")
	}
	text := html.UnescapeString(sec)
	for _, w := range []string{resume.Featured.Title, resume.Featured.Intro} {
		if w != "" && !strings.Contains(text, w) {
			t.Errorf("featured missing %q", w)
		}
	}
	if n := strings.Count(sec, `<li class="featured-item">`); n != len(resume.Featured.Items) {
		t.Errorf("%d featured items, want %d", n, len(resume.Featured.Items))
	}
	for _, it := range resume.Featured.Items {
		for _, w := range []string{it.Title, it.Meta, it.Detail} {
			if w != "" && !strings.Contains(text, w) {
				t.Errorf("featured item missing %q", w)
			}
		}
		if !strings.Contains(text, `<a class="featured-link" href="`+it.Link+`" target="_blank" rel="noopener noreferrer">`) {
			t.Errorf("featured link for %q must open in a new tab with rel noopener noreferrer", it.Title)
		}
	}
	if !regexp.MustCompile(`<ul class="featured-list">\s*<li class="featured-item">\s*<a class="featured-link"`).MatchString(sec) {
		t.Error("expected .featured-list > .featured-item > a.featured-link")
	}
}

// Without a featured key the page has no #featured section and no extra
// vista (with terrain: one vista per remaining section).
func TestTemplatesAbsentFeaturedRendersNothing(t *testing.T) {
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	fixture := *resume
	fixture.Featured = nil
	terrain, err := models.LoadTerrain(models.TerrainDir)
	if err != nil {
		t.Fatal(err)
	}
	withKey := renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": resume, "Terrain": terrain, "nav": "resume"})
	body := renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": &fixture, "Terrain": terrain, "nav": "resume"})
	if strings.Contains(body, "featured") {
		t.Error("no featured key must render nothing featured")
	}
	const vista = `<div class="vista" aria-hidden="true">`
	if got, want := strings.Count(body, vista), strings.Count(withKey, vista)-1; got != want {
		t.Errorf("%d vistas without featured, want %d (one less than with it)", got, want)
	}
	if !strings.Contains(body, `id="education"`) || !strings.Contains(body, `id="hero-name"`) {
		t.Error("the rest of the page must still render")
	}
}
