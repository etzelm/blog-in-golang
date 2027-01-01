// Package seo builds what search engines and link previews read from a page:
// its canonical address, the picture a shared link shows, the JSON-LD that
// describes it (schema.org) and the sitemap. The header template renders a
// Head; a page without one is marked noindex.
package seo

import (
	"encoding/xml"
	"html"
	"html/template"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/models"
)

// Origin is the public address of the site. The test site answers with the
// same pages, so it names the public ones as canonical too.
const Origin = "https://mitchelletzel.com"

// Files is where the pictures live.
const Files = "https://files.mitchelletzel.com"

// Name is how the site names its author.
const Name = "Mitchell Etzel"

// Image is the picture a shared link shows. Width and Height are 0 when
// unknown.
type Image struct {
	URL    string
	Width  int
	Height int
	Alt    string
}

// Head is what a page gives the header template for search engines and link
// previews.
type Head struct {
	Canonical string
	Image     Image
	// JSONLD is marshalled by html/template inside the
	// <script type="application/ld+json"> block, so it cannot break out of it.
	JSONLD any
}

// Hero is the day still of the home page's hero (data/og/hero.jpg, published
// to the files site with the résumé PDF).
var Hero = Image{
	URL:    Files + "/og/hero.jpg",
	Width:  1200,
	Height: 630,
	Alt:    "The Cascade peaks above Bend, Oregon, on a clear day",
}

// Contact is the picture at the top of the contact page.
var Contact = Image{
	URL:    Files + "/contact/contact-1000.jpg",
	Width:  1000,
	Height: 500,
	Alt:    "",
}

// Photo is Mitchell's profile photo on the files site.
const Photo = Files + "/about/about-1000.png"

// Canonical is the public address of a path on the site.
func Canonical(path string) string { return Origin + path }

// CategoryPath is the path of a category page.
func CategoryPath(category string) string { return "/category/" + url.PathEscape(category) }

// ArticlePath is the path of an article.
func ArticlePath(id int) string { return "/article/" + strconv.Itoa(id) }

var (
	firstSrc   = regexp.MustCompile(`src="(https://[^"]+)"`)
	articleImg = regexp.MustCompile(`-article-(\d+)\.png$`)
	anyTag     = regexp.MustCompile(`<[^>]*>`)
	ordinal    = regexp.MustCompile(`(\d)(st|nd|rd|th)\b`)
)

// ArticleImage is the picture at the top of an article. The article heroes
// on the files site are twice as wide as they are tall, so their size is
// known from the width in their name. Without a picture it is the hero still.
func ArticleImage(a *models.Article) Image {
	m := firstSrc.FindStringSubmatch(string(a.ArticlePicture))
	if m == nil {
		return Hero
	}
	img := Image{URL: m[1], Alt: Text(template.HTML(a.PostTitle))}
	if w := articleImg.FindStringSubmatch(m[1]); w != nil {
		img.Width, _ = strconv.Atoi(w[1])
		img.Height = img.Width / 2
	}
	return img
}

// Text is stored HTML as plain text.
func Text(h template.HTML) string {
	return strings.Join(strings.Fields(html.UnescapeString(anyTag.ReplaceAllString(string(h), ""))), " ")
}

// Date reads a date as the articles write it ("March 20th, 2022") and gives it
// as schema.org and sitemaps want it (2022-03-20), "" when it reads otherwise.
func Date(s string) string {
	d, err := time.Parse("January 2, 2006", ordinal.ReplaceAllString(strings.TrimSpace(s), "$1"))
	if err != nil {
		return ""
	}
	return d.Format("2006-01-02")
}

// Crumb is one step of a breadcrumb trail.
type Crumb struct {
	Name string
	Path string
}

// Breadcrumbs is a schema.org BreadcrumbList.
func Breadcrumbs(crumbs ...Crumb) map[string]any {
	items := make([]map[string]any, len(crumbs))
	for i, c := range crumbs {
		items[i] = map[string]any{"@type": "ListItem", "position": i + 1, "name": c.Name, "item": Canonical(c.Path)}
	}
	return map[string]any{"@type": "BreadcrumbList", "itemListElement": items}
}

func graph(nodes ...any) map[string]any {
	return map[string]any{"@context": "https://schema.org", "@graph": nodes}
}

// author is the Person every post is by.
func author() map[string]any {
	return map[string]any{"@type": "Person", "@id": Canonical("/#person"), "name": Name, "url": Canonical("/")}
}

// HomeHead is the home page: the résumé, as a ProfilePage about a Person.
// The summary stays in the page's description only: it carries the live pull
// request count, which the page shows a fixed number of times.
func HomeHead(r *models.Resume) Head {
	person := author()
	if r.Basics.Name != "" {
		person["name"] = r.Basics.Name
		if r.Basics.Name != Name {
			person["alternateName"] = Name
		}
	}
	if r.Basics.Label != "" {
		person["jobTitle"] = r.Basics.Label
	}
	if len(r.Basics.Keywords) > 0 {
		person["knowsAbout"] = r.Basics.Keywords
	}
	person["image"] = Photo
	var profiles []string
	for _, p := range []string{r.Basics.GitHub, r.Basics.LinkedIn} {
		if p != "" {
			profiles = append(profiles, "https://"+strings.TrimPrefix(p, "https://"))
		}
	}
	if len(profiles) > 0 {
		person["sameAs"] = profiles
	}
	page := map[string]any{
		"@type":      "ProfilePage",
		"@id":        Canonical("/"),
		"url":        Canonical("/"),
		"name":       Name,
		"mainEntity": map[string]any{"@id": Canonical("/#person")},
	}
	site := map[string]any{"@type": "WebSite", "@id": Canonical("/#website"), "url": Canonical("/"), "name": Name}
	return Head{Canonical: Canonical("/"), Image: Hero, JSONLD: graph(site, page, person)}
}

// PostsHead is the list of every post.
func PostsHead() Head { return Head{Canonical: Canonical("/posts"), Image: Hero} }

// ContactHead is the contact page.
func ContactHead() Head { return Head{Canonical: Canonical("/contact"), Image: Contact} }

// CategoryHead is the list of posts in one category.
func CategoryHead(category string) Head {
	return Head{
		Canonical: Canonical(CategoryPath(category)),
		Image:     Hero,
		JSONLD:    graph(Breadcrumbs(Crumb{"Home", "/"}, Crumb{"Posts", "/posts"}, Crumb{category, CategoryPath(category)})),
	}
}

// ArticleHead is one post, as an Article with its place among the posts.
func ArticleHead(a *models.Article) Head {
	path := ArticlePath(a.PostID)
	img := ArticleImage(a)
	art := map[string]any{
		"@type":            "Article",
		"headline":         a.PostTitle,
		"url":              Canonical(path),
		"mainEntityOfPage": Canonical(path),
		"image":            img.URL,
		"author":           author(),
	}
	if d := Text(a.Excerpt); d != "" {
		art["description"] = d
	}
	if d := Date(a.CreatedDate); d != "" {
		art["datePublished"] = d
	}
	if d := Date(a.ModifiedDate); d != "" {
		art["dateModified"] = d
	}
	var sections []string
	for _, c := range a.Categories {
		if s := strings.TrimSpace(c.Category); s != "" {
			sections = append(sections, s)
		}
	}
	if len(sections) > 0 {
		art["articleSection"] = sections
	}
	name := a.ShortTitle
	if name == "" {
		name = a.PostTitle
	}
	return Head{
		Canonical: Canonical(path),
		Image:     img,
		JSONLD:    graph(art, Breadcrumbs(Crumb{"Home", "/"}, Crumb{"Posts", "/posts"}, Crumb{name, path})),
	}
}

// Indexable tells whether a post has a page of its own: quotes and untyped
// items are not shown as articles (see handlers.ArticlePage).
func Indexable(a models.Article) bool { return a.PostType != "quote" && a.PostType != "" }

type sitemapURL struct {
	Loc     string `xml:"loc"`
	LastMod string `xml:"lastmod,omitempty"`
}

type urlset struct {
	XMLName xml.Name     `xml:"urlset"`
	NS      string       `xml:"xmlns,attr"`
	URLs    []sitemapURL `xml:"url"`
}

// Sitemap lists the public pages: home, the posts, each category with a post,
// each post and the contact page. The demo app and the signed-in and write
// routes are left out. A list's date is that of its newest post.
func Sitemap(panels []models.Article) []byte {
	var newest string
	byCategory := map[string]string{}
	var categories []string
	var posts []sitemapURL
	for _, p := range panels {
		if !Indexable(p) {
			continue
		}
		d := Date(p.ModifiedDate)
		if d > newest {
			newest = d
		}
		for _, c := range p.Categories {
			name := strings.TrimSpace(c.Category)
			if name == "" {
				continue
			}
			if _, seen := byCategory[name]; !seen {
				categories = append(categories, name)
			}
			if d > byCategory[name] {
				byCategory[name] = d
			}
		}
		posts = append(posts, sitemapURL{Loc: Canonical(ArticlePath(p.PostID)), LastMod: d})
	}
	set := urlset{NS: "http://www.sitemaps.org/schemas/sitemap/0.9"}
	set.URLs = append(set.URLs, sitemapURL{Loc: Canonical("/")}, sitemapURL{Loc: Canonical("/posts"), LastMod: newest})
	for _, c := range categories {
		set.URLs = append(set.URLs, sitemapURL{Loc: Canonical(CategoryPath(c)), LastMod: byCategory[c]})
	}
	set.URLs = append(set.URLs, posts...)
	set.URLs = append(set.URLs, sitemapURL{Loc: Canonical("/contact")})
	out, _ := xml.MarshalIndent(set, "", "  ") // cannot fail: strings only
	return append([]byte(xml.Header), append(out, '\n')...)
}
