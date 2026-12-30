package terrain

import (
	"encoding/binary"
	"math"
	"strings"
	"testing"
)

var testBox = Box{West: -121.60, East: -121.50, South: 44.00, North: 44.08}

func planeMosaic(a, b, c float64) (*Mosaic, Proj) {
	p := Proj{Lon0: (testBox.West + testBox.East) / 2, Lat0: (testBox.South + testBox.North) / 2}
	f := func(lat, lon float64) float64 {
		x, y := p.XY(lat, lon)
		return c + a*x + b*y
	}
	r := makeRaster(400, 330, testBox.West-0.02, testBox.North+0.02, 0.0003, f)
	return &Mosaic{Tiles: []*Raster{r}}, p
}

func TestProjRoundTrip(t *testing.T) {
	p := Proj{Lon0: -121.6, Lat0: 44.07}
	x, y := p.XY(44.1, -121.5)
	lat, lon := p.LatLon(x, y)
	if math.Abs(lat-44.1) > 1e-12 || math.Abs(lon+121.5) > 1e-12 {
		t.Fatalf("round trip %v %v", lat, lon)
	}
	if x0, y0 := p.XY(44.07, -121.6); x0 != 0 || y0 != 0 {
		t.Fatalf("centre maps to %v %v", x0, y0)
	}
	// 0.01 degree of latitude is about 1112 m on the 6371008.8 m sphere.
	if _, dy := p.XY(44.08, -121.6); math.Abs(dy-1111.95) > 0.1 {
		t.Fatalf("dy = %v", dy)
	}
}

func TestResamplePlane(t *testing.T) {
	m, p := planeMosaic(0.02, -0.01, 1500)
	g, err := Resample(m, testBox, 300)
	if err != nil {
		t.Fatal(err)
	}
	x0, _ := p.XY(p.Lat0, testBox.West)
	x1, _ := p.XY(p.Lat0, testBox.East)
	_, ytop := p.XY(testBox.North, p.Lon0)
	_, ybot := p.XY(testBox.South, p.Lon0)
	if wantW, wantH := int((x1-x0)/300)+1, int((ytop-ybot)/300)+1; g.W != wantW || g.H != wantH {
		t.Fatalf("size %dx%d, want %dx%d", g.W, g.H, wantW, wantH)
	}
	if g.Lon0 != p.Lon0 || g.Lat0 != p.Lat0 || math.Abs(g.X0M-x0) > 1e-9 || math.Abs(g.Y0M-ytop) > 1e-9 {
		t.Fatalf("grid origin %+v", g)
	}
	var worst float64
	for r := 0; r < g.H; r++ {
		for c := 0; c < g.W; c++ {
			x, y := g.X0M+float64(c)*g.CellM, g.Y0M-float64(r)*g.CellM
			want := 1500 + 0.02*x - 0.01*y
			worst = math.Max(worst, math.Abs(g.At(c, r)-want))
		}
	}
	if worst > 1.0 {
		t.Fatalf("worst plane error %.3f m", worst)
	}
	if g.Proj() != p {
		t.Fatal("Proj mismatch")
	}
}

func TestResampleBilinearFallback(t *testing.T) {
	// Pixels (about 330 m) are bigger than 100 m cells, so most cells hold no pixel centre.
	p := Proj{Lon0: -121.55, Lat0: 44.04}
	f := func(lat, lon float64) float64 {
		x, y := p.XY(lat, lon)
		return 1000 + 0.02*x + 0.01*y
	}
	r := makeRaster(100, 80, -121.62, 44.12, 0.003, f)
	m := &Mosaic{Tiles: []*Raster{r}}
	r_ := func(m *Mosaic, a, b float64) (float64, bool) { return m.Elev(a, b) }
	g, err := Resample(m, testBox, 100)
	if err != nil {
		t.Fatal(err)
	}
	exact := 0
	for r := 0; r < g.H; r++ {
		for c := 0; c < g.W; c++ {
			x, y := g.X0M+float64(c)*g.CellM, g.Y0M-float64(r)*g.CellM
			lat, lon := g.Proj().LatLon(x, y)
			if v, ok := r_(m, lat, lon); ok && float32(v) == g.Z[r*g.W+c] {
				exact++
			}
		}
	}
	if exact < g.W*g.H*6/10 {
		t.Fatalf("only %d of %d cells came from the bilinear fallback", exact, g.W*g.H)
	}
}

func TestResampleErrors(t *testing.T) {
	m, _ := planeMosaic(0, 0, 1000)
	if _, err := Resample(m, Box{West: 1, East: 0, South: 0, North: 1}, 100); err == nil {
		t.Fatal("empty box accepted")
	}
	if _, err := Resample(m, testBox, 0); err == nil {
		t.Fatal("zero cell accepted")
	}
	if _, err := Resample(m, testBox, 0.01); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("huge grid: %v", err)
	}
	far := Box{West: -100, East: -99.9, South: 10, North: 10.1}
	if _, err := Resample(m, far, 500); err == nil || !strings.Contains(err.Error(), "no elevation") {
		t.Fatalf("uncovered box: %v", err)
	}
}

func TestEncodeDecode(t *testing.T) {
	m, _ := planeMosaic(0.05, -0.03, 1500)
	g, err := Resample(m, testBox, 300)
	if err != nil {
		t.Fatal(err)
	}
	b, err := g.Encode(1)
	if err != nil {
		t.Fatal(err)
	}
	if HeaderSize != 56 || len(b) != 56+2*g.W*g.H {
		t.Fatalf("size %d for %dx%d", len(b), g.W, g.H)
	}
	le := binary.LittleEndian
	lo, hi := g.Range()
	checks := []struct {
		name      string
		got, want float64
	}{
		{"version", float64(le.Uint16(b[4:])), 2},
		{"W", float64(le.Uint16(b[6:])), float64(g.W)},
		{"H", float64(le.Uint16(b[8:])), float64(g.H)},
		{"reserved", float64(le.Uint16(b[10:])), 0},
		{"cell", float64(math.Float32frombits(le.Uint32(b[12:]))), 300},
		{"min", float64(math.Float32frombits(le.Uint32(b[16:]))), math.Floor(lo)},
		{"step", float64(math.Float32frombits(le.Uint32(b[20:]))), 1},
		{"max", float64(math.Float32frombits(le.Uint32(b[24:]))), math.Ceil(hi)},
		{"pad", float64(le.Uint32(b[28:])), 0},
		{"lon0", math.Float64frombits(le.Uint64(b[32:])), g.Lon0},
		{"lat0", math.Float64frombits(le.Uint64(b[40:])), g.Lat0},
		{"x0", float64(math.Float32frombits(le.Uint32(b[48:]))), float64(float32(g.X0M))},
		{"y0", float64(math.Float32frombits(le.Uint32(b[52:]))), float64(float32(g.Y0M))},
	}
	if string(b[:4]) != "TRN1" {
		t.Fatal("bad magic")
	}
	for _, c := range checks {
		if c.got != c.want {
			t.Errorf("%s = %v, want %v", c.name, c.got, c.want)
		}
	}
	d, err := Decode(b)
	if err != nil {
		t.Fatal(err)
	}
	if d.W != g.W || d.H != g.H || d.CellM != 300 || d.StepM != 1 || d.Lon0 != g.Lon0 {
		t.Fatalf("decoded header %+v", d)
	}
	for i := range g.Z {
		if math.Abs(float64(d.Z[i]-g.Z[i])) > 0.5+1e-3 {
			t.Fatalf("cell %d: %v vs %v", i, d.Z[i], g.Z[i])
		}
	}
}

func TestEncodeWrapAround(t *testing.T) {
	// A jump of 50000 steps does not fit in an int16 delta; decoding must wrap back.
	g := &Grid{W: 3, H: 2, CellM: 1, Z: []float32{0, 50000, 0, 50000, 0, 50000}}
	b, err := g.Encode(1)
	if err != nil {
		t.Fatal(err)
	}
	d, err := Decode(b)
	if err != nil {
		t.Fatal(err)
	}
	for i, v := range g.Z {
		if d.Z[i] != v {
			t.Fatalf("cell %d: %v want %v", i, d.Z[i], v)
		}
	}
}

func TestEncodeDecodeErrors(t *testing.T) {
	g := &Grid{W: 2, H: 1, CellM: 1, Z: []float32{0, 70000}}
	if _, err := g.Encode(1); err == nil || !strings.Contains(err.Error(), "16 bits") {
		t.Fatalf("range: %v", err)
	}
	if _, err := g.Encode(0); err == nil {
		t.Fatal("zero step accepted")
	}
	if _, err := g.Encode(2); err != nil {
		t.Fatalf("step 2 should fit: %v", err)
	}
	ok, _ := (&Grid{W: 1, H: 1, CellM: 1, Z: []float32{5}}).Encode(1)
	if _, err := Decode(ok[:10]); err == nil {
		t.Fatal("short input accepted")
	}
	bad := append([]byte(nil), ok...)
	bad[0] = 'X'
	if _, err := Decode(bad); err == nil {
		t.Fatal("bad magic accepted")
	}
	bad = append([]byte(nil), ok...)
	bad[4] = 1
	if _, err := Decode(bad); err == nil || !strings.Contains(err.Error(), "version") {
		t.Fatalf("version: %v", err)
	}
	if _, err := Decode(ok[:len(ok)-1]); err == nil || !strings.Contains(err.Error(), "does not match") {
		t.Fatalf("size: %v", err)
	}
}
