package terrain

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func square(x0, y0, s float64, ccw bool) []pt {
	p := []pt{{x0, y0}, {x0 + s, y0}, {x0 + s, y0 + s}, {x0, y0 + s}}
	if !ccw {
		p[1], p[3] = p[3], p[1]
	}
	return p
}

func TestTriangulateHolesAndOrientation(t *testing.T) {
	for _, ccw := range []bool{true, false} {
		outer := square(0, 0, 100, ccw)
		holes := [][]pt{square(10, 10, 20, ccw), square(60, 60, 20, !ccw)}
		pts, tris := Triangulate(outer, holes)
		if len(pts) != 12 {
			t.Fatalf("points %d", len(pts))
		}
		if a := triArea(pts, tris); math.Abs(a-(10000-800)) > 1e-6 {
			t.Errorf("ccw=%v area %v", ccw, a)
		}
		for i := 0; i < len(tris); i += 3 {
			if cross(pts[tris[i]], pts[tris[i+1]], pts[tris[i+2]]) <= 0 {
				t.Errorf("triangle %d not counter-clockwise", i/3)
			}
		}
	}
	// a concave outline (an L) without holes
	l := []pt{{0, 0}, {100, 0}, {100, 40}, {40, 40}, {40, 100}, {0, 100}}
	pts, tris := Triangulate(l, nil)
	if a := triArea(pts, tris); math.Abs(a-6400) > 1e-6 {
		t.Errorf("L area %v", a)
	}
	// collinear runs and a degenerate ring still end
	pts, tris = Triangulate([]pt{{0, 0}, {50, 0}, {100, 0}, {100, 100}, {0, 100}}, nil)
	if a := triArea(pts, tris); math.Abs(a-10000) > 1e-6 {
		t.Errorf("collinear area %v", a)
	}
	if _, tris := Triangulate([]pt{{0, 0}, {1, 0}, {2, 0}}, nil); len(tris) != 0 {
		t.Errorf("flat ring gave %v", tris)
	}
	// a ring that crosses itself (a bow tie) terminates
	if _, tris := Triangulate([]pt{{0, 0}, {100, 100}, {100, 0}, {0, 100}}, nil); len(tris)%3 != 0 {
		t.Errorf("bow tie %v", tris)
	}
}

func TestRingHelpers(t *testing.T) {
	sq := square(0, 0, 10, true)
	if ringArea(sq) != 100 || ringArea(square(0, 0, 10, false)) != -100 {
		t.Error("area sign")
	}
	if !inRing(pt{5, 5}, sq) || inRing(pt{15, 5}, sq) {
		t.Error("inRing")
	}
	c := clipRing(square(-5, -5, 20, true), 0, 0, 10, 10)
	if math.Abs(ringArea(c)-100) > 1e-9 {
		t.Errorf("clipped area %v", ringArea(c))
	}
	if clipRing(square(50, 50, 5, true), 0, 0, 10, 10) != nil {
		t.Error("outside ring kept")
	}
	// a wiggly circle: simplified, still closed, area kept within 3%
	var circ []pt
	for i := 0; i < 400; i++ {
		a := 2 * math.Pi * float64(i) / 400
		r := 1000 + 3*math.Sin(a*40)
		circ = append(circ, pt{r * math.Cos(a), r * math.Sin(a)})
	}
	s := simplifyClean(circ, 30)
	if len(s) >= len(circ) || len(s) < 8 || math.Abs(ringArea(s)/ringArea(circ)-1) > 0.03 {
		t.Errorf("simplified to %d points, area ratio %v", len(s), ringArea(s)/ringArea(circ))
	}
	if got := simplifyRing(sq[:3], 30); len(got) != 3 {
		t.Error("short ring changed")
	}
	// a thin spike that 30 m would cut through its own base: kept crossing-free
	spike := []pt{{0, 0}, {200, 0}, {200, 10}, {100, 12}, {195, 14}, {195, 20}, {0, 20}}
	if selfCrossings(simplifyClean(spike, 30)) > selfCrossings(spike) {
		t.Error("simplifyClean added a crossing")
	}
	// a source that already crosses itself is never made worse
	bow := []pt{{0, 0}, {100, 100}, {100, 0}, {0, 100}}
	if selfCrossings(bow) != 1 || selfCrossings(simplifyClean(bow, 30)) > 1 {
		t.Error("bow tie crossings")
	}
}

// a 21 x 21 grid of 100 m cells about the centre: 1000 m everywhere, a lake
// bed at 900 m in the middle 5 x 5 cells
func testGrid(t *testing.T, cell float64, bed func(c, r int) bool) *Grid {
	t.Helper()
	n := int(2000/cell) + 1
	g := &Grid{W: n, H: n, CellM: cell, Lon0: -121.62, Lat0: 44.07, X0M: -1000, Y0M: 1000, Z: make([]float32, n*n)}
	for r := 0; r < n; r++ {
		for c := 0; c < n; c++ {
			g.Z[r*n+c] = 1000
			if bed(c, r) {
				g.Z[r*n+c] = 900
			}
		}
	}
	b, err := g.Encode(1)
	if err != nil {
		t.Fatal(err)
	}
	g2, err := Decode(b)
	if err != nil {
		t.Fatal(err)
	}
	return g2
}

func TestLakeHeight(t *testing.T) {
	mid := func(c, r int) bool { return c >= 8 && c <= 12 && r >= 8 && r <= 12 }
	wide := testGrid(t, 100, mid)
	fine := testGrid(t, 50, func(c, r int) bool { return c >= 16 && c <= 24 && r >= 16 && r <= 24 })
	lake := square(-250, -250, 500, false)
	if h, src := lakeHeight(wide, fine, lake, nil); h != 900 || src != "fine-min" {
		t.Errorf("fine: %v %s", h, src)
	}
	if h, src := lakeHeight(wide, nil, lake, nil); h != 900 || src != "wide-min" {
		t.Errorf("wide: %v %s", h, src)
	}
	// an island over the whole bed leaves no cell centre on water: the outline rule
	if h, src := lakeHeight(wide, nil, lake, [][]pt{square(-240, -240, 480, true)}); h != 975 || src != "wide-outline" {
		t.Errorf("island: %v %s", h, src)
	}
	// too small for any cell centre: the outline's lowest bilinear sample
	small := square(-30, -30, 20, false)
	if h, src := lakeHeight(wide, nil, small, nil); src != "wide-outline" || h != 900 {
		t.Errorf("small: %v %s", h, src)
	}
	// a lake that pokes out of the fine grid's area uses the wide grid
	far := square(-1200, -100, 400, false)
	if _, src := lakeHeight(wide, fine, far, nil); src == "fine-min" {
		t.Error("fine grid used outside its area")
	}
	if v := gridBilinear(wide, pt{-5000, 5000}); v != 1000 {
		t.Errorf("clamped sample %v", v)
	}
}

func TestEncodeWaterLayout(t *testing.T) {
	lakes := []Lake{{Name: "A", HeightM: 1500, AreaM2: 1e4, Pts: square(0, 0, 100, true), Tris: []int{0, 1, 2, 0, 2, 3}}, {HeightM: 900, AreaM2: 5e3, Pts: square(10, 10, 4, true), Tris: []int{0, 1, 2}}}
	rivers := []River{{Name: "R", Pts: []pt{{0, 0}, {-400, 6}}}, {Name: "A", Pts: []pt{{1, 1}, {3, 3}, {5, 5}}}}
	b, err := EncodeWater(lakes, rivers)
	if err != nil {
		t.Fatal(err)
	}
	le := binary.LittleEndian
	if string(b[:4]) != "WTR1" || le.Uint16(b[4:]) != 1 || le.Uint16(b[6:]) != 2 || le.Uint16(b[8:]) != 2 || le.Uint16(b[10:]) != 2 {
		t.Fatalf("header % x", b[:12])
	}
	if le.Uint32(b[12:]) != 8 || le.Uint32(b[16:]) != 9 || le.Uint32(b[20:]) != 5 {
		t.Errorf("totals % x", b[12:24])
	}
	want := 24 + (1 + 1) + (1 + 1) + 2*12 + 8*4 + 9*2 + 2*4 + 5*4
	if len(b) != want {
		t.Errorf("length %d, want %d", len(b), want)
	}
	// names in first use order: A (lake), R (river); the unnamed lake is 0xffff
	if b[24] != 1 || b[25] != 'A' || b[26] != 1 || b[27] != 'R' {
		t.Errorf("names % x", b[24:28])
	}
	if le.Uint16(b[28:]) != 0 || le.Uint16(b[30:]) != 1500 || le.Uint16(b[32:]) != 1 || le.Uint16(b[34:]) != 4 || le.Uint32(b[36:]) != 6 || le.Uint16(b[40:]) != 0xffff {
		t.Errorf("lake records % x", b[28:52])
	}
	// first river point after the lakes: (0, 0); the second at (-400, 6) in 2 m steps
	o := 52 + 8*4 + 9*2 + 2*4
	if int16(le.Uint16(b[o+4:])) != -200 || int16(le.Uint16(b[o+6:])) != 3 {
		t.Errorf("river point % x", b[o:o+8])
	}
	for _, bad := range []struct {
		l []Lake
		r []River
	}{
		{[]Lake{{HeightM: -1, Pts: square(0, 0, 1, true), Tris: []int{0, 1, 2}}}, nil},
		{[]Lake{{HeightM: 1, Pts: []pt{{1e6, 0}, {0, 0}, {0, 1}}, Tris: []int{0, 1, 2}}}, nil},
		{nil, []River{{Pts: []pt{{0, 1e6}, {0, 0}}}}},
		{nil, []River{{Name: strings.Repeat("x", 300), Pts: []pt{{0, 0}, {1, 1}}}}},
		{[]Lake{{HeightM: 1, Pts: make([]pt, 70000)}}, nil},
		{nil, []River{{Pts: make([]pt, 70000)}}},
		{[]Lake{{HeightM: 1, Pts: square(0, 0, 1, true), Tris: []int{0, 1, 2}}, {HeightM: 1, Pts: []pt{{0, 0}, {0, -1e6}, {1, 1}}, Tris: []int{0, 1, 2}}}, nil},
	} {
		if _, err := EncodeWater(bad.l, bad.r); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	if _, err := EncodeWater(make([]Lake, 70000), nil); err == nil {
		t.Error("too many lakes")
	}
}

// NHD answers for the test grid: one lake with an island and a second part
// outside the grid, an unnamed pond too small to keep, and a river through
// the lake, out of the grid and back
func writeNHD(t *testing.T, dir string, g *Grid) {
	t.Helper()
	p := g.Proj()
	ll := func(x, y float64) [2]float64 { lat, lon := p.LatLon(x, y); return [2]float64{lon, lat} }
	ring := func(q []pt) [][2]float64 {
		var r [][2]float64
		for _, v := range append(q, q[0]) {
			r = append(r, ll(v.x, v.y))
		}
		return r
	}
	lakes := map[string]any{"features": []any{
		map[string]any{"attributes": map[string]any{"GNIS_NAME": "Test Lake", "AREASQKM": 0.25}, "geometry": map[string]any{"rings": [][][2]float64{ring(square(-250, -250, 500, false)), ring(square(-50, -50, 100, true)), ring(square(5000, 5000, 300, false))}}},
		map[string]any{"attributes": map[string]any{"GNIS_NAME": nil}, "geometry": map[string]any{"rings": [][][2]float64{ring(square(600, 600, 20, false))}}},
	}}
	rivers := map[string]any{"features": []any{
		map[string]any{"attributes": map[string]any{"gnis_name": "Test River", "ftype": 460}, "geometry": map[string]any{"paths": [][][2]float64{{ll(-900, 0), ll(-600, 10), ll(-300, 0), ll(150, 0), ll(300, 0), ll(600, 0), ll(900, 0), ll(5000, 0), ll(900, 300), ll(910, 305)}}}},
	}}
	for name, v := range map[string]any{"nhd-lakes.json": lakes, "nhd-rivers.json": rivers} {
		b, _ := json.Marshal(v)
		if err := os.WriteFile(filepath.Join(dir, name), b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestBuildWater(t *testing.T) {
	dir := t.TempDir()
	g := testGrid(t, 100, func(c, r int) bool { return c >= 8 && c <= 12 && r >= 8 && r <= 12 })
	gb, _ := g.Encode(1)
	gp := filepath.Join(dir, "wide.bin")
	os.WriteFile(gp, gb, 0o644)
	writeNHD(t, dir, g)
	var log bytes.Buffer
	o := DefaultWaterOptions()
	o.Src, o.Out, o.Grid, o.FineGrid, o.Log = dir, filepath.Join(dir, "water.bin"), gp, "", &log
	if err := BuildWater(o); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(o.Out)
	le := binary.LittleEndian
	// one lake (the outside part and the pond dropped), two river pieces (around the lake)
	if le.Uint16(b[6:]) != 1 || le.Uint16(b[8:]) != 2 {
		t.Errorf("lakes %d rivers %d\n%s", le.Uint16(b[6:]), le.Uint16(b[8:]), log.String())
	}
	if !strings.Contains(log.String(), `"Test Lake"`) || !strings.Contains(log.String(), "900 m") || !strings.Contains(log.String(), "fill 1.0000") {
		t.Errorf("log:\n%s", log.String())
	}
	lf, _ := readNHD(filepath.Join(dir, "nhd-lakes.json"))
	lk := buildLakes(lf, g, nil, 30)
	if len(lk) != 1 || math.Abs(lk[0].AreaM2-(250000-10000)) > 50 {
		t.Errorf("lake %+v", lk)
	}
	rf, _ := readNHD(filepath.Join(dir, "nhd-rivers.json"))
	rv := buildRivers(rf, g, lk, 30)
	for _, r := range rv {
		for _, q := range r.Pts {
			if math.Abs(q.x) < 250 && math.Abs(q.y) < 250 {
				t.Errorf("river point %v inside the lake", q)
			}
		}
	}
	// errors: a missing grid, fine grid, answer, or a broken answer
	for _, mod := range []func(*WaterOptions){
		func(o *WaterOptions) { o.Grid = filepath.Join(dir, "nope.bin") },
		func(o *WaterOptions) { o.FineGrid = filepath.Join(dir, "nope.bin") },
		func(o *WaterOptions) { o.Src = t.TempDir() },
		func(o *WaterOptions) { o.Out = filepath.Join(dir, "no", "such", "dir", "w.bin") },
	} {
		oo := o
		mod(&oo)
		if err := BuildWater(oo); err == nil {
			t.Error("accepted a bad option")
		}
	}
	only := t.TempDir()
	os.WriteFile(filepath.Join(only, "nhd-lakes.json"), []byte(`{"features":[]}`), 0o644)
	oo := o
	oo.Src = only
	if err := BuildWater(oo); err == nil {
		t.Error("missing rivers accepted")
	}
	os.WriteFile(filepath.Join(only, "nhd-rivers.json"), []byte(`{`), 0o644)
	if err := BuildWater(oo); err == nil {
		t.Error("broken rivers accepted")
	}
	if _, err := readGrid(filepath.Join(dir, "nhd-lakes.json")); err == nil {
		t.Error("JSON read as a grid")
	}
	if attr(map[string]any{"x": 1}, "GNIS_NAME") != nil {
		t.Error("attr")
	}
}

func TestWaterQueries(t *testing.T) {
	o := DefaultWaterOptions()
	qs := WaterQueries(o.Box, o.MinKm2, o.OffsetDeg)
	if len(qs) != 2 || qs[0].Name != "nhd-lakes.json" || qs[1].Name != "nhd-rivers.json" {
		t.Fatalf("%+v", qs)
	}
	l, _ := url.Parse(qs[0].URL)
	r, _ := url.Parse(qs[1].URL)
	if !strings.HasSuffix(l.Path, "/nhd/MapServer/12/query") || !strings.HasSuffix(r.Path, "/nhd/MapServer/6/query") {
		t.Errorf("paths %s %s", l.Path, r.Path)
	}
	if w := l.Query().Get("where"); w != "FTYPE IN (390,436) AND AREASQKM>=0.05" {
		t.Errorf("lakes where %q", w)
	}
	w := r.Query().Get("where")
	for _, n := range WaterRivers {
		if !strings.Contains(w, "'"+n+"'") {
			t.Errorf("rivers where lacks %s: %s", n, w)
		}
	}
	if !strings.HasPrefix(w, "FTYPE IN (460,558) AND ") || l.Query().Get("outSR") != "4326" || l.Query().Get("geometry") != "-122.4,43.7,-120.95,44.45" || l.Query().Get("maxAllowableOffset") != "0.0002" {
		t.Errorf("query %s", qs[0].URL)
	}
}

func TestFetchWater(t *testing.T) {
	answers := map[string]string{
		"/ok":      `{"features":[{"attributes":{}},{"attributes":{}}]}`,
		"/err":     `{"error":{"code":400,"message":"Invalid query"}}`,
		"/cut":     `{"exceededTransferLimit":true,"features":[{}]}`,
		"/empty":   `{"features":[]}`,
		"/notjson": `<html>`,
		"/teapot":  ``,
	}
	var agents []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		agents = append(agents, r.Header.Get("User-Agent"))
		if r.URL.Path == "/teapot" {
			w.WriteHeader(http.StatusTeapot)
			return
		}
		w.Write([]byte(answers[r.URL.Path]))
	}))
	defer srv.Close()
	dir := t.TempDir()
	var log bytes.Buffer
	when := time.Date(2026, 12, 27, 21, 0, 0, 0, time.UTC)
	if err := FetchWater(srv.Client(), []WaterQuery{{"a.json", srv.URL + "/ok"}, {"b.json", srv.URL + "/ok"}}, dir, when, &log); err != nil {
		t.Fatal(err)
	}
	var rec FetchRecord
	b, _ := os.ReadFile(filepath.Join(dir, "fetch.json"))
	if err := json.Unmarshal(b, &rec); err != nil || rec.Fetched != "2026-12-27" || rec.Licence != "USGS NHD, public domain" || len(rec.Files) != 2 || rec.Files[0].Features != 2 || len(rec.Files[0].SHA256) != 64 {
		t.Errorf("record %+v %v", rec, err)
	}
	if agents[0] != NHDUserAgent || !strings.Contains(NHDUserAgent, "github.com/etzelm/blog-in-golang") {
		t.Errorf("user agent %q", agents[0])
	}
	for _, p := range []string{"/err", "/cut", "/empty", "/notjson", "/teapot"} {
		if err := FetchWater(srv.Client(), []WaterQuery{{"x.json", srv.URL + p}}, t.TempDir(), when, &log); err == nil {
			t.Errorf("%s accepted", p)
		}
		if _, err := os.Stat(filepath.Join(dir, "x.json")); err == nil {
			t.Errorf("%s saved", p)
		}
	}
	if err := FetchWater(srv.Client(), []WaterQuery{{"x.json", "http://127.0.0.1:1/none"}}, t.TempDir(), when, &log); err == nil {
		t.Error("unreachable accepted")
	}
	if err := FetchWater(srv.Client(), []WaterQuery{{"x.json", "::bad"}}, t.TempDir(), when, &log); err == nil {
		t.Error("bad URL accepted")
	}
	file := filepath.Join(t.TempDir(), "f")
	os.WriteFile(file, nil, 0o644)
	if err := FetchWater(srv.Client(), nil, filepath.Join(file, "sub"), when, &log); err == nil {
		t.Error("directory under a file accepted")
	}
}
