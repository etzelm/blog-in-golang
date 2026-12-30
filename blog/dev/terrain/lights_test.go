package terrain

import (
	"bytes"
	"encoding/binary"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// bigTIFF writes a tiled, uncompressed float32 BigTIFF of w x h pixels, tile
// t, whose pixel (x, y) is y*1000 + x; west/north/cell place it.
func bigTIFF(w, h, t int, west, north, cell float64) []byte {
	le := binary.LittleEndian
	across, down := (w+t-1)/t, (h+t-1)/t
	n := across * down
	b := []byte("II+\x00\x08\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00")
	put := func(v any) int {
		at := len(b)
		var buf bytes.Buffer
		_ = binary.Write(&buf, le, v)
		b = append(b, buf.Bytes()...)
		return at
	}
	var offs, lens []uint64
	for ty := 0; ty < down; ty++ {
		for tx := 0; tx < across; tx++ {
			px := make([]float32, t*t)
			for y := 0; y < t; y++ {
				for x := 0; x < t; x++ {
					px[y*t+x] = float32((ty*t+y)*1000 + tx*t + x)
				}
			}
			offs = append(offs, uint64(put(px)))
			lens = append(lens, uint64(t*t*4))
		}
	}
	offAt := put(offs)
	lenAt := put(lens)
	scaleAt := put([]float64{cell, cell, 0})
	tieAt := put([]float64{0, 0, 0, west, north, 0})
	ifd := len(b)
	tags := [][4]uint64{
		{256, 4, 1, uint64(w)}, {257, 4, 1, uint64(h)}, {258, 3, 1, 32}, {259, 3, 1, 1}, {317, 3, 1, 1},
		{322, 3, 1, uint64(t)}, {323, 3, 1, uint64(t)}, {324, 16, uint64(n), uint64(offAt)}, {325, 16, uint64(n), uint64(lenAt)},
		{339, 3, 1, 3}, {33550, 12, 3, uint64(scaleAt)}, {33922, 12, 6, uint64(tieAt)},
	}
	put(uint64(len(tags)))
	for _, e := range tags {
		put(uint16(e[0]))
		put(uint16(e[1]))
		put(e[2])
		put(e[3])
	}
	le.PutUint64(b[8:], uint64(ifd))
	return b
}

func sliceGet(b []byte) rangeGet {
	return func(off, n int64) ([]byte, error) {
		if off < 0 || n < 0 || off+n > int64(len(b)) {
			return nil, io.ErrUnexpectedEOF
		}
		return b[off : off+n], nil
	}
}

func TestCropBigTIFF(t *testing.T) {
	img := bigTIFF(10, 9, 4, -122, 45, 0.5)
	box := Box{West: -120.5, East: -118.4, South: 42, North: 43.5}
	c, err := cropBigTIFF(sliceGet(img), box)
	if err != nil {
		t.Fatal(err)
	}
	// columns 3..7, rows 3..5: across two tile columns and two tile rows
	if c.W != 5 || c.H != 3 || c.West != -120.5 || c.North != 43.5 || c.Cell != 0.5 {
		t.Fatalf("crop %+v", c)
	}
	for y := 0; y < c.H; y++ {
		for x := 0; x < c.W; x++ {
			if want := float32((3+y)*1000 + 3 + x); c.Data[y*c.W+x] != want {
				t.Fatalf("pixel %d,%d = %v, want %v", x, y, c.Data[y*c.W+x], want)
			}
		}
	}
	if _, err := cropBigTIFF(sliceGet(img), Box{West: -130, East: -129, South: 42, North: 43}); err == nil {
		t.Fatal("a box outside the raster was accepted")
	}
	for _, n := range []int{8, 20, 200, len(img) - 100, len(img) - 1} {
		if _, err := cropBigTIFF(sliceGet(img[:n]), box); err == nil {
			t.Fatalf("truncated at %d was accepted", n)
		}
	}
	if _, err := cropBigTIFF(sliceGet([]byte("MM\x00*aaaaaaaaaaaa")), box); err == nil {
		t.Fatal("not a BigTIFF was accepted")
	}
}

func TestFetchAndBuildLights(t *testing.T) {
	// a 15 arc-second raster over Bend; pixel values are radiance
	cell := 1.0 / 240
	img := bigTIFF(64, 64, 16, -121.45, 44.19, cell)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("User-Agent"), "blog-in-golang") {
			t.Error("no contact User-Agent")
		}
		if r.URL.Path == "/missing" {
			http.NotFound(w, r)
			return
		}
		a, b, _ := strings.Cut(strings.TrimPrefix(r.Header.Get("Range"), "bytes="), "-")
		from, _ := strconv.Atoi(a)
		to, _ := strconv.Atoi(b)
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write(img[from : to+1])
	}))
	defer srv.Close()
	dir := t.TempDir()
	box := Box{West: -121.45, East: -121.45 + 40*cell, South: 44.19 - 40*cell, North: 44.19}
	var log bytes.Buffer
	urlOf := func(m string) string { return srv.URL + "/" + m }
	if err := FetchLights(srv.Client(), []string{"202210", "202310"}, urlOf, box, dir, time.Unix(0, 0), &log); err != nil {
		t.Fatal(err)
	}
	if err := FetchLights(srv.Client(), []string{"missing"}, urlOf, box, dir, time.Unix(0, 0), &log); err == nil {
		t.Fatal("a 404 was accepted")
	}
	out := filepath.Join(dir, "lights.bin")
	if err := BuildLights(dir, out, &log); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	if string(b[:4]) != "LGT1" || len(b) < lightsHeader || !strings.Contains(log.String(), "2 months") {
		t.Fatalf("asset %q, log %s", b[:4], log.String())
	}
	if err := os.WriteFile(filepath.Join(dir, "bad.lgtc"), []byte("nope"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := BuildLights(dir, out, &log); err == nil {
		t.Fatal("a bad crop was accepted")
	}
	if err := BuildLights(t.TempDir(), out, &log); err == nil {
		t.Fatal("no crops was accepted")
	}
}

func TestEncodeLights(t *testing.T) {
	c := &LightsCrop{W: 3, H: 1, West: bendLon - 0.015, North: bendLat + 0.005, Cell: 0.01, Data: []float32{0.5, 10, 40}}
	b, per, err := EncodeLights(c)
	if err != nil {
		t.Fatal(err)
	}
	if len(b) != lightsHeader+3 || math.Abs(per-BendPop/50.0) > 1e-6 {
		t.Fatalf("len %d per %v", len(b), per)
	}
	q := b[lightsHeader:]
	if q[0] != 0 || q[2] != 255 {
		t.Fatalf("cells %v", q)
	}
	// the stored byte gives the radiance back within 2 percent
	got := lightsL0 * math.Expm1(float64(q[1])*math.Log1p(40/lightsL0)/255)
	if math.Abs(got-10)/10 > 0.02 {
		t.Fatalf("10 came back as %v", got)
	}
	c.Data = []float32{0, 0, 0}
	if _, _, err := EncodeLights(c); err == nil {
		t.Fatal("no light at Bend was accepted")
	}
}

func TestLightsCropsAndURL(t *testing.T) {
	mk := func(v float32) *LightsCrop {
		return &LightsCrop{W: 1, H: 1, West: 1, North: 2, Cell: 3, Data: []float32{v}}
	}
	m, err := medianCrops([]*LightsCrop{mk(900), mk(2), mk(4)})
	if err != nil || m.Data[0] != 4 {
		t.Fatalf("median %v %v", m, err)
	}
	wide := mk(1)
	wide.W = 2
	if _, err := medianCrops([]*LightsCrop{mk(1), wide}); err == nil {
		t.Fatal("misaligned crops were accepted")
	}
	back, err := DecodeLightsCrop(mk(7).Encode())
	if err != nil || back.Data[0] != 7 || back.Cell != 3 {
		t.Fatalf("round trip %v %v", back, err)
	}
	if _, err := DecodeLightsCrop(mk(7).Encode()[:38]); err == nil {
		t.Fatal("a short crop was accepted")
	}
	if u := LightsURL("202210"); !strings.HasSuffix(u, "npp_202210_ops/DNB_npp_20221001-20221031_global_ecm-slexcl_v10_ops.avg_rade9.tif") {
		t.Fatal(u)
	}
	if u := LightsURL("202410"); !strings.Contains(u, "_ecmcfg_v10_ops") {
		t.Fatal(u)
	}
}
