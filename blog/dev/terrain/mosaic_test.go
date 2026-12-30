package terrain

import (
	"math"
	"testing"
)

func twoTiles() (*Mosaic, func(lat, lon float64) float64) {
	f := func(lat, lon float64) float64 { return 100 + 2*(lon+122) + 3*(lat-44) }
	// Tile B starts at column 8 of tile A, so columns 8 and 9 overlap.
	a := makeRaster(10, 6, -122, 44.006, 0.001, f)
	b := makeRaster(10, 6, -121.992, 44.006, 0.001, f)
	return &Mosaic{Tiles: []*Raster{a, b}}, f
}

func TestMosaicElev(t *testing.T) {
	m, f := twoTiles()
	for _, pt := range [][2]float64{{44.003, -121.9955}, {44.003, -121.9915}, {44.0011, -121.9905}} {
		got, ok := m.Elev(pt[0], pt[1])
		if !ok || math.Abs(got-f(pt[0], pt[1])) > 1e-3 {
			t.Fatalf("Elev(%v) = %v %v, want %v", pt, got, ok, f(pt[0], pt[1]))
		}
	}
	ex := &Mosaic{Tiles: []*Raster{makeRaster(4, 4, 0, 2, 0.5, func(a, b float64) float64 { return a + b })}}
	if v, ok := ex.Elev(0.25, 1.75); !ok || v != 2 { // exactly on the last pixel centre
		t.Fatalf("edge sample: %v %v", v, ok)
	}
	if _, ok := m.Elev(44.003, -122.5); ok {
		t.Fatal("point outside tiles reported covered")
	}
	if _, ok := m.Elev(50, -121.995); ok {
		t.Fatal("point north of tiles reported covered")
	}
	m.Tiles[0].Data[2*10+4] = float32(math.NaN())
	if _, ok := m.Elev(44.0035, -121.9955); ok {
		t.Fatal("nodata neighbour ignored")
	}
	tiny := &Mosaic{Tiles: []*Raster{makeRaster(1, 1, 0, 1, 1, func(a, b float64) float64 { return 1 })}}
	if _, ok := tiny.Elev(0.5, 0.5); ok {
		t.Fatal("1x1 raster cannot interpolate")
	}
}

func TestMosaicEachPixelDedup(t *testing.T) {
	m, f := twoTiles()
	n := 0
	seen := map[[2]int]bool{}
	m.EachPixel(43.9, 44.1, -122.1, -121.9, func(lat, lon, z float64) {
		n++
		key := [2]int{int(math.Round(lat * 1e6)), int(math.Round(lon * 1e6))}
		if seen[key] {
			t.Fatalf("pixel %v reported twice", key)
		}
		seen[key] = true
		if math.Abs(z-f(lat, lon)) > 1e-3 {
			t.Fatalf("value %v", z)
		}
	})
	if n != 18*6 {
		t.Fatalf("got %d pixels, want %d", n, 18*6)
	}
	n = 0
	m.EachPixel(44.0030, 44.0040, -121.9990, -121.9980, func(lat, lon, z float64) { n++ })
	if n != 1 {
		t.Fatalf("narrow window got %d pixels", n)
	}
}

func TestHighestWithin(t *testing.T) {
	p := Proj{Lon0: -121.5, Lat0: 44}
	apexLat, apexLon := 44.0005, -121.4995 // a pixel centre
	r := makeRaster(200, 200, -121.55, 44.05, 0.001, cone(p, apexLat, apexLon, 2000, 0.2, 0))
	m := &Mosaic{Tiles: []*Raster{r}}
	la, lo, z, ok := m.HighestWithin(44.002, -121.498, 250)
	if !ok || math.Abs(la-apexLat) > 1e-9 || math.Abs(lo-apexLon) > 1e-9 || z != 2000 {
		t.Fatalf("got %v %v %v %v", la, lo, z, ok)
	}
	if _, _, _, ok := m.HighestWithin(44.002, -121.498, 5); ok {
		t.Fatal("5 m radius should hold no pixel centre")
	}
}

func TestBoxContains(t *testing.T) {
	if !testBox.Contains(44.04, -121.55) || testBox.Contains(45, -121.55) {
		t.Fatal("Contains wrong")
	}
}
