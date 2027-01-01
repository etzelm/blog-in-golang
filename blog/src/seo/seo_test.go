package seo

import (
	"encoding/json"
	"encoding/xml"
	"html/template"
	"reflect"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/models"
)

// jsonOf marshals a JSON-LD value the way html/template does (encoding/json).
func jsonOf(t *testing.T, v any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func nodes(t *testing.T, h Head) map[string]map[string]any {
	t.Helper()
	g := jsonOf(t, h.JSONLD)
	if g["@context"] != "https://schema.org" {
		t.Fatalf("@context = %v", g["@context"])
	}
	out := map[string]map[string]any{}
	for _, n := range g["@graph"].([]any) {
		m := n.(map[string]any)
		out[m["@type"].(string)] = m
	}
	return out
}

func TestPaths(t *testing.T) {
	if got := Canonical("/posts"); got != "https://mitchelletzel.com/posts" {
		t.Errorf("Canonical = %q", got)
	}
	if got := CategoryPath("Distributed Systems"); got != "/category/Distributed%20Systems" {
		t.Errorf("CategoryPath = %q", got)
	}
	if got := ArticlePath(5); got != "/article/5" {
		t.Errorf("ArticlePath = %q", got)
	}
}

func TestText(t *testing.T) {
	got := Text(template.HTML("If you&#39;ve read <i><a href=\"x\">the\n  book</a></i> &amp; more"))
	if got != "If you've read the book & more" {
		t.Errorf("Text = %q", got)
	}
}

func TestDate(t *testing.T) {
	for in, want := range map[string]string{
		"November 26th, 2020": "2020-11-26", "April 1st, 2018": "2018-04-01", "May 2nd, 2020": "2020-05-02",
		"March 3rd, 2022": "2022-03-03", " March 20th, 2022 ": "2022-03-20", "2022-03-20": "", "": "",
	} {
		if got := Date(in); got != want {
			t.Errorf("Date(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestArticleImage(t *testing.T) {
	a := &models.Article{PostTitle: "SRE &amp; me", ArticlePicture: `<img src="https://files.mitchelletzel.com/posts/SRE/SRE-article-1000.png" srcset="https://files.mitchelletzel.com/posts/SRE/SRE-article-2000.png 2000w">`}
	want := Image{URL: "https://files.mitchelletzel.com/posts/SRE/SRE-article-1000.png", Width: 1000, Height: 500, Alt: "SRE & me"}
	if got := ArticleImage(a); got != want {
		t.Errorf("ArticleImage = %+v, want %+v", got, want)
	}
	// a picture named otherwise: its size is unknown
	a.ArticlePicture = `<img src="https://files.mitchelletzel.com/posts/X/x.jpg">`
	if got := ArticleImage(a); got.URL != "https://files.mitchelletzel.com/posts/X/x.jpg" || got.Width != 0 || got.Height != 0 {
		t.Errorf("ArticleImage other name = %+v", got)
	}
	// no picture at all: the hero still
	a.ArticlePicture = ""
	if got := ArticleImage(a); got != Hero {
		t.Errorf("ArticleImage without a picture = %+v", got)
	}
}

func TestImagesAreOnTheFilesSite(t *testing.T) {
	for _, img := range []Image{Hero, Contact} {
		if !strings.HasPrefix(img.URL, Files+"/") || img.Width == 0 || img.Height == 0 {
			t.Errorf("image %+v: want a sized picture on %s", img, Files)
		}
	}
	if !strings.HasPrefix(Photo, Files+"/") {
		t.Errorf("Photo = %q", Photo)
	}
	// wide enough for a large card (1.91:1 to 2:1, at least 600 px wide)
	for _, img := range []Image{Hero, Contact} {
		r := float64(img.Width) / float64(img.Height)
		if img.Width < 600 || r < 1.85 || r > 2.05 {
			t.Errorf("image %s is %dx%d, not a large card", img.URL, img.Width, img.Height)
		}
	}
}

func TestHomeHead(t *testing.T) {
	r := &models.Resume{
		Basics:  models.ResumeBasics{Name: "Mitchell Edward Etzel", Label: "Engineer", GitHub: "github.com/etzelm", LinkedIn: "https://linkedin.com/in/etzelm", Keywords: []string{"Go", "AWS"}},
		Summary: "Builds things.",
	}
	h := HomeHead(r)
	if h.Canonical != "https://mitchelletzel.com/" || h.Image != Hero {
		t.Errorf("home head = %+v", h)
	}
	n := nodes(t, h)
	p := n["Person"]
	want := map[string]any{
		"@id": "https://mitchelletzel.com/#person", "name": "Mitchell Edward Etzel", "alternateName": "Mitchell Etzel",
		"jobTitle": "Engineer", "url": "https://mitchelletzel.com/", "image": Photo,
		"sameAs":     []any{"https://github.com/etzelm", "https://linkedin.com/in/etzelm"},
		"knowsAbout": []any{"Go", "AWS"},
	}
	for k, v := range want {
		if !reflect.DeepEqual(p[k], v) {
			t.Errorf("Person %s = %v, want %v", k, p[k], v)
		}
	}
	if _, ok := p["description"]; ok {
		t.Error("Person repeats the summary and its pull request count")
	}
	page := n["ProfilePage"]
	if page["url"] != "https://mitchelletzel.com/" || page["mainEntity"].(map[string]any)["@id"] != p["@id"] {
		t.Errorf("ProfilePage = %v", page)
	}
	if n["WebSite"]["name"] != "Mitchell Etzel" || n["WebSite"]["url"] != "https://mitchelletzel.com/" {
		t.Errorf("WebSite = %v", n["WebSite"])
	}
}

func TestHomeHeadWithoutResume(t *testing.T) {
	p := nodes(t, HomeHead(&models.Resume{}))["Person"]
	if p["name"] != "Mitchell Etzel" {
		t.Errorf("name = %v", p["name"])
	}
	for _, k := range []string{"alternateName", "jobTitle", "knowsAbout", "sameAs"} {
		if _, ok := p[k]; ok {
			t.Errorf("empty résumé still gives %s", k)
		}
	}
	// the short name needs no alternate
	if p := nodes(t, HomeHead(&models.Resume{Basics: models.ResumeBasics{Name: "Mitchell Etzel"}}))["Person"]; p["alternateName"] != nil {
		t.Errorf("alternateName = %v", p["alternateName"])
	}
}

func crumbs(t *testing.T, n map[string]any) []string {
	t.Helper()
	var out []string
	for i, it := range n["itemListElement"].([]any) {
		m := it.(map[string]any)
		if m["@type"] != "ListItem" || m["position"] != float64(i+1) {
			t.Errorf("crumb %d = %v", i, m)
		}
		out = append(out, m["name"].(string)+" "+m["item"].(string))
	}
	return out
}

func TestListHeads(t *testing.T) {
	if h := PostsHead(); h.Canonical != "https://mitchelletzel.com/posts" || h.Image != Hero || h.JSONLD != nil {
		t.Errorf("posts head = %+v", h)
	}
	if h := ContactHead(); h.Canonical != "https://mitchelletzel.com/contact" || h.Image != Contact || h.JSONLD != nil {
		t.Errorf("contact head = %+v", h)
	}
	h := CategoryHead("Distributed Systems")
	if h.Canonical != "https://mitchelletzel.com/category/Distributed%20Systems" || h.Image != Hero {
		t.Errorf("category head = %+v", h)
	}
	got := crumbs(t, nodes(t, h)["BreadcrumbList"])
	want := []string{"Home https://mitchelletzel.com/", "Posts https://mitchelletzel.com/posts", "Distributed Systems https://mitchelletzel.com/category/Distributed%20Systems"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("crumbs = %v", got)
	}
}

func TestArticleHead(t *testing.T) {
	a := &models.Article{
		PostID: 2, PostTitle: "Top 5 Lessons", ShortTitle: "SRE", PostType: "post",
		Excerpt:        "If you&#39;ve <i>read</i> it",
		CreatedDate:    "April 11th, 2018",
		ModifiedDate:   "March 18th, 2022",
		Categories:     []models.Category{{Category: "Disciplines"}, {Category: " "}, {Category: "Distributed Systems"}},
		ArticlePicture: `<img src="https://files.mitchelletzel.com/posts/SRE/SRE-article-1000.png">`,
	}
	h := ArticleHead(a)
	if h.Canonical != "https://mitchelletzel.com/article/2" || h.Image.Width != 1000 {
		t.Errorf("article head = %+v", h)
	}
	n := nodes(t, h)
	art := n["Article"]
	want := map[string]any{
		"headline": "Top 5 Lessons", "url": h.Canonical, "mainEntityOfPage": h.Canonical, "image": h.Image.URL,
		"description": "If you've read it", "datePublished": "2018-04-11", "dateModified": "2022-03-18",
		"articleSection": []any{"Disciplines", "Distributed Systems"},
		"author":         map[string]any{"@type": "Person", "@id": "https://mitchelletzel.com/#person", "name": "Mitchell Etzel", "url": "https://mitchelletzel.com/"},
	}
	for k, v := range want {
		if !reflect.DeepEqual(art[k], v) {
			t.Errorf("Article %s = %v, want %v", k, art[k], v)
		}
	}
	if got := crumbs(t, n["BreadcrumbList"]); got[2] != "SRE https://mitchelletzel.com/article/2" || len(got) != 3 {
		t.Errorf("crumbs = %v", got)
	}

	// without dates, excerpt, categories or short title
	bare := nodes(t, ArticleHead(&models.Article{PostID: 7, PostTitle: "Bare", PostType: "post", CreatedDate: "someday"}))
	for _, k := range []string{"description", "datePublished", "dateModified", "articleSection"} {
		if _, ok := bare["Article"][k]; ok {
			t.Errorf("bare article still gives %s", k)
		}
	}
	if got := crumbs(t, bare["BreadcrumbList"]); got[2] != "Bare https://mitchelletzel.com/article/7" {
		t.Errorf("bare crumbs = %v", got)
	}
}

// schemaTerms lists, for each type used, the schema.org properties it may
// carry (its own and those of its parents), from the schema.org vocabulary
// (schemaorg-current-https.jsonld, release 29.x). Every JSON-LD node must use
// only these.
var schemaTerms = map[string][]string{
	"WebSite":        {"@id", "url", "name"},
	"ProfilePage":    {"@id", "url", "name", "mainEntity"},
	"Person":         {"@id", "url", "name", "alternateName", "jobTitle", "image", "sameAs", "knowsAbout"},
	"Article":        {"headline", "url", "mainEntityOfPage", "image", "author", "description", "datePublished", "dateModified", "articleSection"},
	"BreadcrumbList": {"itemListElement"},
	"ListItem":       {"position", "name", "item"},
}

func checkTerms(t *testing.T, where string, v any) {
	t.Helper()
	switch n := v.(type) {
	case []any:
		for _, x := range n {
			checkTerms(t, where, x)
		}
	case map[string]any:
		typ, _ := n["@type"].(string)
		allowed, known := schemaTerms[typ]
		if typ != "" && !known {
			t.Errorf("%s: type %q not checked against schema.org", where, typ)
		}
		for k, x := range n {
			if k == "@type" || k == "@context" || k == "@graph" {
				checkTerms(t, where, x)
				continue
			}
			if typ != "" {
				ok := false
				for _, a := range allowed {
					ok = ok || a == k
				}
				if !ok {
					t.Errorf("%s: %s has no property %q", where, typ, k)
				}
			}
			checkTerms(t, where, x)
		}
	}
}

func TestJSONLDUsesSchemaOrgTerms(t *testing.T) {
	r := &models.Resume{Basics: models.ResumeBasics{Name: "A B", Label: "L", GitHub: "g", LinkedIn: "l", Keywords: []string{"k"}}, Summary: "S"}
	a := &models.Article{PostID: 1, PostTitle: "T", ShortTitle: "t", Excerpt: "e", CreatedDate: "May 1st, 2020", ModifiedDate: "May 2nd, 2020", Categories: []models.Category{{Category: "c"}}}
	for name, h := range map[string]Head{"home": HomeHead(r), "category": CategoryHead("c"), "article": ArticleHead(a)} {
		checkTerms(t, name, jsonOf(t, h.JSONLD))
	}
}

func TestIndexable(t *testing.T) {
	for typ, want := range map[string]bool{"post": true, "quote": false, "": false} {
		if got := Indexable(models.Article{PostType: typ}); got != want {
			t.Errorf("Indexable(%q) = %v", typ, got)
		}
	}
}

type parsedSitemap struct {
	XMLName xml.Name `xml:"http://www.sitemaps.org/schemas/sitemap/0.9 urlset"`
	URLs    []struct {
		Loc     string `xml:"loc"`
		LastMod string `xml:"lastmod"`
	} `xml:"url"`
}

func TestSitemap(t *testing.T) {
	panels := []models.Article{
		{PostID: 5, PostType: "post", ModifiedDate: "March 20th, 2022", Categories: []models.Category{{Category: "Cloud Services"}, {Category: ""}}},
		{PostID: 2, PostType: "post", ModifiedDate: "March 18th, 2022", Categories: []models.Category{{Category: "Disciplines"}, {Category: "Cloud Services"}}},
		{PostID: 1, PostType: "quote", ModifiedDate: "December 1st, 2030", Categories: []models.Category{{Category: "Quotes"}}},
		{PostID: 0, PostType: "post", ModifiedDate: "undated", Categories: []models.Category{{Category: "Disciplines"}}},
	}
	raw := Sitemap(panels)
	if !strings.HasPrefix(string(raw), xml.Header) {
		t.Error("sitemap: no XML declaration")
	}
	var got parsedSitemap
	if err := xml.Unmarshal(raw, &got); err != nil {
		t.Fatalf("sitemap does not parse: %v\n%s", err, raw)
	}
	var lines []string
	for _, u := range got.URLs {
		lines = append(lines, strings.TrimPrefix(u.Loc, Origin)+" "+u.LastMod)
	}
	want := []string{
		"/ ", "/posts 2022-03-20",
		"/category/Cloud%20Services 2022-03-20", "/category/Disciplines 2022-03-18",
		"/article/5 2022-03-20", "/article/2 2022-03-18", "/article/0 ",
		"/contact ",
	}
	if !reflect.DeepEqual(lines, want) {
		t.Errorf("sitemap =\n%s\nwant\n%s", strings.Join(lines, "\n"), strings.Join(want, "\n"))
	}
	for _, banned := range []string{"/realtor", "/auth", "/secure", "/api/", "/article/1", "Quotes"} {
		if strings.Contains(string(raw), banned) {
			t.Errorf("sitemap lists %s", banned)
		}
	}
	// nothing to list: still the fixed pages
	var empty parsedSitemap
	if err := xml.Unmarshal(Sitemap(nil), &empty); err != nil || len(empty.URLs) != 3 {
		t.Errorf("empty sitemap = %v, %d URLs", err, len(empty.URLs))
	}
}
