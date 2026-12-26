package terrain

import (
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestResampleAtSharedCentre(t *testing.T) {
	m, p := planeMosaic(0.02, -0.01, 1000)
	c := Proj{Lon0: -121.62, Lat0: 44.07}
	g, err := ResampleAt(m, testBox, 200, c)
	if err != nil {
		t.Fatal(err)
	}
	if g.Lon0 != c.Lon0 || g.Lat0 != c.Lat0 {
		t.Fatalf("centre %v,%v", g.Lon0, g.Lat0)
	}
	for _, cr := range [][2]int{{0, 0}, {g.W - 1, g.H - 1}, {g.W / 2, g.H / 3}} {
		lat, lon := c.LatLon(g.X0M+float64(cr[0])*g.CellM, g.Y0M-float64(cr[1])*g.CellM)
		x, y := p.XY(lat, lon)
		if want := 1000 + 0.02*x - 0.01*y; math.Abs(g.At(cr[0], cr[1])-want) > 2 {
			t.Fatalf("cell %v: %v want %v", cr, g.At(cr[0], cr[1]), want)
		}
	}
	d, err := ResampleAt(m, testBox, 200, p)
	if err != nil {
		t.Fatal(err)
	}
	if d.X0M == g.X0M || d.W != g.W || d.H != g.H {
		t.Fatalf("origin should move with the centre: %v %v", d.X0M, g.X0M)
	}
}

func TestParseGridSpec(t *testing.T) {
	g, err := ParseGridSpec("wide:-122.4,43.7,-120.95,44.45:250")
	if err != nil || g.Name != "wide" || g.CellM != 250 || g.StepM != 0 ||
		g.Box != (Box{West: -122.4, South: 43.7, East: -120.95, North: 44.45}) {
		t.Fatalf("%+v %v", g, err)
	}
	g, err = ParseGridSpec("core-2:-121.92, 43.93,-121.58,44.21:75:2")
	if err != nil || g.StepM != 2 || g.CellM != 75 {
		t.Fatalf("%+v %v", g, err)
	}
	for _, bad := range []string{
		"", "wide", "wide:1,2,3,4", "a:1,2,3,4:5:6:7", "Wide:1,2,3,4:5", "main:1,2,3,4:5", "small:1,2,3,4:5",
		"w:1,2,3:5", "w:1,2,x,4:5", "w:3,2,1,4:5", "w:1,2,3,4:0", "w:1,2,3,4:x", "w:1,2,3,4:5:-1",
	} {
		if _, err := ParseGridSpec(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestRunExtraGridsSharedFrame(t *testing.T) {
	o := runWorld(t)
	c := Proj{Lon0: -121.57, Lat0: 44.03}
	o.Centre = &c
	o.Grids = []GridSpec{
		{Name: "wide", Box: Box{West: -121.60, East: -121.50, South: 44.00, North: 44.08}, CellM: 400},
		{Name: "core", Box: Box{West: -121.58, East: -121.53, South: 44.01, North: 44.06}, CellM: 100, StepM: 2},
	}
	if err := Run(o); err != nil {
		t.Fatal(err)
	}
	read := func(n string) *Grid {
		b, err := os.ReadFile(filepath.Join(o.OutDir, n))
		if err != nil {
			t.Fatal(err)
		}
		g, err := Decode(b)
		if err != nil {
			t.Fatal(err)
		}
		return g
	}
	main, wide, core := read("terrain-main.bin"), read("terrain-wide.bin"), read("terrain-core.bin")
	for _, g := range []*Grid{main, wide, core} {
		if g.Lon0 != c.Lon0 || g.Lat0 != c.Lat0 {
			t.Fatalf("centre %v,%v", g.Lon0, g.Lat0)
		}
	}
	if wide.CellM != 400 || core.CellM != 100 || core.StepM != 2 || main.StepM != 1 {
		t.Fatalf("cells %v %v steps %v %v", wide.CellM, core.CellM, core.StepM, main.StepM)
	}
	// Cell (0,0) must sit at the NW corner of its own box in the shared frame.
	for _, tc := range []struct {
		g   *Grid
		box Box
	}{{wide, o.Grids[0].Box}, {core, o.Grids[1].Box}, {main, o.Box}} {
		lat, lon := c.LatLon(tc.g.X0M, tc.g.Y0M)
		if math.Abs(lat-tc.box.North) > 1e-4 || math.Abs(lon-tc.box.West) > 1e-4 {
			t.Fatalf("NW cell at %v,%v want %v,%v", lat, lon, tc.box.North, tc.box.West)
		}
	}
	if !strings.Contains(o.Log.(interface{ String() string }).String(), "terrain-core.bin") {
		t.Fatal("extra grid size not logged")
	}
}

func TestRunExtraGridsExtraTiles(t *testing.T) {
	o := runWorld(t)
	dir := filepath.Dir(o.GNISPath)
	f := cone(Proj{Lon0: -121.55, Lat0: 44.04}, 44.02025, -121.56975, 1500, 0.12, 800)
	extra := filepath.Join(dir, "USGS_1_extra.tif")
	if err := os.WriteFile(extra, rasterTIFF(makeRaster(300, 280, -121.75, 44.12, 0.0005, f), 1, 1), 0o644); err != nil {
		t.Fatal(err)
	}
	o.GridDEMs = []string{extra}
	o.Grids = []GridSpec{{Name: "west", Box: Box{West: -121.72, East: -121.55, South: 44.0, North: 44.08}, CellM: 300}}
	if err := Run(o); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(o.OutDir, "terrain-west.bin")); err != nil {
		t.Fatal(err)
	}
	// Without the extra tile the same grid is not covered.
	o = runWorld(t)
	o.Grids = []GridSpec{{Name: "west", Box: Box{West: -121.72, East: -121.55, South: 44.0, North: 44.08}, CellM: 300}}
	if err := Run(o); err == nil {
		t.Fatal("expected an uncovered cell error")
	}
}

func TestRunUncoveredCornerError(t *testing.T) {
	o := runWorld(t)
	o.Grids = []GridSpec{{Name: "huge", Box: Box{West: -121.60, East: -120.50, South: 44.00, North: 44.08}, CellM: 500}}
	err := Run(o)
	if err == nil || !strings.Contains(err.Error(), "grid huge") || !strings.Contains(err.Error(), "no elevation data") ||
		!strings.Contains(err.Error(), "corner") {
		t.Fatalf("error %v", err)
	}
	for _, tc := range []struct {
		c, r int
		want string
	}{{0, 0, "NW"}, {9, 0, "NE"}, {0, 9, "SW"}, {9, 9, "SE"}} {
		if got := cornerName(tc.c, tc.r, 10, 10); got != tc.want {
			t.Errorf("%d,%d: %s", tc.c, tc.r, got)
		}
	}
}

func TestRunExtraGridErrors(t *testing.T) {
	o := runWorld(t)
	o.Grids = []GridSpec{{Name: "bad", Box: testBox, CellM: 0}}
	if err := Run(o); err == nil {
		t.Fatal("zero cell accepted")
	}
	o = runWorld(t)
	o.Grids = []GridSpec{{Name: "x", Box: testBox, CellM: 300}}
	o.GridDEMs = []string{filepath.Join(o.OutDir, "none.tif")}
	if err := Run(o); err == nil {
		t.Fatal("missing extra tile accepted")
	}
	o = runWorld(t)
	o.Grids = []GridSpec{{Name: "x", Box: testBox, CellM: 300}}
	o.StepM = 1e-9
	if err := Run(o); err == nil {
		t.Fatal("bad step accepted")
	}
	o = runWorld(t)
	o.Grids = []GridSpec{{Name: "x", Box: testBox, CellM: 300}}
	os.MkdirAll(filepath.Join(o.OutDir, "terrain-x.bin"), 0o755)
	if err := Run(o); err == nil {
		t.Fatal("blocked output accepted")
	}
}
