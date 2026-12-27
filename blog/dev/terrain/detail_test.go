package terrain

import (
	"bytes"
	"encoding/json"
	"image"
	"image/jpeg"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var detailBox = Box{West: -121.58, East: -121.53, South: 44.01, North: 44.06}

// detailCore returns a decoded core grid over detailBox from a function.
func detailCore(t *testing.T, f func(lat, lon float64) float64) (*Mosaic, *Grid) {
	t.Helper()
	p := Proj{Lon0: -121.55, Lat0: 44.035}
	m := &Mosaic{Tiles: []*Raster{makeRaster(900, 700, -121.64, 44.10, 0.0002, f)}}
	g, err := ResampleAt(m, detailBox, 100, p)
	if err != nil {
		t.Fatal(err)
	}
	b, err := g.Encode(1)
	if err != nil {
		t.Fatal(err)
	}
	g, err = Decode(b)
	if err != nil {
		t.Fatal(err)
	}
	return m, g
}

func smallParams() DetailParams { return DetailParams{Factor: 2, Vexag: 1.25, Dirs: 8, RadiusM: 600} }

func TestBuildDetailGeometryAndAxes(t *testing.T) {
	p := Proj{Lon0: -121.55, Lat0: 44.035}
	apex := cone(p, 44.035, -121.555, 1500, 0.3, 800)
	m, g := detailCore(t, apex)
	d, err := BuildDetail(m, g, smallParams())
	if err != nil {
		t.Fatal(err)
	}
	if d.W != (g.W-1)*2 || d.H != (g.H-1)*2 || d.CellM != 50 || d.X0M != g.X0M || d.Y0M != g.Y0M || d.Vexag != 1.25 {
		t.Fatalf("maps %dx%d cell %v", d.W, d.H, d.CellM)
	}
	if len(d.DE) != d.W*d.H || len(d.AO) != d.W*d.H {
		t.Fatal("array sizes")
	}
	// The apex is at x about 0.005 degrees = 400 m east of the centre; texels
	// west of it climb to the east (positive east slope), texels north of it
	// fall to the north (negative north slope). The mesh sees the same sign.
	ax, ay := p.XY(44.035, -121.555)
	col := int((ax - 600 - d.X0M) / d.CellM)
	row := int((d.Y0M - ay) / d.CellM)
	i := row*d.W + col
	if d.SE[i] < 0.1 || d.DE[i] > 0.2 || d.DE[i] < -0.2 {
		t.Fatalf("east slopes mesh %v residual %v", d.SE[i], d.DE[i])
	}
	row = int((d.Y0M - ay - 600) / d.CellM)
	i = row*d.W + int((ax-d.X0M)/d.CellM)
	if d.SN[i] > -0.1 {
		t.Fatalf("north of the apex the mesh slope should fall northward, got %v", d.SN[i])
	}
	// Open ground: nothing rises above the horizon at the apex, so full sky view.
	i = int((d.Y0M-ay)/d.CellM)*d.W + int((ax-d.X0M)/d.CellM)
	if d.AO[i] < 0.99 {
		t.Fatalf("apex sky view %v", d.AO[i])
	}
}

func TestBuildDetailSkyViewInBowl(t *testing.T) {
	p := Proj{Lon0: -121.55, Lat0: 44.035}
	pit := func(lat, lon float64) float64 {
		x, y := p.XY(lat, lon)
		return math.Min(1500, 800+0.5*math.Hypot(x, y))
	}
	m, g := detailCore(t, pit)
	d, err := BuildDetail(m, g, smallParams())
	if err != nil {
		t.Fatal(err)
	}
	cx, cy := p.XY(44.035, -121.55) // the bottom of the pit
	mid := int((d.Y0M-cy)/d.CellM)*d.W + int((cx-d.X0M)/d.CellM)
	edge := (d.H / 2 * d.W) + 3
	if !(d.AO[mid] < 0.8 && d.AO[edge] > 0.97) {
		t.Fatalf("sky view middle %v edge %v", d.AO[mid], d.AO[edge])
	}
	for _, v := range d.AO {
		if v < 0 || v > 1 {
			t.Fatalf("sky view %v outside 0..1", v)
		}
	}
	h := d.Half()
	if h.W != d.W/2 || h.H != d.H/2 || h.CellM != 2*d.CellM || len(h.AO) != h.W*h.H || h.Vexag != d.Vexag {
		t.Fatalf("half %dx%d", h.W, h.H)
	}
	want := (d.AO[0] + d.AO[1] + d.AO[d.W] + d.AO[d.W+1]) / 4
	if h.AO[0] != want {
		t.Fatalf("half[0] %v want %v", h.AO[0], want)
	}
}

func TestBuildDetailErrors(t *testing.T) {
	flat := func(lat, lon float64) float64 { return 900 }
	m, g := detailCore(t, flat)
	for name, p := range map[string]DetailParams{
		"factor": {Factor: 0, Vexag: 1, Dirs: 8, RadiusM: 100},
		"dirs":   {Factor: 1, Vexag: 1, Dirs: 2, RadiusM: 100},
		"vexag":  {Factor: 1, Vexag: 0, Dirs: 8, RadiusM: 100},
		"radius": {Factor: 1, Vexag: 1, Dirs: 8, RadiusM: 0},
	} {
		if _, err := BuildDetail(m, g, p); err == nil {
			t.Fatalf("%s: expected an error", name)
		}
	}
	if _, err := BuildDetail(m, &Grid{W: 1, H: 5, CellM: 100}, smallParams()); err == nil {
		t.Fatal("expected an error for a one column grid")
	}
	// the fine DEM must reach the horizon radius around the extent
	small := &Mosaic{Tiles: []*Raster{makeRaster(300, 300, -121.575, 44.055, 0.0002, flat)}}
	if _, err := BuildDetail(small, g, smallParams()); err == nil || !strings.Contains(err.Error(), "no fine elevation") {
		t.Fatalf("err %v", err)
	}
}

func TestPack8RoundTrip(t *testing.T) {
	d := &DetailMaps{W: 2, H: 2,
		DE: []float32{0, 0.3, -0.6, 5}, DN: []float32{-0.3, 0, 0.6, -5},
		AO: []float32{1, 0.5, 0, 2}}
	img := d.Pack8(0.6)
	if img.Bounds().Dx() != 2 || img.Pix[3] != 255 {
		t.Fatal("not an opaque 2x2 image")
	}
	c := img.NRGBAAt(0, 0)
	if c.R != 128 || c.B != 255 {
		t.Fatalf("zero residual and open sky packed as %v", c)
	}
	de, dn, ao := Unpack8(img.NRGBAAt(1, 0), 0.6)
	if math.Abs(de-0.3) > 0.003 || dn != 0.6*(128-128)/127 || math.Abs(ao-0.5) > 0.003 {
		t.Fatalf("round trip %v %v %v", de, dn, ao)
	}
	de, dn, _ = Unpack8(img.NRGBAAt(0, 1), 0.6)
	if math.Abs(de+0.6*127/127) > 1e-9 || math.Abs(dn-0.6) > 1e-9 {
		t.Fatalf("clamp %v %v", de, dn)
	}
	de, dn, ao = Unpack8(img.NRGBAAt(1, 1), 0.6)
	if de < 0.59 || dn > -0.59 || ao != 1 {
		t.Fatalf("saturation %v %v %v", de, dn, ao)
	}
}

func TestAngleErrDeg(t *testing.T) {
	if e := AngleErrDeg(0.2, 0.1, 0.05, 0.05, 0.05, 0.05); e != 0 {
		t.Fatalf("same normals differ by %v", e)
	}
	// flat versus a 45 degree east-facing slope
	if e := AngleErrDeg(0, 0, 0, 0, 1, 0); math.Abs(e-45) > 1e-9 {
		t.Fatalf("got %v", e)
	}
}

func TestResidualP995(t *testing.T) {
	d := &DetailMaps{DE: make([]float32, 1000), DN: make([]float32, 1000)}
	for i := range d.DE {
		d.DE[i] = 0.1
	}
	d.DE[0], d.DE[1], d.DE[2], d.DE[3], d.DE[4], d.DE[5], d.DE[6], d.DE[7], d.DE[8], d.DE[9], d.DE[10], d.DE[11] = 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100
	if v := d.ResidualP995(); v < 7.9 {
		t.Fatalf("outliers beyond 0.5%% should reach the cap, got %v", v)
	}
	d.DE[0], d.DE[1], d.DE[2], d.DE[3], d.DE[4], d.DE[5], d.DE[6], d.DE[7], d.DE[8], d.DE[9], d.DE[10], d.DE[11] = 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
	if v := d.ResidualP995(); v < 0.1 || v > 0.11 {
		t.Fatalf("got %v", v)
	}
}

func fakeFFmpeg(t *testing.T, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "ffmpeg")
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestEncodeJPEG(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 16, 16))
	for i := range img.Pix {
		img.Pix[i] = 200
	}
	b, err := encodeJPEG(img, "", 0, 80)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jpeg.Decode(bytes.NewReader(b)); err != nil {
		t.Fatal(err)
	}
	args := filepath.Join(t.TempDir(), "args")
	b, err = encodeJPEG(img, fakeFFmpeg(t, "cat >/dev/null; echo \"$@\" > "+args+"; printf FAKEJPEG"), 5, 0)
	if err != nil || string(b) != "FAKEJPEG" {
		t.Fatalf("%q %v", b, err)
	}
	got, _ := os.ReadFile(args)
	for _, w := range []string{"-pix_fmt yuvj444p", "-huffman optimal", "-qmin 5", "-qmax 5", "-c:v mjpeg"} {
		if !strings.Contains(string(got), w) {
			t.Fatalf("ffmpeg args %q lack %q", got, w)
		}
	}
	if _, err := encodeJPEG(img, fakeFFmpeg(t, "echo boom >&2; exit 3"), 5, 0); err == nil || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("err %v", err)
	}
	if _, err := encodeJPEG(img, filepath.Join(t.TempDir(), "missing"), 5, 0); err == nil {
		t.Fatal("expected an error for a missing ffmpeg")
	}
	if _, err := encodeJPEG(image.NewNRGBA(image.Rect(0, 0, 0, 0)), "/bin/true", 5, 0); err == nil {
		t.Fatal("expected a png error for an empty image")
	}
}

// fineWorld returns options with fine tiles whose cone is 10 m higher than
// the 1 arc-second tiles of runWorld.
func fineWorld(t *testing.T) Options {
	t.Helper()
	o := runWorld(t)
	dir := filepath.Dir(o.GNISPath)
	f := cone(Proj{Lon0: -121.55, Lat0: 44.04}, 44.02025, -121.56975, 1510, 0.12, 800)
	var paths []string
	for _, tile := range []struct {
		name string
		r    *Raster
	}{
		{"USGS_13_n45w122.tif", makeRaster(900, 800, -121.64, 44.12, 0.0002, f)},
		{"USGS_13_n44w122.tif", makeRaster(900, 800, -121.64, 43.96, 0.0002, f)},
	} {
		path := filepath.Join(dir, tile.name)
		if err := os.WriteFile(path, rasterTIFF(tile.r, 5, 3), 0o644); err != nil {
			t.Fatal(err)
		}
		paths = append(paths, path)
	}
	o.FineDEMs = paths
	c := Proj{Lon0: -121.57, Lat0: 44.03}
	o.Centre = &c
	core := GridSpec{Name: "core", Box: detailBox, CellM: 100}
	o.Grids = []GridSpec{core}
	o.FineGrids = []GridSpec{{Name: "core-fine", Box: detailBox, CellM: 40}}
	d := DefaultDetailOptions()
	d.Params = smallParams()
	o.Detail = d
	return o
}

func TestRunFineDEMAndDetail(t *testing.T) {
	o := fineWorld(t)
	o.Detail.FFmpeg = fakeFFmpeg(t, "cat >/dev/null; printf FAKEJPEG")
	if err := Run(o); err != nil {
		t.Fatal(err)
	}
	read := func(n string) []byte {
		b, err := os.ReadFile(filepath.Join(o.OutDir, n))
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	var pf PeaksFile
	if err := json.Unmarshal(read("peaks.json"), &pf); err != nil {
		t.Fatal(err)
	}
	var peak Peak
	for _, p := range pf.Peaks {
		if p.Name == "Test Peak" {
			peak = p
		}
	}
	if peak.ElevM < 1508 || peak.ElevM > 1510 {
		t.Fatalf("summit elevation %v should come from the fine tiles (about 1510), not 1500", peak.ElevM)
	}
	if len(pf.Source.Tiles) != 2 || !strings.HasSuffix(pf.Source.Tiles[0].URL, "/Elevation/13/TIFF/current/n45w122/USGS_13_n45w122.tif") ||
		pf.Source.Tiles[0].LastModified != "2026-02-02" {
		t.Fatalf("tiles %+v", pf.Source.Tiles)
	}
	if len(pf.Source.GridTiles) != 2 || pf.Source.GridTiles[0].File != "USGS_1_n45w122.tif" {
		t.Fatalf("grid tiles %+v", pf.Source.GridTiles)
	}
	if !strings.Contains(pf.Source.DEM, "1/3 arc-second") || !strings.Contains(strings.Join(pf.Source.Methods, "\n"), "1/3 arc-second DEM pixel centre") ||
		!strings.Contains(strings.Join(pf.Source.Methods, "\n"), "not a surveyed elevation") {
		t.Fatalf("source %+v", pf.Source)
	}
	coarse, _ := Decode(read("terrain-core.bin"))
	fine, err := Decode(read("terrain-core-fine.bin"))
	if err != nil {
		t.Fatal(err)
	}
	if fine.CellM != 40 || fine.W <= coarse.W || fine.Lon0 != coarse.Lon0 || fine.X0M != coarse.X0M {
		t.Fatalf("fine grid %dx%d cell %v origin %v", fine.W, fine.H, fine.CellM, fine.X0M)
	}
	if !strings.Contains(o.Log.(*bytes.Buffer).String(), "vertices") {
		t.Fatal("vertex count not logged")
	}
	if string(read("detail/terrain-detail-t3.jpg")) != "FAKEJPEG" || string(read("detail/terrain-detail-t2.jpg")) != "FAKEJPEG" {
		t.Fatal("detail files")
	}
	var df DetailFile
	if err := json.Unmarshal(read("detail/detail.json"), &df); err != nil {
		t.Fatal(err)
	}
	if len(df.Tiers) != 2 || df.Tiers[0].Name != "t3" || df.Tiers[1].Name != "t2" || df.Tiers[0].W != 2*df.Tiers[1].W ||
		df.Tiers[0].CellM != 50 || df.Tiers[1].CellM != 100 || df.Tiers[0].Bytes != 8 || df.RangeS != 0.6 || df.Vexag != 1.25 {
		t.Fatalf("detail.json %+v", df)
	}
	if want := float64(coarse.W-1) * 100; df.ExtentX != want || df.X0M != coarse.X0M || df.Y0M != coarse.Y0M || df.Lon0 != coarse.Lon0 {
		t.Fatalf("extent %v want %v", df.ExtentX, want)
	}
	if df.Tiers[0].GPUMiB <= df.Tiers[1].GPUMiB {
		t.Fatalf("gpu %+v", df.Tiers)
	}

	// the stdlib encoder is the default
	o = fineWorld(t)
	if err := Run(o); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(filepath.Join(o.OutDir, "detail", "terrain-detail-t2.jpg"))
	if _, err := jpeg.Decode(bytes.NewReader(b)); err != nil {
		t.Fatal(err)
	}
}

func TestRunDetailErrors(t *testing.T) {
	tests := map[string]func(o *Options){
		"detailNeedsFine":  func(o *Options) { o.FineDEMs, o.FineGrids = nil, nil },
		"fineGridNoFine":   func(o *Options) { o.FineDEMs, o.Detail = nil, nil },
		"detailGridAbsent": func(o *Options) { o.Detail.Grid = "nope" },
		"fineTileMissing":  func(o *Options) { o.FineDEMs = []string{filepath.Join(filepath.Dir(o.GNISPath), "none.tif")} },
		"badParams":        func(o *Options) { o.Detail.Params.Dirs = 1 },
		"ffmpegFails":      func(o *Options) { o.Detail.FFmpeg = filepath.Join(filepath.Dir(o.GNISPath), "none") },
		"detailBlocked":    func(o *Options) { os.MkdirAll(filepath.Join(o.OutDir, "detail", "terrain-detail-t3.jpg"), 0o755) },
		"jsonBlocked":      func(o *Options) { os.MkdirAll(filepath.Join(o.OutDir, "detail", "detail.json"), 0o755) },
		"dirBlocked": func(o *Options) {
			os.MkdirAll(o.OutDir, 0o755)
			os.WriteFile(filepath.Join(o.OutDir, "detail"), nil, 0o644)
		},
		"fineGridUncovered": func(o *Options) {
			o.FineGrids = []GridSpec{{Name: "wide-fine", Box: Box{West: -122.5, East: -122.4, South: 44.0, North: 44.1}, CellM: 500}}
		},
	}
	for name, mod := range tests {
		t.Run(name, func(t *testing.T) {
			o := fineWorld(t)
			mod(&o)
			if err := Run(o); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}

func TestWriteDetailErrors(t *testing.T) {
	o := fineWorld(t)
	m := &Mosaic{}
	logf := func(string, ...any) {}
	write := func(string, []byte) error { return nil }
	if err := WriteDetail(o, []byte("junk"), m, logf, write); err == nil {
		t.Fatal("expected a decode error")
	}
	// odd sides cannot make a half level: a 100 m grid with an odd factor
	_, g := detailCore(t, func(lat, lon float64) float64 { return 900 })
	b, _ := g.Encode(1)
	fineM := &Mosaic{Tiles: []*Raster{makeRaster(900, 700, -121.64, 44.10, 0.0002, func(lat, lon float64) float64 { return 900 })}}
	o.Detail.Params.Factor = 3
	g.W, g.H = 6, 6 // width 5 steps * 3 = 15, odd
	g.Z = g.Z[:36]
	b, _ = g.Encode(1)
	if err := WriteDetail(o, b, fineM, logf, write); err == nil || !strings.Contains(err.Error(), "even") {
		t.Fatalf("err %v", err)
	}
}
