package main

import (
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/view"
	"github.com/gin-gonic/gin"
)

// Tests for the home page world: the markup the terrain module and the static
// path depend on, rendered from the real template with the committed data.

type peakDoc struct {
	Peaks []models.TerrainPeak `json:"peaks"`
}

func readPeaks(t *testing.T) []models.TerrainPeak {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(models.TerrainDir, "peaks.json"))
	if err != nil {
		t.Fatal(err)
	}
	var d peakDoc
	if err := json.Unmarshal(raw, &d); err != nil {
		t.Fatal(err)
	}
	return d.Peaks
}

// skylineOf reads the six skyline peaks the way the page lists them: summits
// more than 10 km west of Bend, south to north.
func skylineOf(peaks []models.TerrainPeak) []models.TerrainPeak {
	var bend models.TerrainPeak
	for _, p := range peaks {
		if p.Kind == "place" {
			bend = p
		}
	}
	var out []models.TerrainPeak
	for _, p := range peaks {
		if p.Kind == "summit" && p.X <= bend.X-10000 {
			out = append(out, p)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Y < out[j].Y })
	return out
}

func renderWorldHome(t *testing.T) (string, *models.Resume) {
	t.Helper()
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	terrain, err := models.LoadTerrain(models.TerrainDir)
	if err != nil {
		t.Fatal(err)
	}
	posts := []models.Article{{PostID: 4, PostTitle: "AWS's Elastic Map Reduce Offering", PostType: "standard", ModifiedDate: "November 26th, 2020", Categories: []models.Category{{Category: "Cloud Services"}}}}
	body := renderPage(t, "about.html", gin.H{"title": "Mitchell Etzel", "Resume": resume, "Terrain": terrain, "nav": "resume", "posts": posts, "description": resume.Summary})
	return body, resume
}

func TestWorldHeroCarriesTheTerrainAttributes(t *testing.T) {
	body, _ := renderWorldHome(t)
	hero := regexp.MustCompile(`(?s)<section class="container hero has-world"[^>]*>`).FindString(body)
	if hero == "" {
		t.Fatal("hero section with has-world missing")
	}
	for _, want := range []string{`data-hero`, `data-shot="hero"`, `aria-labelledby="hero-name"`} {
		if !strings.Contains(hero, want) {
			t.Errorf("hero tag missing %q: %s", want, hero)
		}
	}
	for attr, file := range map[string]string{
		"data-terrain-src":       "/public/js/terrain/world.js",
		"data-world-wide":        "/public/terrain/terrain-wide.bin",
		"data-world-wide-small":  "/public/terrain/terrain-wide-small.bin",
		"data-world-core":        "/public/terrain/terrain-core.bin",
		"data-world-core-small":  "/public/terrain/terrain-core-small.bin",
		"data-world-peaks":       "/public/terrain/peaks.json",
		"data-stars-src":         "/public/terrain/stars.bin",
		"data-milkyway-src":      "/public/terrain/milkyway.bin",
		"data-world-water":       "/public/terrain/water.bin",
		"data-world-lights":      "/public/terrain/lights.bin",
		"data-world-land-src":    "/public/terrain/ground.webp",
		"data-world-land-small":  "/public/terrain/ground-small.webp",
		"data-world-town-ground": "/public/terrain/terrain-town.bin",
		"data-world-forest":      "/public/terrain/forest.bin",
		"data-world-homes":       "/public/terrain/homes.bin",
		"data-world-roads":       "/public/terrain/roads.bin",
	} {
		m := regexp.MustCompile(` ` + attr + `="([^"]*)"`).FindStringSubmatch(hero)
		if m == nil {
			t.Errorf("hero lacks %s", attr)
			continue
		}
		if !regexp.MustCompile(`^` + regexp.QuoteMeta(file) + `\?v=[0-9a-f]{10}$`).MatchString(m[1]) {
			t.Errorf("%s = %q, want %s?v=<10 hex>", attr, m[1], file)
		}
		if _, err := os.Stat(strings.TrimPrefix(file, "/")); err != nil {
			t.Errorf("%s points at a missing file: %v", attr, err)
		}
	}
}

func TestWorldPeakButtonsMatchPeaksJSON(t *testing.T) {
	body, _ := renderWorldHome(t)
	want := skylineOf(readPeaks(t))
	if len(want) != 6 {
		t.Fatalf("peaks.json has %d skyline peaks, want 6", len(want))
	}
	i0 := strings.Index(body, `<div class="world">`)
	i1 := strings.Index(body, `<ol class="world-wps"`)
	if i0 < 0 || i1 < i0 {
		t.Fatal(".world with its peak list missing")
	}
	list := body[i0:i1]
	if !strings.Contains(list, `<ul class="world-peaks" aria-label="Peaks on the map">`) {
		t.Error("peak list label missing")
	}
	items := regexp.MustCompile(`<li class="peak" data-peak="([^"]+)"><button type="button" class="peak-btn" tabindex="-1"><span class="peak-dot" aria-hidden="true"></span><span class="peak-label"><span class="peak-name">([^<]+)</span> <span class="peak-elev">([^<]+)</span></span></button></li>`).FindAllStringSubmatch(list, -1)
	if len(items) != len(want) {
		t.Fatalf("got %d peak buttons, want %d", len(items), len(want))
	}
	for i, p := range want {
		got := items[i]
		if got[1] != p.ID || html.UnescapeString(got[2]) != p.Name || got[3] != view.Commas(p.ElevFt)+" ft" {
			t.Errorf("peak %d = %q %q %q, want %s %s %s ft", i, got[1], got[2], got[3], p.ID, p.Name, view.Commas(p.ElevFt))
		}
	}
	if !strings.Contains(list, "10,354 ft") {
		t.Error("South Sister elevation must carry its comma")
	}
	if !strings.Contains(body, `<ol class="world-wps" aria-label="Work history waypoints on the map"></ol>`) {
		t.Error("empty waypoint list for world.js to fill is missing")
	}
}

func TestWorldControls(t *testing.T) {
	body, _ := renderWorldHome(t)
	i0 := strings.Index(body, `<div class="world-ui">`)
	i1 := strings.Index(body, `data-hero`)
	if i0 < 0 || i1 < i0 {
		t.Fatal("world-ui must come before the hero")
	}
	ui := body[i0:i1]
	for _, w := range []string{
		`<p class="world-hud" data-world-hud></p>`,
		`<button type="button" class="btn world-reset" data-world-reset hidden>Reset view</button>`,
		`<button type="button" class="btn world-explore" data-explore aria-pressed="false">Explore the terrain</button>`,
	} {
		if !strings.Contains(ui, w) {
			t.Errorf("world-ui missing %q", w)
		}
	}
}

func TestWorldVistasHoldStillsAndCaptions(t *testing.T) {
	body, _ := renderWorldHome(t)
	places := map[string]models.TerrainPeak{}
	for _, p := range readPeaks(t) {
		places[p.Name] = p
	}
	// one vista right before each of these sections, with the still of its shot
	order := []struct{ section, still, place string }{
		{"featured", "featured", ""},
		{"education", "education", ""},
		{"about", "about", ""},
		{"experience", "experience", "South Sister"},
		{"skills", "skills", "Mount Bachelor"},
		{"writing", "writing", ""},
	}
	// a place is named only where its still plainly shows it: the climb's summit
	// and the cone of Mount Bachelor. The others show a range or a plain, and a
	// tag there named a peak that is behind the camera (Tumalo Mountain over the
	// Sisters, Pilot Butte over forest)
	wantFt := map[string]string{"South Sister": "10,354", "Mount Bachelor": "9,070"}
	if n := strings.Count(body, `<div class="vista" aria-hidden="true">`); n != len(order) {
		t.Fatalf("%d vistas, want %d", n, len(order))
	}
	last := -1
	for _, o := range order {
		sec := -1
		if loc := regexp.MustCompile(`<section class="container section[^"]*" id="` + o.section + `"`).FindStringIndex(body); loc != nil {
			sec = loc[0]
		}
		if sec < 0 {
			t.Fatalf("section %s missing", o.section)
		}
		v := strings.LastIndex(body[:sec], `<div class="vista" aria-hidden="true">`)
		if v < 0 || v <= last {
			t.Fatalf("vista before %s missing or out of order", o.section)
		}
		last = v
		vista := body[v:sec]
		if strings.Count(vista, `<div class="vista"`) != 1 {
			t.Errorf("%s: more than one vista between the sections", o.section)
		}
		if n := strings.Count(vista, `type="image/avif"`); n != 4 {
			t.Errorf("%s: %d avif sources, want 4", o.section, n)
		}
		for _, size := range []string{"narrow", "wide"} {
			for _, theme := range []string{"light", "dark"} {
				re := regexp.MustCompile(`srcset="/public/terrain/stills/` + o.still + `-` + size + `-` + theme + `\.avif\?v=[0-9a-f]{10}"`)
				if !re.MatchString(vista) {
					t.Errorf("%s: no hashed source for %s %s", o.section, size, theme)
				}
			}
		}
		img := regexp.MustCompile(`<img [^>]*>`).FindString(vista)
		for _, w := range []string{`loading="lazy"`, `decoding="async"`, `width="1600" height="900"`, `alt=""`} {
			if !strings.Contains(img, w) {
				t.Errorf("%s: vista img lacks %s: %s", o.section, w, img)
			}
		}
		if strings.Contains(img, "fetchpriority") {
			t.Errorf("%s: a vista still must not be prioritised", o.section)
		}
		if o.place == "" {
			if strings.Contains(vista, "vista-caption") {
				t.Errorf("%s: its still shows no single place, so it gets no caption: %s", o.section, vista)
			}
			continue
		}
		p := places[o.place]
		caption := fmt.Sprintf(`<p class="vista-caption"><span>%s</span> <span>%s ft</span></p>`, o.place, view.Commas(p.ElevFt))
		if !strings.Contains(vista, caption) {
			t.Errorf("%s: caption %q missing in %s", o.section, caption, vista)
		}
		if want, ok := wantFt[o.place]; ok && view.Commas(p.ElevFt) != want {
			t.Errorf("%s: peaks.json says %s ft for %s, the spec says %s", o.section, view.Commas(p.ElevFt), o.place, wantFt[o.place])
		}
	}
}

func TestWorldHeroStillIsEagerAndVistasAreLazy(t *testing.T) {
	body, _ := renderWorldHome(t)
	stills := regexp.MustCompile(`(?s)<div class="still".*?</picture>.*?</div>`).FindAllString(body, -1)
	if len(stills) != 7 {
		t.Fatalf("%d stills, want 1 hero + 6 vistas", len(stills))
	}
	if strings.Count(body, `fetchpriority="high"`) != 1 {
		t.Errorf("exactly one image may be high priority, got %d", strings.Count(body, `fetchpriority="high"`))
	}
	hero := stills[0]
	if !strings.Contains(hero, "/public/terrain/stills/hero-wide-dark.avif?v=") || !strings.Contains(hero, `fetchpriority="high"`) || strings.Contains(hero, `loading="lazy"`) {
		t.Errorf("hero still must be eager and high priority: %s", hero)
	}
	if i := strings.Index(body, hero); i < strings.Index(body, `data-hero`) || i > strings.Index(body, `id="education"`) {
		t.Error("hero still must sit inside the hero section")
	}
	for i, s := range stills[1:] {
		if !strings.Contains(s, `loading="lazy"`) || strings.Contains(s, "fetchpriority") {
			t.Errorf("vista still %d must be lazy: %s", i, s)
		}
	}
	for _, s := range stills {
		if !strings.Contains(s, `class="still" aria-hidden="true"`) {
			t.Errorf("a still must be hidden from assistive tech: %s", s)
		}
		if !regexp.MustCompile(`<img src="/public/terrain/stills/hero-wide-dark\.webp\?v=[0-9a-f]{10}"`).MatchString(s) {
			t.Errorf("still lacks its hashed fallback image: %s", s)
		}
		// a browser with scripts on must see no picture before theme-init.js has
		// put in the one for the light over Bend now: the page may be an old copy
		plain, bend, _ := strings.Cut(s, `</picture></noscript><bend-still`)
		if !strings.Contains(plain, `<noscript><picture>`) || !strings.HasSuffix(bend, `></bend-still></div>`) || strings.Contains(bend, "<img") {
			t.Errorf("a still's pictures must wait in <noscript>, and <bend-still> bring its own: %s", s)
		}
		// both have the same four files
		for _, size := range []string{"narrow", "wide"} {
			for _, by := range []string{"light", "dark"} {
				m := regexp.MustCompile(` ` + size + `-` + by + `="([^"]+-` + size + `-` + by + `\.avif\?v=[0-9a-f]{10})"`).FindStringSubmatch(bend)
				if m == nil || !strings.Contains(plain, `srcset="`+m[1]+`"`) {
					t.Errorf("<bend-still> lacks the %s %s file of the picture: %s", size, by, s)
				}
			}
		}
		if strings.Contains(bend, " eager") != strings.Contains(plain, `fetchpriority="high"`) {
			t.Errorf("the hero's still, and only that, is asked for at once: %s", s)
		}
	}
}

func TestWorldWaypointsAndMapButtons(t *testing.T) {
	body, resume := renderWorldHome(t)
	var ids []string
	for i, w := range resume.Work {
		ids = append(ids, fmt.Sprintf("job-%d", i))
		for j := range w.SubEntries {
			ids = append(ids, fmt.Sprintf("job-%d-%d", i, j))
		}
	}
	if len(ids) <= len(resume.Work) {
		t.Fatal("the résumé needs at least one sub entry for this test to mean anything")
	}
	if n := strings.Count(body, "data-waypoint"); n != len(ids) {
		t.Errorf("%d data-waypoint, want %d (jobs plus sub entries)", n, len(ids))
	}
	last := -1
	for _, id := range ids {
		re := regexp.MustCompile(`<li [^>]*id="` + id + `" data-waypoint>`)
		loc := re.FindStringIndex(body)
		if loc == nil {
			t.Errorf("no waypoint li with id %s", id)
			continue
		}
		if loc[0] <= last {
			t.Errorf("%s out of page order", id)
		}
		last = loc[0]
	}
	if n := strings.Count(body, `<button type="button" class="map-btn" data-map-wp>Show on map</button>`); n != len(ids) {
		t.Errorf("%d map buttons, want %d", n, len(ids))
	}
	if !strings.Contains(body, `<svg data-route-profile viewBox="0 0 600 64"`) || !strings.Contains(body, "South Sister summit, 10,354 ft") {
		t.Error("route profile strip or its caption missing")
	}
}

func TestWorldPortraitSitsInAbout(t *testing.T) {
	body, _ := renderWorldHome(t)
	a0 := strings.Index(body, `<section class="container section" id="about"`)
	a1 := strings.Index(body, `id="experience"`)
	if a0 < 0 || a1 < a0 {
		t.Fatal("about section missing")
	}
	about := body[a0:a1]
	re := regexp.MustCompile(`(?s)<figure class="about-photo corners">\s*<span class="photo-frame"><img (.*?)></span>\s*</figure>`)
	m := re.FindStringSubmatch(about)
	if m == nil {
		t.Fatalf("portrait figure with frame and image missing from About: %s", about[:400])
	}
	img := m[1]
	for _, w := range []string{
		`width="1000" height="755"`, `alt="Portrait of Mitchell Etzel"`, `loading="lazy"`, `decoding="async"`,
		`src="https://files.mitchelletzel.com/about/about-1000.webp"`,
		`https://files.mitchelletzel.com/about/about-2000.webp 2030w`,
		`https://files.mitchelletzel.com/about/about-1000.webp 1000w`,
		`https://files.mitchelletzel.com/about/about-500.webp 500w`,
		`sizes="(max-width: 760px) 8.5rem, 14rem"`,
	} {
		if !strings.Contains(img, w) {
			t.Errorf("portrait img lacks %q", w)
		}
	}
	if n := strings.Count(body, `class="about-photo`); n != 1 {
		t.Errorf("%d portraits on the page, want 1", n)
	}
	hero := body[strings.Index(body, `data-hero`):strings.Index(body, `id="education"`)]
	if strings.Contains(hero, "about-photo") || strings.Contains(hero, "about-1000.webp") {
		t.Error("the portrait must not be in the hero")
	}
}

// Without peaks.json the real handler still renders the résumé: no world
// layer, no controls, no vistas, no map buttons.
func TestWorldMissingPeaksRendersThePlainHome(t *testing.T) {
	r, _ := integrationServer(t)
	root, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	tmp := t.TempDir()
	if err := os.Symlink(filepath.Join(root, "data"), filepath.Join(tmp, "data")); err != nil {
		t.Fatal(err)
	}
	// a copy of public/ (as links) that lacks only terrain/peaks.json
	pub := filepath.Join(tmp, "public")
	if err := os.Mkdir(pub, 0o755); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(filepath.Join(root, "public"))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.Name() != "terrain" {
			if err := os.Symlink(filepath.Join(root, "public", e.Name()), filepath.Join(pub, e.Name())); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := os.Mkdir(filepath.Join(pub, "terrain"), 0o755); err != nil {
		t.Fatal(err)
	}
	files, err := os.ReadDir(filepath.Join(root, "public", "terrain"))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range files {
		if e.Name() != "peaks.json" {
			if err := os.Symlink(filepath.Join(root, "public", "terrain", e.Name()), filepath.Join(pub, "terrain", e.Name())); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Chdir(tmp)
	w := get(r, http.MethodGet, "/", "")
	if w.Code != http.StatusOK {
		t.Fatalf("status %d", w.Code)
	}
	body := w.Body.String()
	for _, banned := range []string{`class="world"`, `world-ui`, `world-peaks`, `class="vista"`, `class="still"`, `has-world`, `data-terrain-src`, `data-map-wp`, `data-route-profile`, `terrain-readout`, "/public/js/terrain/"} {
		if strings.Contains(body, banned) {
			t.Errorf("home without peaks.json still contains %q", banned)
		}
	}
	resume, err := models.LoadResume()
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`id="hero-name">` + resume.Basics.Name + `</h1>`, `id="education"`, `id="about"`, `id="experience"`, `id="skills"`, `id="writing"`, `data-waypoint`, `class="about-photo corners"`} {
		if !strings.Contains(body, want) {
			t.Errorf("home without peaks.json lacks %q", want)
		}
	}
}

func TestStaticCacheMiddlewareTerrainModules(t *testing.T) {
	silenceLogrus(t)
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(staticCacheMiddleware())
	router.NoRoute(func(c *gin.Context) { c.String(http.StatusOK, "x") })
	const immutable = "public, max-age=31536000, immutable"
	cases := []struct{ url, want string }{
		// modules import each other without a hash: they must revalidate
		{"/public/js/terrain/world.js", "no-cache"},
		{"/public/js/terrain/gl.js", "no-cache"},
		{"/public/js/terrain/world.js?other=1", "no-cache"},
		{"/public/js/terrain/world.js?v=", "no-cache"},
		// the entry carries a content hash: cache it for good
		{"/public/js/terrain/world.js?v=0123456789", immutable},
		{"/public/js/terrain/gl.js?v=abc", immutable},
		// everything else under /public
		{"/public/js/site.js", immutable},
		{"/public/js/site.js?v=0123456789", immutable},
		{"/public/js/terrainx/a.js", immutable},
		{"/public/js/terrain", immutable},
		{"/public/terrain/terrain-wide.bin?v=0123456789", immutable},
		{"/public/terrain/peaks.json", immutable},
		{"/public/css/site-min.css?v=0123456789", immutable},
	}
	for _, c := range cases {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, c.url, nil))
		if got := w.Header().Get("Cache-Control"); got != c.want {
			t.Errorf("GET %s: Cache-Control %q, want %q", c.url, got, c.want)
		}
		if w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("Vary") != "Accept-Encoding" {
			t.Errorf("GET %s: static security headers missing", c.url)
		}
	}
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/elsewhere/js/terrain/world.js", nil))
	if w.Header().Get("Cache-Control") != "" {
		t.Errorf("a non-static path must not get a static cache header, got %q", w.Header().Get("Cache-Control"))
	}
}

// The real server: the entry module is served with its hash, the import map in
// the head hashes every module it imports, and a request without a hash still
// revalidates.
func TestIntegrationTerrainModulesCaching(t *testing.T) {
	r, _ := integrationServer(t)
	body := get(r, http.MethodGet, "/", "").Body.String()
	m := regexp.MustCompile(`data-terrain-src="([^"]+)"`).FindStringSubmatch(body)
	if m == nil {
		t.Fatal("home lacks data-terrain-src")
	}
	entry := html.UnescapeString(m[1])
	w := get(r, http.MethodGet, entry, "")
	if w.Code != http.StatusOK || !strings.Contains(w.Header().Get("Content-Type"), "javascript") || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Errorf("GET %s = %d %q %q", entry, w.Code, w.Header().Get("Content-Type"), w.Header().Get("Cache-Control"))
	}
	for _, imp := range regexp.MustCompile(`from "(\./[a-z]+\.js)"`).FindAllStringSubmatch(w.Body.String(), -1) {
		url := "/public/js/terrain/" + strings.TrimPrefix(imp[1], "./")
		iw := get(r, http.MethodGet, url, "")
		if iw.Code != http.StatusOK || iw.Header().Get("Cache-Control") != "no-cache" {
			t.Errorf("GET %s = %d, Cache-Control %q, want 200 no-cache", url, iw.Code, iw.Header().Get("Cache-Control"))
		}
	}
	head, _, _ := strings.Cut(body, "</head>")
	at := strings.Index(head, `<script type="importmap">`)
	if at < 0 || at > strings.Index(head, `type="module"`) {
		t.Fatal("home needs the import map in head, before the first module script")
	}
	mapJSON, _, _ := strings.Cut(head[at+len(`<script type="importmap">`):], "</script>")
	var doc struct {
		Imports map[string]string `json:"imports"`
	}
	if err := json.Unmarshal([]byte(mapJSON), &doc); err != nil {
		t.Fatalf("import map is not JSON: %v", err)
	}
	if len(doc.Imports) < 30 {
		t.Errorf("import map has %d modules, want every file in public/js/terrain", len(doc.Imports))
	}
	for from, to := range doc.Imports {
		if !regexp.MustCompile(`^/public/v/[0-9a-f]{10}/` + regexp.QuoteMeta(strings.TrimPrefix(from, "/public/")) + `$`).MatchString(to) {
			t.Errorf("import map entry %q -> %q", from, to)
			continue
		}
		hw := get(r, http.MethodGet, to, "")
		if hw.Code != http.StatusOK || !strings.Contains(hw.Header().Get("Cache-Control"), "immutable") {
			t.Errorf("GET %s = %d, Cache-Control %q, want 200 immutable", to, hw.Code, hw.Header().Get("Cache-Control"))
		}
		if plain := get(r, http.MethodGet, from, ""); hw.Body.String() != plain.Body.String() {
			t.Errorf("GET %s is not the file %s", to, from)
		}
	}
	// a hash from an older build still gets the file, but must revalidate
	if sw := get(r, http.MethodGet, "/public/v/0000000000/js/terrain/trees.js", ""); sw.Code != http.StatusOK || sw.Header().Get("Cache-Control") != "no-cache" || sw.Body.Len() == 0 {
		t.Errorf("stale hash: %d, Cache-Control %q, %d bytes; want 200 no-cache with the file", sw.Code, sw.Header().Get("Cache-Control"), sw.Body.Len())
	}
	for _, other := range []string{"/posts", "/article/4", "/contact"} {
		b := get(r, http.MethodGet, other, "").Body.String()
		if strings.Contains(b, "importmap") {
			t.Errorf("%s must not carry the import map", other)
		}
		if strings.Contains(b, "/public/js/terrain") || strings.Contains(b, `class="world"`) {
			t.Errorf("%s must not load the terrain", other)
		}
	}
}

// The controls stand beside the résumé only where its column, which is measured
// in rem, leaves room for them. A limit in px misses a reader who has set a
// larger text size: the controls then lie over the text.
func TestWorldControlsPlaceFollowsTheTextSize(t *testing.T) {
	for _, file := range []string{"site.css", "site-min.css"} {
		raw, err := os.ReadFile(filepath.Join("public", "css", file))
		if err != nil {
			t.Fatal(err)
		}
		css := strings.ReplaceAll(string(raw), ": ", ":")
		if m := regexp.MustCompile(`@media[^{]*(1199\.98|1200)px[^{]*`).FindAllString(css, -1); m != nil {
			t.Errorf("%s: limits in px: %q", file, m)
		}
		if n := strings.Count(css, "(min-width:75em)"); n != 5 {
			t.Errorf("%s: %d wide layouts in em, want 5", file, n)
		}
	}
}
