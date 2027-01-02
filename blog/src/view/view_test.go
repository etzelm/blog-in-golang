package view

import (
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"sync"

	"html/template"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAssetURLHashesContent(t *testing.T) {
	dir := t.TempDir()
	PublicRoot = dir
	t.Cleanup(func() { PublicRoot = "./public" })
	if err := os.MkdirAll(filepath.Join(dir, "css"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "css", "a.css"), []byte("body{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := AssetURL("/public/css/a.css")
	if !strings.HasPrefix(got, "/public/css/a.css?v=") || len(got) != len("/public/css/a.css?v=")+10 {
		t.Fatalf("unexpected asset url %q", got)
	}
	if again := AssetURL("/public/css/a.css"); again != got {
		t.Errorf("not stable: %q vs %q", again, got)
	}
	if miss := AssetURL("/public/css/missing.css"); miss != "/public/css/missing.css" {
		t.Errorf("missing file should be unchanged, got %q", miss)
	}
	if other := AssetURL("https://example.com/x.css"); other != "https://example.com/x.css" {
		t.Errorf("non-public url changed: %q", other)
	}
}

func TestLazyImages(t *testing.T) {
	in := template.HTML(`<p>x</p><img src="a.png" alt=""><img
 src="b.png">`)
	out := string(LazyImages(in))
	if strings.Count(out, `loading="lazy"`) != 2 || strings.Count(out, `decoding="async"`) != 2 {
		t.Fatalf("lazy attrs missing: %s", out)
	}
	if !strings.Contains(out, `src="a.png"`) || !strings.Contains(out, `<p>x</p>`) {
		t.Errorf("content changed: %s", out)
	}
	if LazyImages("<p>none</p>") != "<p>none</p>" {
		t.Error("html without images must be unchanged")
	}
}

const storedCover = `<div class="entry__thumb"><img src="https://files.mitchelletzel.com/posts/AB/AB-cover-600.png"
 srcset="https://files.mitchelletzel.com/posts/AB/AB-cover-600.png 1x, https://files.mitchelletzel.com/posts/AB/AB-cover-1200.png 2x" alt=""></div>`

const storedHero = `<div class="media-wrap"><img src="https://files.mitchelletzel.com/posts/AB/AB-article-1000.png"
 srcset="https://files.mitchelletzel.com/posts/AB/AB-article-2000.png 2000w" sizes="(max-width: 2000px) 100vw, 2000px" alt="A b"></div>`

// postPictures makes empty copies of the named pictures and returns the
// address each one is served at.
func postPictures(t *testing.T, names ...string) map[string]string {
	t.Helper()
	old := PublicRoot
	PublicRoot = t.TempDir()
	assetCache.Clear()
	t.Cleanup(func() { PublicRoot = old; assetCache.Clear() })
	dir := filepath.Join(PublicRoot, "images", "posts")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	urls := map[string]string{}
	for _, n := range names {
		if err := os.WriteFile(filepath.Join(dir, n), []byte(n), 0o644); err != nil {
			t.Fatal(err)
		}
		urls[n] = AssetURL("/public/images/posts/" + n)
	}
	return urls
}

func TestCoverImageUsesLocalCopies(t *testing.T) {
	u := postPictures(t, "AB-cover-800.webp", "AB-cover-1000.webp", "AB-cover-1200.webp")
	want := `src="` + u["AB-cover-800.webp"] + `"
 width="800" height="800" srcset="` + u["AB-cover-800.webp"] + ` 800w, ` + u["AB-cover-1000.webp"] + ` 1000w, ` + u["AB-cover-1200.webp"] + ` 1200w" sizes="` + coverSizes + `" alt=""></div>`
	if got, w := string(CoverImage(true, storedCover)), `<div class="entry__thumb"><img fetchpriority="high" `+want; got != w {
		t.Errorf("first cover:\n got %s\nwant %s", got, w)
	}
	if got, w := string(CoverImage(false, storedCover)), `<div class="entry__thumb"><img loading="lazy" decoding="async" `+want; got != w {
		t.Errorf("second cover:\n got %s\nwant %s", got, w)
	}
}

func TestCoverImageKeepsThePictureWithoutEveryCopy(t *testing.T) {
	postPictures(t, "AB-cover-800.webp")
	want := strings.Replace(storedCover, "<img ", `<img fetchpriority="high" `, 1)
	if got := string(CoverImage(true, storedCover)); got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
	if got := CoverImage(true, "<p>quote</p>"); got != "<p>quote</p>" {
		t.Errorf("html without a picture changed: %s", got)
	}
}

func TestHeroImageUsesLocalCopies(t *testing.T) {
	u := postPictures(t, "AB-article-750.webp", "AB-article-960.webp", "AB-article-1200.webp", "AB-article-1400.webp", "AB-article-1600.webp", "AB-article-2000.webp")
	set := []string{}
	for _, w := range []string{"750", "960", "1200", "1400", "1600", "2000"} {
		set = append(set, u["AB-article-"+w+".webp"]+" "+w+"w")
	}
	want := `<div class="media-wrap"><img fetchpriority="high" src="` + u["AB-article-750.webp"] + `"
 srcset="` + strings.Join(set, ", ") + `" sizes="` + heroSizes + `" alt="A b"></div>`
	if got := string(HeroImage(storedHero)); got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
}

func TestBodyImagesAskForTheColumn(t *testing.T) {
	in := `<img src="a-1000.png" srcset="a-2000.png 2000w" sizes="(max-width: 2000px) 100vw, 2000px" alt=""/><img src="b.png">`
	want := `<img loading="lazy" decoding="async" src="a-1000.png" srcset="a-2000.png 2000w" sizes="` + bodySizes + `" alt=""/><img loading="lazy" decoding="async" src="b.png">`
	if got := string(BodyImages(template.HTML(in))); got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
	raw, err := os.ReadFile("../../public/css/site.css")
	if err != nil {
		t.Fatal(err)
	}
	for _, rule := range []string{"--measure: 68ch;", "@media (max-width: 1100px) { .article-layout { grid-template-columns: minmax(0, 1fr); }"} {
		if !strings.Contains(string(raw), rule) {
			t.Errorf("bodySizes was worked out for %q in site.css: work it out again", rule)
		}
	}
	stored := []int{500, 1000, 2000}
	for _, c := range []struct{ vw, dpr, file float64 }{
		{1350, 1, 1000}, {1920, 1, 1000}, {1536, 1.25, 1000}, {1280, 1.5, 2000}, {1440, 1.75, 2000}, {1440, 2, 2000}, {834, 2, 2000}, {393, 3, 1000}, {375, 2, 1000},
	} {
		if got := picked(stored, sizesPx(t, bodySizes, c.vw), c.dpr); got != c.file {
			t.Errorf("%v px at %vx takes the %v px file, want %v", c.vw, c.dpr, got, c.file)
		}
	}
}

// remPx reads a length such as "1.5rem" from the first match of re in css.
func remPx(t *testing.T, css, re string) float64 {
	t.Helper()
	m := regexp.MustCompile(re).FindStringSubmatch(css)
	if m == nil {
		t.Fatalf("site.css has no %s", re)
	}
	n, err := strconv.ParseFloat(m[1], 64)
	if err != nil {
		t.Fatal(err)
	}
	return n * 16
}

// sizesPx is the width in px that a sizes attribute gives at a viewport width.
func sizesPx(t *testing.T, sizes string, vw float64) float64 {
	t.Helper()
	part := regexp.MustCompile(`^(?:\(max-width: (\d+)px\) )?(?:(?:calc\()?(\d+)vw(?: - ([\d.]+)rem\))?|([\d.]+)rem)$`)
	num := func(s string) float64 { n, _ := strconv.ParseFloat(s, 64); return n }
	for _, p := range strings.Split(sizes, ", ") {
		m := part.FindStringSubmatch(p)
		if m == nil {
			t.Fatalf("sizes: cannot read %q", p)
		}
		if m[1] != "" && vw > num(m[1]) {
			continue
		}
		if m[4] != "" {
			return num(m[4]) * 16
		}
		return vw*num(m[2])/100 - num(m[3])*16
	}
	t.Fatalf("sizes: no width for %v px", vw)
	return 0
}

// picked is the file Chrome takes: between two neighbours it changes over at
// the geometric mean of their densities.
func picked(widths []int, slot, dpr float64) float64 {
	for i := 0; i < len(widths)-1; i++ {
		lo, hi := float64(widths[i])/slot, float64(widths[i+1])/slot
		if hi < dpr {
			continue
		}
		if dpr >= math.Sqrt(lo*hi) || (dpr <= 1 && dpr > lo) {
			return float64(widths[i+1])
		}
		return float64(widths[i])
	}
	return float64(widths[len(widths)-1])
}

// Post pictures must stay sharp without being larger than the page needs, so
// the sizes attributes have to follow the layout in site.css.
func TestPictureSizesFollowTheLayout(t *testing.T) {
	raw, err := os.ReadFile("../../public/css/site.css")
	if err != nil {
		t.Fatal(err)
	}
	css := string(raw)
	edge, gutter := remPx(t, css, `--edge: ([\d.]+)rem`), remPx(t, css, `--gutter: ([\d.]+)rem`)
	edgeS, gutterS := remPx(t, css, `max-width: 640px\) \{\s*:root \{ --edge: ([\d.]+)rem`), remPx(t, css, `:root \{ --edge: [\d.]+rem; --gutter: ([\d.]+)rem`)
	container, gap := remPx(t, css, `--container: ([\d.]+)rem`), remPx(t, css, `--space-4: ([\d.]+)rem`)
	column := remPx(t, css, `\.post-grid \{[^}]*minmax\(min\(100%, ([\d.]+)rem\), 1fr\)\); gap: var\(--space-4\)`)

	for _, bar := range []float64{0, 15} { // without and with a scrollbar beside the page
		for vw := 320.0; vw <= 1920; vw++ {
			e, g := edge, gutter
			if vw <= 640 {
				e, g = edgeS, gutterS
			}
			hero := math.Min(vw-bar-2*e, container) - 2*g
			cols := math.Max(1, math.Floor((hero+gap)/(column+gap)))
			card := (hero - (cols-1)*gap) / cols
			for _, c := range []struct {
				name, sizes string
				real        float64
				widths      []int
			}{{"cover", coverSizes, card, coverWidths}, {"hero", heroSizes, hero, heroWidths}} {
				said := sizesPx(t, c.sizes, vw)
				// it may ask for more in the 15 px where the scrollbar decides
				near := c.name == "cover" && ((vw > 767 && vw <= 782) || (vw > 1103 && vw <= 1118))
				if said < c.real-1 || (said > c.real+32 && !near) {
					t.Fatalf("%s at %v px (scrollbar %v): sizes says %.0f px, site.css gives %.0f", c.name, vw, bar, said, c.real)
				}
				for _, dpr := range []float64{1, 1.25, 1.5, 1.75, 2, 2.625, 3} {
					need, largest := c.real*dpr, float64(c.widths[len(c.widths)-1])
					if got := picked(c.widths, said, dpr); got < 0.86*math.Min(need, largest) {
						t.Fatalf("%s at %v px, %vx: a %v px file for %.0f px", c.name, vw, dpr, got, need)
					}
				}
			}
		}
	}
}

func TestTrimColon(t *testing.T) {
	cases := map[string]string{"Main Solo Projects:": "Main Solo Projects", "Software Engineer: ": "Software Engineer", "Team": "Team"}
	for in, want := range cases {
		if got := TrimColon(in); got != want {
			t.Errorf("TrimColon(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestFuncsRegistersAll(t *testing.T) {
	f := Funcs()
	for _, name := range []string{"asset", "lazy", "trimColon"} {
		if f[name] == nil {
			t.Errorf("missing func %q", name)
		}
	}
}

func TestSplitStat(t *testing.T) {
	cases := []struct{ in, figure, rest string }{
		{"~40-50% a month in cloud spend", "~40-50%", "a month in cloud spend"},
		{">$300,000 a month saved", ">$300,000", "a month saved"},
		{"42", "42", ""},
		{"", "", ""},
	}
	for _, c := range cases {
		got := SplitStat(c.in)
		if got.Figure != c.figure || got.Rest != c.rest {
			t.Errorf("SplitStat(%q) = %+v, want %q / %q", c.in, got, c.figure, c.rest)
		}
		joined := got.Figure
		if got.Rest != "" {
			joined += " " + got.Rest
		}
		if joined != c.in {
			t.Errorf("SplitStat(%q) does not join back: %q", c.in, joined)
		}
	}
	if _, ok := Funcs()["splitStat"]; !ok {
		t.Error("splitStat is not registered in Funcs")
	}
}

func TestFocusableSliders(t *testing.T) {
	in := template.HTML(`<p>x</p><div class="slider__slides"><img src="a"></div><div class="slider__slides"></div>`)
	got := string(FocusableSliders(in))
	want := `<p>x</p><div class="slider__slides" tabindex="0" role="region" aria-label="Slides 1"><img src="a"></div>` +
		`<div class="slider__slides" tabindex="0" role="region" aria-label="Slides 2"></div>`
	if got != want {
		t.Errorf("FocusableSliders = %q, want %q", got, want)
	}
	plain := template.HTML(`<p>no slider</p>`)
	if FocusableSliders(plain) != plain {
		t.Error("HTML without sliders must be returned unchanged")
	}
	if _, ok := Funcs()["sliders"]; !ok {
		t.Error("sliders is not registered in Funcs")
	}
}

func TestFocusableTables(t *testing.T) {
	in := template.HTML(`<div class="table-responsive"><table></table></div><p>x</p><div class="table-responsive"></div>`)
	got := string(FocusableTables(in))
	want := `<div class="table-responsive" tabindex="0" role="region" aria-label="Table 1"><table></table></div><p>x</p>` +
		`<div class="table-responsive" tabindex="0" role="region" aria-label="Table 2"></div>`
	if got != want {
		t.Errorf("FocusableTables = %q, want %q", got, want)
	}
	plain := template.HTML(`<p>no table</p>`)
	if FocusableTables(plain) != plain {
		t.Error("HTML without tables must be returned unchanged")
	}
	if _, ok := Funcs()["tables"]; !ok {
		t.Error("tables is not registered in Funcs")
	}
}

func TestDict(t *testing.T) {
	m, err := Dict("S", "hero", "Eager", true, "N", 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(m) != 3 || m["S"] != "hero" || m["Eager"] != true || m["N"] != 3 {
		t.Errorf("Dict = %v", m)
	}
	empty, err := Dict()
	if err != nil || empty == nil || len(empty) != 0 {
		t.Errorf("Dict() = %v, %v, want an empty map", empty, err)
	}
	// the last value wins for a repeated key
	rep, err := Dict("a", 1, "a", 2)
	if err != nil || rep["a"] != 2 {
		t.Errorf("repeated key: %v, %v", rep, err)
	}
	if _, err := Dict("a", 1, "b"); err == nil || !strings.Contains(err.Error(), "odd number") {
		t.Errorf("odd arguments: err = %v", err)
	}
	if _, err := Dict(1, "a"); err == nil || !strings.Contains(err.Error(), "not a string") {
		t.Errorf("non-string key: err = %v", err)
	}
	if _, err := Dict("a", 1, 2, 3); err == nil {
		t.Error("a non-string key in a later pair must fail")
	}
	if _, ok := Funcs()["dict"]; !ok {
		t.Error("dict is not registered in Funcs")
	}
}

func TestDictInATemplate(t *testing.T) {
	tpl := template.Must(template.New("x").Funcs(Funcs()).Parse(
		`{{ define "p" }}{{ .S }}:{{ if .Eager }}eager{{ else }}lazy{{ end }}{{ end }}{{ template "p" (dict "S" "hero" "Eager" true) }} {{ template "p" (dict "S" "about") }}`))
	var b strings.Builder
	if err := tpl.Execute(&b, nil); err != nil {
		t.Fatal(err)
	}
	if b.String() != "hero:eager about:lazy" {
		t.Errorf("rendered %q", b.String())
	}
	bad := template.Must(template.New("y").Funcs(Funcs()).Parse(`{{ template "p" (dict "S") }}{{ define "p" }}{{ end }}`))
	if err := bad.Execute(&b, nil); err == nil {
		t.Error("an odd dict in a template must fail the render")
	}
}

func TestCommasAndCoord(t *testing.T) {
	for in, want := range map[int]string{0: "0", 999: "999", 1000: "1,000", 3625: "3,625", 10351: "10,351", 1234567: "1,234,567", -4140: "-4,140"} {
		if got := Commas(in); got != want {
			t.Errorf("Commas(%d) = %q, want %q", in, got, want)
		}
	}
	if got := Coord(44.0581728, -121.3153096); got != "44.0582° N 121.3153° W" {
		t.Errorf("Coord = %q", got)
	}
	if got := Coord(-1.5, 2.25); got != "1.5000° S 2.2500° E" {
		t.Errorf("Coord south east = %q", got)
	}
	f := Funcs()
	for _, name := range []string{"asset", "lazy", "cover", "hero", "body", "trimColon", "splitStat", "sliders", "commas", "coord", "dict"} {
		if f[name] == nil {
			t.Errorf("missing func %q", name)
		}
	}
}

func resetImportMap() {
	importMapOnce = sync.Once{}
	importMapHTML, terrainGraph = "", ""
	assetCache.Range(func(k, _ any) bool { assetCache.Delete(k); return true })
}

func TestTerrainImportMap(t *testing.T) {
	dir := t.TempDir()
	PublicRoot = dir
	resetImportMap()
	t.Cleanup(func() {
		PublicRoot = "./public"
		resetImportMap()
	})
	mods := filepath.Join(dir, "js", "terrain")
	if err := os.MkdirAll(mods, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{"world.js": "export const a = 1;", "trees.js": "export const b = 2;", "notes.txt": "x"} {
		if err := os.WriteFile(filepath.Join(mods, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	parse := func() map[string]string {
		t.Helper()
		h := string(TerrainImportMap())
		const open, shut = `<script type="importmap">`, `</script>`
		if !strings.HasPrefix(h, open) || !strings.HasSuffix(h, shut) {
			t.Fatalf("not an import map script: %q", h)
		}
		var doc struct {
			Imports map[string]string `json:"imports"`
		}
		if err := json.Unmarshal([]byte(strings.TrimSuffix(strings.TrimPrefix(h, open), shut)), &doc); err != nil {
			t.Fatalf("invalid JSON: %v", err)
		}
		return doc.Imports
	}
	first := parse()
	if len(first) != 2 {
		t.Fatalf("want the two modules, got %v", first)
	}
	for _, name := range []string{"world.js", "trees.js"} {
		key := "/public/js/terrain/" + name
		want := "/public/v/" + TerrainGraph() + "/js/terrain/" + name
		if first[key] != want || !regexp.MustCompile(`^/public/v/[0-9a-f]{10}/js/terrain/[a-z]+\.js$`).MatchString(first[key]) {
			t.Errorf("%s: unexpected target %q", key, first[key])
		}
		// the server reads the target back to the file, with a current hash
		if file, current, ok := HashedModule(first[key]); file != key || !current || !ok {
			t.Errorf("HashedModule(%q) = %q, %v, %v", first[key], file, current, ok)
		}
	}
	// an old hash names the file but is not current; other paths are not ours
	if file, current, ok := HashedModule("/public/v/0123456789/js/terrain/trees.js"); file != "/public/js/terrain/trees.js" || current || !ok {
		t.Errorf("old hash: %q, %v, %v", file, current, ok)
	}
	for _, p := range []string{"/public/js/terrain/trees.js", "/public/v/0123456789/js/terrain/trees.css", "/public/v/0123456789/js/site.js", "/public/v/0123456789/js/terrain/a/b.js", "/public/v/01234/js/terrain/trees.js"} {
		if file, current, ok := HashedModule(p); file != p || current || ok {
			t.Errorf("HashedModule(%q) = %q, %v, %v; want it left alone", p, file, current, ok)
		}
	}
	// a changed file gives a new hash (fresh process state)
	resetImportMap()
	if err := os.WriteFile(filepath.Join(mods, "trees.js"), []byte("export const b = 3;"), 0o644); err != nil {
		t.Fatal(err)
	}
	second := parse()
	if second["/public/js/terrain/trees.js"] == first["/public/js/terrain/trees.js"] {
		t.Error("hash did not change with content")
	}
	if second["/public/js/terrain/world.js"] == first["/public/js/terrain/world.js"] {
		t.Error("the graph moves as a whole: every module gets the new prefix")
	}
}

func TestTerrainImportMapWithoutModules(t *testing.T) {
	PublicRoot = t.TempDir()
	resetImportMap()
	t.Cleanup(func() {
		PublicRoot = "./public"
		resetImportMap()
	})
	if got := TerrainImportMap(); got != "" {
		t.Errorf("want nothing without modules, got %q", got)
	}
}
