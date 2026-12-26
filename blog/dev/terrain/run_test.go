package terrain

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// runWorld writes two overlapping LZW/predictor-3 tiles, a GNIS file and returns options for a small box.
func runWorld(t *testing.T) Options {
	t.Helper()
	dir := t.TempDir()
	p := Proj{Lon0: -121.55, Lat0: 44.04}
	f := cone(p, 44.02025, -121.56975, 1500, 0.12, 800)
	a := makeRaster(160, 280, -121.62, 44.12, 0.0005, f)
	b := makeRaster(160, 280, -121.55, 44.12, 0.0005, f)
	var paths []string
	for i, r := range []*Raster{a, b} {
		path := filepath.Join(dir, []string{"USGS_1_n45w122.tif", "other.tif"}[i])
		if err := os.WriteFile(path, rasterTIFF(r, 5, 3), 0o644); err != nil {
			t.Fatal(err)
		}
		paths = append(paths, path)
	}
	gnis := filepath.Join(dir, "DomesticNames_OR.txt")
	data, err := os.ReadFile("testdata/gnis_sample.txt")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(gnis, data, 0o644); err != nil {
		t.Fatal(err)
	}
	o := DefaultOptions()
	o.DEMPaths, o.GNISPath, o.OutDir = paths, gnis, filepath.Join(dir, "out")
	o.Box = testBox
	o.ContourBox = Box{West: -121.58, East: -121.52, South: 44.01, North: 44.07}
	o.Specs = []PeakSpec{{"Test Peak", "Summit", "summit"}, {"Test Town", "Populated Place", "place"}}
	o.Observer = "Test Town"
	o.AzFrom, o.AzTo, o.AzStep = 250, 290, 5
	o.MaxDistM, o.RayStepM = 6000, 60
	o.Log = &bytes.Buffer{}
	return o
}

func TestRunEndToEnd(t *testing.T) {
	o := runWorld(t)
	if err := Run(o); err != nil {
		t.Fatal(err)
	}
	out := func(n string) []byte {
		b, err := os.ReadFile(filepath.Join(o.OutDir, n))
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	for _, n := range []string{"terrain-main.bin", "terrain-small.bin"} {
		g, err := Decode(out(n))
		if err != nil {
			t.Fatal(err)
		}
		lo, hi := g.Range()
		if lo < 799 || hi < 1400 || hi > 1501 {
			t.Fatalf("%s range %v..%v", n, lo, hi)
		}
	}
	main, _ := Decode(out("terrain-main.bin"))
	small, _ := Decode(out("terrain-small.bin"))
	if main.CellM != 150 || small.CellM != 300 || main.W <= small.W {
		t.Fatalf("cells %v %v widths %d %d", main.CellM, small.CellM, main.W, small.W)
	}

	var pf PeaksFile
	if err := json.Unmarshal(out("peaks.json"), &pf); err != nil {
		t.Fatal(err)
	}
	if len(pf.Peaks) != 2 || pf.Peaks[0].Name != "Test Town" || pf.Peaks[1].Name != "Test Peak" {
		t.Fatalf("peaks %+v", pf.Peaks)
	}
	if pf.Peaks[1].ElevM < 1499 || pf.Peaks[1].ElevM > 1500 {
		t.Fatalf("summit elevation %v", pf.Peaks[1].ElevM)
	}
	if len(pf.Source.Tiles) != 2 || len(pf.Source.Tiles[0].SHA256) != 64 || pf.Source.Tiles[0].LastModified != "2026-02-02" ||
		!strings.HasSuffix(pf.Source.Tiles[0].URL, "/n45w122/USGS_1_n45w122.tif") || pf.Source.Tiles[1].URL != "" {
		t.Fatalf("source %+v", pf.Source.Tiles)
	}
	if len(pf.Source.NamesSHA) != 64 || pf.Source.Downloaded != "2026-12-26" || len(pf.Source.Methods) == 0 {
		t.Fatalf("source %+v", pf.Source)
	}
	if pf.Projection.Lon0 != main.Lon0 || pf.Projection.Box != testBox {
		t.Fatalf("projection %+v", pf.Projection)
	}

	var sk SkylineFile
	if err := json.Unmarshal(out("skyline.json"), &sk); err != nil {
		t.Fatal(err)
	}
	if sk.AzFrom != 250 || sk.AzTo != 290 || sk.Step != 5 || len(sk.AnglesDeg) != 9 {
		t.Fatalf("skyline %+v", sk)
	}
	if s := string(out("skyline.svg")); !strings.Contains(s, "non-scaling-stroke") || len(s) > 12*1024 {
		t.Fatal("bad skyline.svg")
	}
	if s := string(out("contours.svg")); !strings.Contains(s, "<path") || len(s) > 40000 {
		t.Fatal("bad contours.svg")
	}
	if !strings.Contains(o.Log.(*bytes.Buffer).String(), "terrain-main.bin") {
		t.Fatal("sizes were not logged")
	}
}

func TestRunErrors(t *testing.T) {
	tests := map[string]func(o *Options){
		"noDEM":          func(o *Options) { o.DEMPaths = nil },
		"missingDEM":     func(o *Options) { o.DEMPaths = []string{filepath.Join(filepath.Dir(o.GNISPath), "none.tif")} },
		"badDEM":         func(o *Options) { o.DEMPaths = []string{o.GNISPath} },
		"missingGNIS":    func(o *Options) { o.GNISPath = filepath.Join(filepath.Dir(o.GNISPath), "none.txt") },
		"badGNIS":        func(o *Options) { os.WriteFile(o.GNISPath, []byte("a|b\n"), 0o644) },
		"emptyBox":       func(o *Options) { o.Box = Box{West: 1, East: 0} },
		"badStep":        func(o *Options) { o.StepM = 0 },
		"unknownPeak":    func(o *Options) { o.Specs = []PeakSpec{{"Nope", "Summit", "summit"}} },
		"noObserver":     func(o *Options) { o.Observer = "Nobody" },
		"badSkyline":     func(o *Options) { o.AzStep = 0 },
		"skylineSize":    func(o *Options) { o.SkylineMaxBytes = 10 },
		"contourWindow":  func(o *Options) { o.ContourBox = Box{West: -130, East: -129, South: 44, North: 45} },
		"contourSize":    func(o *Options) { o.ContourMaxBytes = 10 },
		"outDirIsFile":   func(o *Options) { os.WriteFile(o.OutDir, nil, 0o644) },
		"outputBlocked":  func(o *Options) { os.MkdirAll(filepath.Join(o.OutDir, "terrain-main.bin"), 0o755) },
		"peaksBlocked":   func(o *Options) { os.MkdirAll(filepath.Join(o.OutDir, "peaks.json"), 0o755) },
		"skylineBlocked": func(o *Options) { os.MkdirAll(filepath.Join(o.OutDir, "skyline.json"), 0o755) },
		"svgBlocked":     func(o *Options) { os.MkdirAll(filepath.Join(o.OutDir, "skyline.svg"), 0o755) },
	}
	for name, mod := range tests {
		t.Run(name, func(t *testing.T) {
			o := runWorld(t)
			mod(&o)
			if err := Run(o); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}

func TestParseDEMList(t *testing.T) {
	got := ParseDEMList(" a.tif, ,b.tif,")
	if len(got) != 2 || got[0] != "a.tif" || got[1] != "b.tif" || len(ParseDEMList("")) != 0 {
		t.Fatalf("%q", got)
	}
}
