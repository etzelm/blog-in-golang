package grib2

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// sceneBox is the Bend scene: 75 rows x 145 columns of 0.01 degree cells from
// 44.45 N, 122.40 W to 43.70 N, 120.95 W.
var sceneBox = Box{North: 44.45, West: -122.40, Rows: 75, Cols: 145}

var (
	prodRALA  = Product{209, 3, 57}
	prodFlag  = Product{209, 6, 0}
	testHours = time.Date(2026, 12, 27, 1, 4, 38, 0, time.UTC)
)

// splitSections returns the sections of an uncompressed message by number.
func splitSections(t testing.TB, data []byte) map[int][]byte {
	t.Helper()
	out := map[int][]byte{}
	pos := 16
	for pos+5 <= len(data) && string(data[pos:pos+4]) != "7777" {
		l := int(binary.BigEndian.Uint32(data[pos:]))
		out[int(data[pos+4])] = data[pos : pos+l]
		pos += l
	}
	return out
}

func readGz(t testing.TB, path string) []byte {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	b, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// stdlibWindow is an independent oracle: it decodes the whole PNG with
// image/png and crops the window.
func stdlibWindow(t testing.TB, sec7 []byte, r0, c0, rows, cols int) []uint16 {
	t.Helper()
	img, err := png.Decode(bytes.NewReader(sec7[5:]))
	if err != nil {
		t.Fatal(err)
	}
	out := make([]uint16, 0, rows*cols)
	for y := r0; y < r0+rows; y++ {
		for x := c0; x < c0+cols; x++ {
			switch im := img.(type) {
			case *image.Gray16:
				out = append(out, im.Gray16At(x, y).Y)
			case *image.Gray:
				out = append(out, uint16(im.GrayAt(x, y).Y))
			default:
				t.Fatalf("unexpected image type %T", img)
			}
		}
	}
	return out
}

func decodeFile(t testing.TB, path string, p Product, box Box) *Grid {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	g, err := DecodeSubset(f, p, box, Limits{})
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return g
}

func sampleDir(t *testing.T) string {
	d := os.Getenv("MRMS_SAMPLE_DIR")
	if d == "" {
		t.Skip("MRMS_SAMPLE_DIR not set")
	}
	return d
}

// TestRealSamples decodes the full real MRMS files and checks them against
// image/png. It is skipped unless MRMS_SAMPLE_DIR points at rala.grib2.gz and
// pflag.grib2.gz.
func TestRealSamples(t *testing.T) {
	dir := sampleDir(t)
	for _, c := range []struct {
		file string
		p    Product
	}{{"rala.grib2.gz", prodRALA}, {"pflag.grib2.gz", prodFlag}} {
		path := filepath.Join(dir, c.file)
		g := decodeFile(t, path, c.p, sceneBox)
		// scene box sits at row 1055, column 760 of the 7000 x 3500 grid
		secs := splitSections(t, readGz(t, path))
		want := stdlibWindow(t, secs[7], 1055, 760, 75, 145)
		ref := math.Float32frombits(binary.BigEndian.Uint32(secs[5][11:]))
		d := math.Pow(10, float64(signMag16(be16(secs[5][17:]))))
		for i, x := range want {
			if w := float32((float64(ref) + float64(x)) / d); g.Values[i] != w {
				t.Fatalf("%s cell %d: got %v want %v", c.file, i, g.Values[i], w)
			}
		}
		if !g.RefTime.Equal(testHours) && c.p == prodRALA {
			t.Errorf("rala ref time %v", g.RefTime)
		}
		t.Logf("%s: ref %v, north %.4f west %.4f, %d cells ok", c.file, g.RefTime, g.North, g.West, len(want))
	}
}

// TestWriteFixtures rewrites testdata from the real samples. Run once with
// GRIB2_WRITE_FIXTURES=1 MRMS_SAMPLE_DIR=<dir>.
func TestWriteFixtures(t *testing.T) {
	dir := sampleDir(t)
	if os.Getenv("GRIB2_WRITE_FIXTURES") == "" {
		t.Skip("GRIB2_WRITE_FIXTURES not set")
	}
	for _, c := range []struct{ in, out string }{{"rala.grib2.gz", "rala_scene.grib2.gz"}, {"pflag.grib2.gz", "pflag_scene.grib2.gz"}} {
		data := readGz(t, filepath.Join(dir, c.in))
		s := splitSections(t, data)
		bits := int(s[5][19])
		vals := stdlibWindow(t, s[7], 1055, 760, 75, 145)

		s3 := append([]byte(nil), s[3]...)
		put := func(b []byte, off int, v uint32) { binary.BigEndian.PutUint32(b[off:], v) }
		put(s3, 6, 75*145)
		put(s3, 30, 145)
		put(s3, 34, 75)
		put(s3, 46, 44445000)  // La1: centre of the first row, 44.445
		put(s3, 50, 237605000) // Lo1: centre of the first column, 237.605 (-122.395)
		put(s3, 55, 43705000)  // La2
		put(s3, 59, 239045000) // Lo2
		s5 := append([]byte(nil), s[5]...)
		put(s5, 5, 75*145)
		s7 := section(7, encodePNG(145, 75, bits, vals, func(y int) byte { return byte(y % 5) }, 0))

		var buf bytes.Buffer
		zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		zw.Write(assemble(data[6], s[1], s3, s[4], s5, s[6], s7))
		zw.Close()
		if err := os.WriteFile(filepath.Join("testdata", c.out), buf.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		t.Logf("%s: %d bytes", c.out, buf.Len())
	}
}

type station struct {
	id       string
	lat, lon float64
}

// Coordinates from api.weather.gov station metadata (samples/obs-*.json).
var stations = []station{
	{"Bend (city)", 44.0582, -121.3153},
	{"KBDN", 44.09, -121.20},
	{"KRDM", 44.25, -121.15},
	{"K6K5", 44.30, -121.54},
	{"KS39", 44.28, -120.90},
}

// TestCrossCheck compares the decoded RALA footprint with the WMS rendering
// of the same box and prints station values. Needs MRMS_SAMPLE_DIR and
// MRMS_WMS_PNG.
func TestCrossCheck(t *testing.T) {
	dir := sampleDir(t)
	wms := os.Getenv("MRMS_WMS_PNG")
	if wms == "" {
		t.Skip("MRMS_WMS_PNG not set")
	}
	f, err := os.Open(wms)
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(f)
	f.Close()
	if err != nil {
		t.Fatal(err)
	}
	if b := img.Bounds(); b.Dx() != 145 || b.Dy() != 75 {
		t.Fatalf("wms png is %v", b)
	}
	g := decodeFile(t, filepath.Join(dir, "rala.grib2.gz"), prodRALA, sceneBox)
	for _, thr := range []float32{0, 5, 10, 15, 20} {
		var tp, fp, fn, tn int
		for y := 0; y < 75; y++ {
			for x := 0; x < 145; x++ {
				_, _, _, a := color.NRGBAModel.Convert(img.At(x, y)).RGBA()
				echo := g.Values[y*145+x] >= thr
				switch {
				case echo && a > 0:
					tp++
				case echo:
					fp++
				case a > 0:
					fn++
				default:
					tn++
				}
			}
		}
		t.Logf("footprint dBZ>=%v: both %d, grib only %d, wms only %d, neither %d, agreement %.2f%%",
			thr, tp, fp, fn, tn, 100*float64(tp+tn)/10875)
	}
	var nCov, nNo, nMiss int
	for _, v := range g.Values {
		switch {
		case v == -999:
			nNo++
		case v == -99:
			nMiss++
		default:
			nCov++
		}
	}
	t.Logf("RALA scene box: %d echo/valid cells (>-99), %d at -999, %d at -99", nCov, nNo, nMiss)
	pg := decodeFile(t, filepath.Join(dir, "pflag.grib2.gz"), prodFlag, sceneBox)
	hist := map[float32]int{}
	for _, v := range pg.Values {
		hist[v]++
	}
	t.Logf("PrecipFlag histogram: %v", hist)
	for _, s := range stations {
		v, ok := g.At(s.lat, s.lon)
		p, ok2 := pg.At(s.lat, s.lon)
		t.Logf("%-12s lat %.4f lon %.4f  RALA %v (%v)  PrecipFlag %v kind %d (%v)", s.id, s.lat, s.lon, v, ok, p, PrecipKind(p), ok2)
	}
}

// TestFixtures decodes the committed trimmed copies of the real samples.
func TestFixtures(t *testing.T) {
	r := decodeFile(t, filepath.Join("testdata", "rala_scene.grib2.gz"), prodRALA, sceneBox)
	p := decodeFile(t, filepath.Join("testdata", "pflag_scene.grib2.gz"), prodFlag, sceneBox)
	if !r.RefTime.Equal(testHours) || !p.RefTime.Equal(time.Date(2026, 12, 27, 1, 4, 0, 0, time.UTC)) {
		t.Errorf("ref times %v %v", r.RefTime, p.RefTime)
	}
	if r.Rows != 75 || r.Cols != 145 || math.Abs(r.North-44.45) > 1e-9 || math.Abs(r.West+122.40) > 1e-9 {
		t.Fatalf("geometry %d x %d at %v %v", r.Rows, r.Cols, r.North, r.West)
	}
	for _, w := range fixtureWant {
		g := r
		if w.flag {
			g = p
		}
		v, ok := g.At(w.lat, w.lon)
		if !ok || v != w.want {
			t.Errorf("flag=%v at %v,%v: got %v (%v), want %v", w.flag, w.lat, w.lon, v, ok, w.want)
		}
	}
	// sub-window of the fixture equals the same cells of the full window
	sub := decodeFile(t, filepath.Join("testdata", "rala_scene.grib2.gz"), prodRALA, Box{North: 44.45 - 0.10, West: -122.40 + 0.20, Rows: 7, Cols: 9})
	for rr := 0; rr < 7; rr++ {
		for cc := 0; cc < 9; cc++ {
			if sub.Values[rr*9+cc] != r.Values[(rr+10)*145+cc+20] {
				t.Fatalf("sub window mismatch at %d,%d", rr, cc)
			}
		}
	}
}
