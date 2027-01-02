// Package view holds the html/template helpers the blog templates use.
package view

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html/template"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// Funcs returns the template FuncMap. Register it before LoadHTMLGlob.
func Funcs() template.FuncMap {
	return template.FuncMap{
		"asset":     AssetURL,
		"importMap": TerrainImportMap,
		"lazy":      LazyImages,
		"cover":     CoverImage,
		"hero":      HeroImage,
		"body":      BodyImages,
		"trimColon": TrimColon,
		"splitStat": SplitStat,
		"sliders":   FocusableSliders,
		"tables":    FocusableTables,
		"commas":    Commas,
		"coord":     Coord,
		"dict":      Dict,
	}
}

// PublicRoot is the directory that backs the /public URL prefix.
var PublicRoot = "./public"

var assetCache sync.Map

// AssetURL appends a content hash to a /public URL ("?v=1a2b3c4d") so the
// one-year immutable Cache-Control from staticCacheMiddleware never serves a
// stale file after a deploy. Missing files are returned unchanged.
func AssetURL(url string) string {
	if v, ok := assetCache.Load(url); ok {
		return v.(string)
	}
	rel, ok := strings.CutPrefix(url, "/public/")
	if !ok {
		return url
	}
	raw, err := os.ReadFile(filepath.Join(PublicRoot, filepath.FromSlash(rel)))
	if err != nil {
		return url
	}
	sum := sha256.Sum256(raw)
	out := url + "?v=" + hex.EncodeToString(sum[:])[:10]
	assetCache.Store(url, out)
	return out
}

const terrainDir = "/public/js/terrain/"

var (
	importMapOnce sync.Once
	importMapHTML template.HTML
	terrainGraph  string
)

// TerrainImportMap returns an import map script that sends every scene module
// to "/public/v/<graph>/js/terrain/<name>.js", where graph is one hash over all
// of them (TerrainGraph). The modules import each other by relative path
// ("./trees.js"); from there those stay under the same prefix, so the whole
// graph is cached for good and a new build, with any module changed, moves it
// all to a new prefix. The hash is in the path, not in ?v=, because the CDN in
// front of the site does not pass query strings on. Built on first use and
// kept: like AssetURL it is fixed for the life of the process.
func TerrainImportMap() template.HTML {
	importMapOnce.Do(buildImportMap)
	return importMapHTML
}

// TerrainGraph is the hash over every scene module ("" without any).
func TerrainGraph() string {
	importMapOnce.Do(buildImportMap)
	return terrainGraph
}

func buildImportMap() {
	importMapHTML, terrainGraph = "", ""
	files, _ := filepath.Glob(filepath.Join(PublicRoot, "js", "terrain", "*.js"))
	urls := make([]string, 0, len(files))
	sum := sha256.New()
	for _, f := range files {
		url := terrainDir + filepath.Base(f)
		if hashed := AssetURL(url); hashed != url {
			urls = append(urls, url)
			sum.Write([]byte(hashed + "\n"))
		}
	}
	if len(urls) == 0 {
		return
	}
	terrainGraph = hex.EncodeToString(sum.Sum(nil))[:10]
	imports := make(map[string]string, len(urls))
	for _, url := range urls {
		imports[url] = "/public/v/" + terrainGraph + "/" + strings.TrimPrefix(url, "/public/")
	}
	b, _ := json.Marshal(map[string]map[string]string{"imports": imports})
	importMapHTML = template.HTML(`<script type="importmap">` + string(b) + `</script>`)
}

var hashedModule = regexp.MustCompile(`^/public/v/([0-9a-f]{10})/(js/terrain/[A-Za-z0-9_-]+\.js)$`)

// HashedModule reads a request path from TerrainImportMap
// ("/public/v/1a2b3c4d5e/js/terrain/trees.js"). ok: it is one; file: the path
// of the module itself; current: its graph hash is the one served now (an old
// one gets the file too, but must not be kept).
func HashedModule(path string) (file string, current, ok bool) {
	m := hashedModule.FindStringSubmatch(path)
	if m == nil {
		return path, false, false
	}
	return "/public/" + m[2], m[1] == TerrainGraph(), true
}

var imgTag = regexp.MustCompile(`<img\s`)

// LazyImages adds loading="lazy" and decoding="async" to every <img> in
// stored article HTML that does not set loading itself.
func LazyImages(h template.HTML) template.HTML {
	s := string(h)
	if !strings.Contains(s, "<img") {
		return h
	}
	return template.HTML(imgTag.ReplaceAllStringFunc(s, func(m string) string {
		return `<img loading="lazy" decoding="async" `
	}))
}

// leadImage marks the first <img> as the one to download first: the picture at
// the top of a page is its largest paint.
func leadImage(s string) template.HTML {
	at := imgTag.FindStringIndex(s)
	if at == nil {
		return template.HTML(s)
	}
	return template.HTML(s[:at[0]] + `<img fetchpriority="high" ` + s[at[1]:])
}

// The covers and article heroes on files.mitchelletzel.com are PNGs of up to
// 3.6 MiB. The ones that also have WebP copies in public/images/posts are
// served from there, at the width the page needs (see the README there).
var (
	storedSrc    = regexp.MustCompile(`src="https://files\.mitchelletzel\.com/posts/\w+/(\w+-(?:cover|article))-\d+\.png"`)
	storedSrcset = regexp.MustCompile(`srcset="[^"]*"`)
	storedSizes  = regexp.MustCompile(`\s+sizes="[^"]*"`)
)

// The widths come from site.css. A card in .post-grid: one column up to 767 px,
// two up to 1103 px, then three of at most 22rem; both steps come 15 px later
// where a scrollbar takes its space. A hero: the width of .container.
const (
	coverSizes = "(max-width: 640px) calc(100vw - 3.5rem), (max-width: 782px) calc(100vw - 7rem), (max-width: 1118px) calc(50vw - 4rem), 22rem"
	heroSizes  = "(max-width: 640px) calc(100vw - 3.5rem), (max-width: 1199px) calc(100vw - 7rem), 68rem"
)

var (
	coverWidths = []int{800, 1000, 1200}
	heroWidths  = []int{750, 960, 1200, 1400, 1600, 2000}
)

// localCopies points the stored picture in s at its copies in
// public/images/posts. Without a copy at every width, s is returned unchanged.
func localCopies(s, sizes string, widths []int) string {
	m := storedSrc.FindStringSubmatch(s)
	if m == nil {
		return s
	}
	src := ""
	set := make([]string, 0, len(widths))
	for _, w := range widths {
		file := fmt.Sprintf("/public/images/posts/%s-%d.webp", m[1], w)
		url := AssetURL(file)
		if url == file { // no such file: AssetURL adds a hash to those that exist
			return s
		}
		if src == "" {
			src = url
		}
		set = append(set, fmt.Sprintf("%s %dw", url, w))
	}
	s = storedSizes.ReplaceAllLiteralString(s, "")
	s = storedSrcset.ReplaceAllLiteralString(s, `srcset="`+strings.Join(set, ", ")+`" sizes="`+sizes+`"`)
	return storedSrc.ReplaceAllLiteralString(s, `src="`+src+`"`)
}

// CoverImage prepares the stored cover of a post in a list. The first one is on
// screen when the page opens, so it loads at once and ahead of the rest; the
// others wait until they are scrolled near.
func CoverImage(first bool, h template.HTML) template.HTML {
	s := localCopies(string(h), coverSizes, coverWidths)
	if s != string(h) {
		// The copies are square. site.css sets the size; the attributes keep
		// the box known before the file arrives.
		s = strings.Replace(s, ` srcset="`, ` width="800" height="800" srcset="`, 1)
	}
	if first {
		return leadImage(s)
	}
	return LazyImages(template.HTML(s))
}

// HeroImage prepares the stored picture at the top of an article.
func HeroImage(h template.HTML) template.HTML {
	return leadImage(localCopies(string(h), heroSizes, heroWidths))
}

// bodySizes is for pictures in the text of an article. Above 1100 px the text
// is a column of 68ch, about 720 px (site.css). 60rem makes screens up to 1.25x
// take the 1000 px file and sharper ones the 2000 px file.
const bodySizes = "(max-width: 1100px) 100vw, 60rem"

var windowSizes = regexp.MustCompile(`sizes="\(max-width: \d+px\) 100vw, \d+px"`)

// BodyImages prepares the pictures in stored article text: they load when they
// are scrolled near. Their stored sizes claim the width of the window, which
// made a desktop fetch 2000 px files for the column. Listed pictures get their
// size and AVIF and WebP sources (pictures.go).
func BodyImages(h template.HTML) template.HTML {
	return LazyImages(template.HTML(modernPictures(windowSizes.ReplaceAllLiteralString(string(h), `sizes="`+bodySizes+`"`))))
}

// TrimColon drops a trailing colon from résumé labels such as
// "Main Solo Projects:" so they read as headings.
func TrimColon(s string) string {
	return strings.TrimSuffix(strings.TrimSpace(s), ":")
}

// Stat is a highlight value split for display: the figure is shown large and
// the rest as a small label. Figure + " " + Rest is the original text.
type Stat struct {
	Figure string
	Rest   string
}

// SplitStat splits a highlight value at its first space, so
// "~40-50% a month in cloud spend" becomes "~40-50%" and "a month in cloud
// spend". A value without a space is all figure.
func SplitStat(s string) Stat {
	figure, rest, _ := strings.Cut(s, " ")
	return Stat{Figure: figure, Rest: rest}
}

// FocusableSliders makes the scroll-snap slide tracks in stored article HTML
// reachable by keyboard before (and without) site.js: each
// <div class="slider__slides"> gets tabindex="0", role="region" and a label,
// the same attributes site.js sets when it adds the slide buttons.
func FocusableSliders(h template.HTML) template.HTML {
	return focusable(h, `<div class="slider__slides">`, `<div class="slider__slides" tabindex="0" role="region" aria-label="Slides %d">`)
}

// FocusableTables does the same for the sideways-scrolling table wrappers
// (<div class="table-responsive">): on a phone a wide table scrolls inside
// its box, and the keyboard has to reach the box to scroll it.
func FocusableTables(h template.HTML) template.HTML {
	return focusable(h, `<div class="table-responsive">`, `<div class="table-responsive" tabindex="0" role="region" aria-label="Table %d">`)
}

// focusable replaces each tag in h with the numbered (%d) replacement
func focusable(h template.HTML, tag, with string) template.HTML {
	s := string(h)
	if !strings.Contains(s, tag) {
		return h
	}
	var b strings.Builder
	n := 0
	for {
		i := strings.Index(s, tag)
		if i < 0 {
			b.WriteString(s)
			break
		}
		n++
		b.WriteString(s[:i])
		fmt.Fprintf(&b, with, n)
		s = s[i+len(tag):]
	}
	return template.HTML(b.String())
}

// Commas formats an integer with thousands separators: 10351 -> "10,351".
func Commas(n int) string {
	s := strconv.Itoa(n)
	neg := strings.HasPrefix(s, "-")
	s = strings.TrimPrefix(s, "-")
	var b strings.Builder
	for i, r := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(r)
	}
	if neg {
		return "-" + b.String()
	}
	return b.String()
}

// Coord formats a latitude/longitude pair as "44.0582° N 121.3153° W".
func Coord(lat, lon float64) string {
	ns, ew := "N", "E"
	if lat < 0 {
		ns = "S"
	}
	if lon < 0 {
		ew = "W"
	}
	return fmt.Sprintf("%.4f° %s %.4f° %s", math.Abs(lat), ns, math.Abs(lon), ew)
}

// Dict builds a map from key/value pairs so a template can pass several
// values to a sub-template: {{ template "x" (dict "S" "hero" "Eager" true) }}.
func Dict(kv ...any) (map[string]any, error) {
	if len(kv)%2 != 0 {
		return nil, fmt.Errorf("dict: odd number of arguments")
	}
	m := make(map[string]any, len(kv)/2)
	for i := 0; i < len(kv); i += 2 {
		k, ok := kv[i].(string)
		if !ok {
			return nil, fmt.Errorf("dict: key %v is not a string", kv[i])
		}
		m[k] = kv[i+1]
	}
	return m, nil
}
