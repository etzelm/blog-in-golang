package main

import (
	"encoding/json"
	"encoding/xml"
	"html"
	"image/jpeg"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/seo"
)

var (
	headBlock  = regexp.MustCompile(`(?s)<head>.*</head>`)
	metaTag    = regexp.MustCompile(`<meta (?:property|name)="([^"]+)" content="([^"]*)">`)
	canonTag   = regexp.MustCompile(`<link rel="canonical" href="([^"]*)">`)
	titleTag   = regexp.MustCompile(`<title>([^<]*)</title>`)
	jsonLDTags = regexp.MustCompile(`(?s)<script type="application/ld\+json">(.*?)</script>`)
)

// headOf is what a crawler reads from a page: its meta tags (the last one of
// a name wins), canonical links, title and JSON-LD blocks.
type headOf struct {
	meta      map[string]string
	canonical []string
	title     string
	jsonld    []map[string]any
}

func readHead(t *testing.T, path, body string) headOf {
	t.Helper()
	head := headBlock.FindString(body)
	h := headOf{meta: map[string]string{}}
	for _, m := range metaTag.FindAllStringSubmatch(head, -1) {
		h.meta[m[1]] = html.UnescapeString(m[2])
	}
	for _, m := range canonTag.FindAllStringSubmatch(head, -1) {
		h.canonical = append(h.canonical, m[1])
	}
	if m := titleTag.FindStringSubmatch(head); m != nil {
		h.title = html.UnescapeString(m[1])
	}
	for _, m := range jsonLDTags.FindAllStringSubmatch(head, -1) {
		var v map[string]any
		if err := json.Unmarshal([]byte(m[1]), &v); err != nil {
			t.Errorf("%s: JSON-LD does not parse: %v", path, err)
			continue
		}
		h.jsonld = append(h.jsonld, v)
	}
	if strings.Count(body, "<script type=\"application/ld+json\">") != len(h.jsonld) {
		t.Errorf("%s: JSON-LD outside the head", path)
	}
	return h
}

// typed finds the JSON-LD node of a type.
func (h headOf) typed(typ string) map[string]any {
	for _, g := range h.jsonld {
		for _, n := range g["@graph"].([]any) {
			if m := n.(map[string]any); m["@type"] == typ {
				return m
			}
		}
	}
	return nil
}

var heroSrc = regexp.MustCompile(`src="(https://files\.mitchelletzel\.com/[^"]+)"`)

func TestSEOEveryPublicPageHasItsOwnPreview(t *testing.T) {
	r, items := integrationServer(t)
	paths := []string{"/", "/posts", "/category/Distributed%20Systems", "/category/Disciplines", "/contact"}
	for _, it := range items {
		paths = append(paths, "/article/"+strconv.Itoa(it.PostID))
	}
	titles, descriptions := map[string]string{}, map[string]string{}
	for _, p := range paths {
		w := get(r, http.MethodGet, p, "")
		if w.Code != http.StatusOK {
			t.Fatalf("GET %s = %d", p, w.Code)
		}
		h := readHead(t, p, w.Body.String())
		want := "https://mitchelletzel.com" + p
		if len(h.canonical) != 1 || h.canonical[0] != want || h.meta["og:url"] != want {
			t.Errorf("%s: canonical %v, og:url %q, want %s", p, h.canonical, h.meta["og:url"], want)
		}
		if _, ok := h.meta["robots"]; ok {
			t.Errorf("%s: a public page is marked %q", p, h.meta["robots"])
		}
		img := h.meta["og:image"]
		if !strings.HasPrefix(img, "https://files.mitchelletzel.com/") || h.meta["twitter:image"] != img {
			t.Errorf("%s: og:image %q, twitter:image %q", p, img, h.meta["twitter:image"])
		}
		if h.meta["og:image:width"] == "" || h.meta["og:image:height"] == "" {
			t.Errorf("%s: og:image has no size", p)
		}
		if h.meta["twitter:card"] != "summary_large_image" {
			t.Errorf("%s: twitter:card %q", p, h.meta["twitter:card"])
		}
		for _, k := range []string{"og:title", "og:description", "og:type", "og:site_name", "twitter:title", "twitter:description", "description"} {
			if h.meta[k] == "" {
				t.Errorf("%s: %s empty", p, k)
			}
		}
		if h.meta["og:description"] != h.meta["description"] || h.meta["twitter:description"] != h.meta["description"] {
			t.Errorf("%s: descriptions differ", p)
		}
		if other, dup := titles[h.title]; dup {
			t.Errorf("%s and %s share the title %q", p, other, h.title)
		}
		titles[h.title] = p
		if other, dup := descriptions[h.meta["description"]]; dup {
			t.Errorf("%s and %s share the description %q", p, other, h.meta["description"])
		}
		descriptions[h.meta["description"]] = p
		if strings.HasPrefix(p, "/article/") {
			if h.meta["og:type"] != "article" {
				t.Errorf("%s: og:type %q", p, h.meta["og:type"])
			}
			art, crumbs := h.typed("Article"), h.typed("BreadcrumbList")
			if art == nil || crumbs == nil || art["url"] != want || art["image"] != img || art["datePublished"] == nil {
				t.Errorf("%s: Article %v, BreadcrumbList %v", p, art, crumbs)
			}
		}
		if strings.HasPrefix(p, "/category/") && h.typed("BreadcrumbList") == nil {
			t.Errorf("%s: no BreadcrumbList", p)
		}
	}
	// an article shows its own picture: the one at its top
	for _, it := range items {
		p := "/article/" + strconv.Itoa(it.PostID)
		h := readHead(t, p, get(r, http.MethodGet, p, "").Body.String())
		if m := heroSrc.FindStringSubmatch(it.ArticlePicture); m == nil || h.meta["og:image"] != m[1] {
			t.Errorf("%s: og:image %q is not its picture", p, h.meta["og:image"])
		}
	}
}

func TestSEOHomeDescribesMitchell(t *testing.T) {
	r, _ := integrationServer(t)
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	h := readHead(t, "/", get(r, http.MethodGet, "/", "").Body.String())
	if h.meta["og:image"] != seo.Hero.URL || h.meta["og:image:alt"] != seo.Hero.Alt {
		t.Errorf("home picture %q (%q)", h.meta["og:image"], h.meta["og:image:alt"])
	}
	p := h.typed("Person")
	if p == nil || p["name"] != resume.Basics.Name || p["jobTitle"] != resume.Basics.Label || h.typed("ProfilePage") == nil {
		t.Fatalf("Person = %v", p)
	}
	same, _ := json.Marshal(p["sameAs"])
	for _, want := range []string{"https://github.com/etzelm", "https://linkedin.com/in/etzelm"} {
		if !strings.Contains(string(same), want) {
			t.Errorf("sameAs %s missing %s", same, want)
		}
	}
}

func TestSEOPrivatePagesAreNotIndexed(t *testing.T) {
	r, _ := integrationServer(t)
	for _, p := range []string{"/auth", "/nope", "/article/999", "/category/Nope"} {
		h := readHead(t, p, get(r, http.MethodGet, p, "").Body.String())
		if h.meta["robots"] != "noindex" || len(h.canonical) != 0 || len(h.jsonld) != 0 {
			t.Errorf("%s: robots %q, canonical %v, %d JSON-LD", p, h.meta["robots"], h.canonical, len(h.jsonld))
		}
	}
}

func TestSEOSitemapPagesAnswerWithThemselves(t *testing.T) {
	r, items := integrationServer(t)
	w := get(r, http.MethodGet, "/sitemap.xml", "")
	if w.Code != http.StatusOK || strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("sitemap: %d, %q", w.Code, w.Header().Get("Cache-Control"))
	}
	var set struct {
		URLs []struct {
			Loc string `xml:"loc"`
		} `xml:"url"`
	}
	if err := xml.Unmarshal(w.Body.Bytes(), &set); err != nil {
		t.Fatal(err)
	}
	if len(set.URLs) < len(items)+3 {
		t.Errorf("sitemap lists %d pages for %d posts", len(set.URLs), len(items))
	}
	for _, u := range set.URLs {
		p := strings.TrimPrefix(u.Loc, "https://mitchelletzel.com")
		page := get(r, http.MethodGet, p, "")
		h := readHead(t, p, page.Body.String())
		if page.Code != http.StatusOK || len(h.canonical) != 1 || h.canonical[0] != u.Loc {
			t.Errorf("%s: %d, canonical %v", u.Loc, page.Code, h.canonical)
		}
	}
	if head := get(r, http.MethodHead, "/sitemap.xml", ""); head.Code != http.StatusOK {
		t.Errorf("HEAD /sitemap.xml = %d", head.Code)
	}
}

func TestSEORobotsKeepsPrivateRoutesOut(t *testing.T) {
	r, _ := integrationServer(t)
	body := get(r, http.MethodGet, "/robots.txt", "").Body.String()
	for _, want := range []string{"Sitemap: https://mitchelletzel.com/sitemap.xml", "Disallow: /auth", "Disallow: /secure", "Disallow: /api/", "Disallow: /realtor/new", "Disallow: /realtor/my-listing"} {
		if !strings.Contains(body, want) {
			t.Errorf("robots.txt missing %q", want)
		}
	}
	for _, line := range strings.Split(body, "\n") {
		if line == "Disallow: /" || line == "Disallow: /article" || line == "Disallow: /posts" {
			t.Errorf("robots.txt hides public pages: %q", line)
		}
	}
}

func TestSEOHeroPictureIsTheSizeThePagesSay(t *testing.T) {
	f, err := os.Open("data/og/hero.jpg")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	cfg, err := jpeg.DecodeConfig(f)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Width != seo.Hero.Width || cfg.Height != seo.Hero.Height {
		t.Errorf("data/og/hero.jpg is %dx%d, pages say %dx%d", cfg.Width, cfg.Height, seo.Hero.Width, seo.Hero.Height)
	}
	if st, _ := f.Stat(); st.Size() > 300<<10 {
		t.Errorf("data/og/hero.jpg is %d bytes; keep a preview under 300 KiB", st.Size())
	}
}

func TestSEOResumePDFMetadata(t *testing.T) {
	typ, err := os.ReadFile("data/resume.typ")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"author: b.name", "description: data.summary", `keywords: b.at("keywords"`} {
		if !strings.Contains(string(typ), want) {
			t.Errorf("resume.typ document metadata missing %q", want)
		}
	}
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	kw := resume.Basics.Keywords
	if len(kw) == 0 || len(kw) > 12 {
		t.Errorf("%d keywords: want a short, honest list", len(kw))
	}
	seen := map[string]bool{}
	for _, k := range kw {
		if seen[strings.ToLower(k)] || strings.TrimSpace(k) != k || k == "" {
			t.Errorf("keyword %q repeated or padded", k)
		}
		seen[strings.ToLower(k)] = true
	}
}
