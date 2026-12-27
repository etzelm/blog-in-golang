package terrain

import (
	"math"
	"os"
	"strings"
	"testing"
)

func sampleFeatures(t *testing.T) []Feature {
	t.Helper()
	f, err := os.Open("testdata/gnis_sample.txt")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	fs, err := ParseGNIS(f)
	if err != nil {
		t.Fatal(err)
	}
	return fs
}

func TestParseGNIS(t *testing.T) {
	fs := sampleFeatures(t)
	if len(fs) != 6 { // the row without coordinates is skipped
		t.Fatalf("got %d features", len(fs))
	}
	f := fs[0]
	if f.ID != "1" || f.Name != "Test Peak" || f.Class != "Summit" || f.State != "Oregon" || f.County != "Deschutes" || f.Lat != 44.02 || f.Lon != -121.57 {
		t.Fatalf("bad first feature %+v", f)
	}
}

func TestParseGNISErrors(t *testing.T) {
	hdr := "feature_id|feature_name|feature_class|state_name|county_name|prim_lat_dec|prim_long_dec\n"
	tests := map[string]string{
		"empty":    "",
		"noColumn": "feature_id|feature_name\n1|a\n",
		"shortRow": hdr + "1|a|b\n",
		"badLat":   hdr + "1|a|Summit|Oregon|X|north|-121.5\n",
		"badLon":   hdr + "1|a|Summit|Oregon|X|44.0|west\n",
		"longLine": hdr + "1|" + strings.Repeat("x", 2<<20) + "|b|c|d|1|2\n",
	}
	for name, in := range tests {
		if _, err := ParseGNIS(strings.NewReader(in)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if fs, err := ParseGNIS(strings.NewReader(hdr + "1|a|Summit|Oregon|X|44.0|-121.5\n")); err != nil || len(fs) != 1 {
		t.Fatalf("minimal file: %v %v", fs, err)
	}
}

func TestSelect(t *testing.T) {
	fs := sampleFeatures(t)
	f, err := Select(fs, "Test Peak", "Summit", testBox)
	if err != nil || f.ID != "1" {
		t.Fatalf("got %+v %v", f, err)
	}
	if _, err := Select(fs, "Nope", "Summit", testBox); err == nil || !strings.Contains(err.Error(), "no GNIS") {
		t.Fatalf("missing: %v", err)
	}
	if _, err := Select(fs, "Twin", "Summit", testBox); err == nil || !strings.Contains(err.Error(), "2 GNIS") {
		t.Fatalf("duplicate: %v", err)
	}
}

func peakWorld() (*Mosaic, Proj, float64, float64) {
	p := Proj{Lon0: -121.55, Lat0: 44.04}
	apexLat, apexLon := 44.02025, -121.56975 // pixel centre near the Test Peak GNIS point
	r := makeRaster(300, 200, -121.65, 44.12, 0.0005, cone(p, apexLat, apexLon, 2000.4, 0.15, 500))
	return &Mosaic{Tiles: []*Raster{r}}, p, apexLat, apexLon
}

func TestBuildPeaks(t *testing.T) {
	m, p, apexLat, apexLon := peakWorld()
	fs := sampleFeatures(t)
	specs := []PeakSpec{{"Test Peak", "Summit", "summit"}, {"Test Town", "Populated Place", "place"}, {"Northern Knob", "Summit", "summit"}}
	peaks, err := BuildPeaks(m, fs, specs, testBox, p, 250)
	if err != nil {
		t.Fatal(err)
	}
	if len(peaks) != 3 || peaks[0].Name != "Northern Knob" || peaks[1].Name != "Test Town" || peaks[2].Name != "Test Peak" {
		t.Fatalf("order %+v", peaks)
	}
	tp := peaks[2]
	if math.Abs(tp.Lat-apexLat) > 1e-6 || math.Abs(tp.Lon-apexLon) > 1e-6 {
		t.Fatalf("summit at %v,%v want %v,%v", tp.Lat, tp.Lon, apexLat, apexLon)
	}
	if tp.ElevM != 2000.4 || tp.ElevFt != int(math.Round(2000.4/0.3048)) || tp.ID != "1" || tp.Kind != "summit" {
		t.Fatalf("summit %+v", tp)
	}
	x, y := p.XY(apexLat, apexLon)
	if math.Abs(tp.X-x) > 0.1 || math.Abs(tp.Y-y) > 0.1 {
		t.Fatalf("xy %v %v want %v %v", tp.X, tp.Y, x, y)
	}
	town := peaks[1]
	if town.Lat != 44.05 || town.Lon != -121.52 || town.GNISLat != 44.05 {
		t.Fatalf("place must keep the GNIS point: %+v", town)
	}
	want, _ := m.Elev(44.05, -121.52)
	if math.Abs(town.ElevM-round(want, 1)) > 1e-9 {
		t.Fatalf("place elevation %v want %v", town.ElevM, want)
	}
}

func TestBuildPeaksErrors(t *testing.T) {
	m, p, _, _ := peakWorld()
	fs := sampleFeatures(t)
	one := func(s PeakSpec) error { _, err := BuildPeaks(m, fs, []PeakSpec{s}, testBox, p, 250); return err }
	if err := one(PeakSpec{"Missing", "Summit", "summit"}); err == nil {
		t.Fatal("missing feature accepted")
	}
	if err := one(PeakSpec{"Test Peak", "Summit", "volcano"}); err == nil || !strings.Contains(err.Error(), "kind") {
		t.Fatalf("kind: %v", err)
	}
	empty := &Mosaic{Tiles: []*Raster{makeRaster(2, 2, 10, 10, 0.001, func(a, b float64) float64 { return 1 })}}
	if _, err := BuildPeaks(empty, fs, []PeakSpec{{"Test Peak", "Summit", "summit"}}, testBox, p, 250); err == nil || !strings.Contains(err.Error(), "no DEM pixel") {
		t.Fatalf("summit outside DEM: %v", err)
	}
	if _, err := BuildPeaks(empty, fs, []PeakSpec{{"Test Town", "Populated Place", "place"}}, testBox, p, 250); err == nil || !strings.Contains(err.Error(), "no DEM elevation") {
		t.Fatalf("place outside DEM: %v", err)
	}
}
