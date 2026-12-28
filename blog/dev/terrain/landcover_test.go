package terrain

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

// intTIFF writes a one band classic TIFF: one strip, or one tile when tiled.
// geo is "matrix", "tiepoint" or "" (none).
func intTIFF(w, h, bits int, vals []int32, geo string, west, north, d float64, over map[uint16]uint32) []byte {
	le := binary.LittleEndian
	data := []byte{}
	for _, v := range vals {
		if bits == 16 {
			data = le.AppendUint16(data, uint16(int16(v)))
		} else {
			data = append(data, byte(v))
		}
	}
	type ent struct {
		tag, typ uint16
		count    uint32
		val      []byte
	}
	long := func(tag uint16, v uint32) ent {
		if o, ok := over[tag]; ok {
			v = o
		}
		return ent{tag, 4, 1, le.AppendUint32(nil, v)}
	}
	dbl := func(tag uint16, v ...float64) ent {
		var b []byte
		for _, f := range v {
			b = le.AppendUint64(b, math.Float64bits(f))
		}
		return ent{tag, 12, uint32(len(v)), b}
	}
	es := []ent{long(tagWidth, uint32(w)), long(tagHeight, uint32(h)), long(tagBits, uint32(bits)), long(tagCompression, 1), long(tagSamples, 1), long(tagPredictor, 1)}
	if _, tiled := over[tagTileW]; tiled {
		es = append(es, long(tagTileW, uint32(w)), long(tagTileH, uint32(h)), long(tagTileOffs, 8), long(tagTileCounts, uint32(len(data))))
	} else {
		es = append(es, long(tagStripOffs, 8), long(tagRowsPerStr, uint32(h)), long(tagStripCounts, uint32(len(data))))
	}
	switch geo {
	case "matrix":
		es = append(es, dbl(tagModelTransform, d, 0, 0, west, 0, -d, 0, north, 0, 0, 0, 0, 0, 0, 0, 1))
	case "tiepoint":
		es = append(es, dbl(tagPixelScale, d, d, 0), dbl(tagTiepoint, 0, 0, 0, west, north, 0))
	case "scale-only":
		es = append(es, dbl(tagPixelScale, d, d, 0))
	}
	sort.Slice(es, func(i, j int) bool { return es[i].tag < es[j].tag })
	ifd := 8 + len(data)
	extra := ifd + 2 + 12*len(es) + 4
	out := append([]byte("II*\x00"), le.AppendUint32(nil, uint32(ifd))...)
	out = append(out, data...)
	out = le.AppendUint16(out, uint16(len(es)))
	var tail []byte
	for _, e := range es {
		out = le.AppendUint16(out, e.tag)
		out = le.AppendUint16(out, e.typ)
		out = le.AppendUint32(out, e.count)
		if len(e.val) <= 4 {
			out = append(out, append(append([]byte{}, e.val...), 0, 0, 0, 0)[:4]...)
		} else {
			out = le.AppendUint32(out, uint32(extra+len(tail)))
			tail = append(tail, e.val...)
		}
	}
	return append(append(out, 0, 0, 0, 0), tail...)
}

func TestClassify(t *testing.T) {
	for _, c := range []struct {
		nlcd, evt int32
		sage      bool
		h         float64
		want      int
	}{
		{11, evtVolcanic, false, 1000, LandWater},
		{31, evtVolcanic, false, 2500, LandLava},
		{42, evtVolcanic, false, 1500, LandLava},
		{12, 0, false, 2900, LandIce},
		{22, 0, false, 1100, LandUrban},
		{24, 0, false, 1100, LandUrban},
		{31, evtAlpineScree, false, 2050, LandLava},
		{31, evtAlpineScree, false, 2100, LandRock},
		{31, 1, false, 900, LandRock},
		{42, evtPonderosa, false, 1200, LandPonderosa},
		{42, evtJuniper, false, 1000, LandJuniper},
		{41, 1, false, 1000, LandConifer},
		{52, evtJuniper, false, 1000, LandJuniper},
		{52, 1, true, 1000, LandSagebrush},
		{52, 1, false, 1600, LandShrub},
		{71, 9308, false, 900, LandDryGrass},
		{71, 1, false, 1800, LandGrass},
		{82, 0, false, 900, LandCrops},
		{95, 0, false, 900, LandWetland},
		{21, evtJuniper, false, 900, LandJuniper},
		{21, evtPonderosa, false, 900, LandPonderosa},
		{21, 1, true, 900, LandSagebrush},
		{21, 1, false, 900, LandNone},
		{0, 0, false, 900, LandNone},
	} {
		if got := classify(c.nlcd, c.evt, c.sage, c.h); got != c.want {
			t.Errorf("classify(%d, %d, %v, %v) = %s, want %s", c.nlcd, c.evt, c.sage, c.h, LandNames[got], LandNames[c.want])
		}
	}
}

func TestDecodeClassTIFF(t *testing.T) {
	for _, c := range []struct {
		bits int
		geo  string
		over map[uint16]uint32
	}{{8, "matrix", nil}, {16, "tiepoint", nil}, {16, "matrix", map[uint16]uint32{tagTileW: 2}}} {
		vals := []int32{1, 2, 3, 200}
		if c.bits == 16 {
			vals[3] = -9999
		}
		r, err := decodeClassTIFF(intTIFF(2, 2, c.bits, vals, c.geo, -122, 45, 0.5, c.over))
		if err != nil {
			t.Fatal(err)
		}
		for i, p := range [][2]float64{{44.9, -121.9}, {44.9, -121.1}, {44.1, -121.9}, {44.1, -121.1}} {
			if v, ok := r.at(p[0], p[1]); !ok || v != vals[i] {
				t.Errorf("%d bit %s: at %v = %d %v, want %d", c.bits, c.geo, p, v, ok, vals[i])
			}
		}
		for _, p := range [][2]float64{{45.1, -121.9}, {44.9, -122.1}, {43.9, -121.9}, {44.9, -120.9}} {
			if _, ok := r.at(p[0], p[1]); ok {
				t.Errorf("at %v is outside", p)
			}
		}
	}
	ok := func(over map[uint16]uint32, geo string) []byte {
		return intTIFF(2, 2, 8, []int32{1, 2, 3, 4}, geo, 0, 1, 0.5, over)
	}
	for name, b := range map[string][]byte{
		"not a tiff":   []byte("nonsense"),
		"no georef":    ok(nil, ""),
		"no tiepoint":  ok(nil, "scale-only"),
		"bits":         ok(map[uint16]uint32{tagBits: 32}, "matrix"),
		"compression":  ok(map[uint16]uint32{tagCompression: 7}, "matrix"),
		"predictor":    ok(map[uint16]uint32{tagPredictor: 2}, "matrix"),
		"size":         ok(map[uint16]uint32{tagWidth: 0}, "matrix"),
		"outside":      ok(map[uint16]uint32{tagStripCounts: 1 << 20}, "matrix"),
		"short chunk":  ok(map[uint16]uint32{tagStripCounts: 1}, "matrix"),
		"chunk count":  ok(map[uint16]uint32{tagRowsPerStr: 1}, "matrix"),
		"not north up": intTIFF(2, 2, 8, []int32{1, 2, 3, 4}, "matrix", 0, 1, -0.5, nil),
		"deflate junk": ok(map[uint16]uint32{tagCompression: 8}, "matrix"),
	} {
		if _, err := decodeClassTIFF(b); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

// landFixture writes a tiny pull and two terrain grids: west half conifer,
// east half developed open space over a developed type (no vote) except one
// column of open water.
func landFixture(t *testing.T) (LandCoverOptions, string) {
	t.Helper()
	dir := t.TempDir()
	const n = 40
	nlcd, evt := make([]int32, n*n), make([]int32, n*n)
	for j := range n {
		for i := range n {
			switch {
			case i < n/2:
				nlcd[j*n+i], evt[j*n+i] = 42, 1
			case i == n-1:
				nlcd[j*n+i] = 11
			default:
				nlcd[j*n+i], evt[j*n+i] = 21, 7299
			}
		}
	}
	const west, north, d = -121.5, 44.2, 0.01
	write := func(name string, b []byte) {
		if err := os.WriteFile(filepath.Join(dir, name), b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("nlcd.tif", intTIFF(n, n, 8, nlcd, "matrix", west, north, d, nil))
	write("evt.tif", intTIFF(n, n, 16, evt, "matrix", west, north, d, nil))
	write("evt.csv", []byte("VALUE,EVT_NAME\nx,bad\n7080,Inter-Mountain Basins Big Sagebrush Shrubland\n"))
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	for y := range 8 {
		for x := range 8 {
			img.Set(x, y, color.RGBA{40, 90, 50, 255})
		}
	}
	var jb bytes.Buffer
	if err := jpeg.Encode(&jb, img, &jpeg.Options{Quality: 100}); err != nil {
		t.Fatal(err)
	}
	write("imagery.jpg", jb.Bytes())
	// a 3 x 3 grid of 16 km cells around the middle of the images
	g := &Grid{W: 3, H: 3, CellM: 16000, Lon0: west + n*d/2, Lat0: north - n*d/2, X0M: -16000, Y0M: 16000, Z: make([]float32, 9)}
	b, err := g.Encode(1)
	if err != nil {
		t.Fatal(err)
	}
	write("grid.bin", b)
	o := DefaultLandCoverOptions()
	o.Src, o.Out, o.Wide, o.Core = dir, filepath.Join(dir, "out.bin"), filepath.Join(dir, "grid.bin"), filepath.Join(dir, "grid.bin")
	return o, dir
}

func TestBuildLandCover(t *testing.T) {
	o, dir := landFixture(t)
	var log bytes.Buffer
	o.Log = &log
	if err := BuildLandCover(o); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(o.Out)
	if string(b[:4]) != "LCV1" || int(b[4]) != landClasses || b[5] != 2 || len(b) != 6+4*landClasses+2*(16+9) {
		t.Fatalf("header %q %d %d, %d bytes", b[:4], b[4], b[5], len(b))
	}
	// the east column has only water votes, the middle column straddles
	cells := b[6+4*landClasses+16:][:9]
	for r := range 3 {
		if cells[r*3] != LandConifer || cells[r*3+1] != LandConifer || cells[r*3+2] != LandWater {
			t.Errorf("row %d: %v", r, cells[r*3:r*3+3])
		}
	}
	pal := b[6+4*LandConifer:][:4]
	if math.Abs(float64(pal[1])-90) > 3 || pal[3] != 255 {
		t.Errorf("conifer palette %v", pal)
	}
	if !strings.Contains(log.String(), "mixed conifer") || !strings.Contains(log.String(), "gzipped") {
		t.Error(log.String())
	}
	// each broken input fails the build
	for name, body := range map[string]string{"nlcd.tif": "x", "evt.tif": "x", "evt.csv": "VALUE,EVT_NAME\n1,Forest\n", "imagery.jpg": "x", "grid.bin": "x"} {
		keep, _ := os.ReadFile(filepath.Join(dir, name))
		os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644)
		if BuildLandCover(o) == nil {
			t.Errorf("broken %s: no error", name)
		}
		os.Remove(filepath.Join(dir, name))
		if BuildLandCover(o) == nil {
			t.Errorf("missing %s: no error", name)
		}
		os.WriteFile(filepath.Join(dir, name), keep, 0o644)
	}
	os.WriteFile(filepath.Join(dir, "evt.csv"), []byte("a,b\n\"x"), 0o644)
	if BuildLandCover(o) == nil {
		t.Error("bad csv: no error")
	}
}

func TestLayerFillsCellsWithoutVotes(t *testing.T) {
	// all pixels are developed open space over a developed type: no votes, the
	// centre pixel says nothing either, so only neighbours can fill
	r := &classRaster{W: 4, H: 4, West: -121.02, North: 44.02, DLon: 0.01, DLat: 0.01, Data: make([]int32, 16)}
	for i := range r.Data {
		r.Data[i] = 21
	}
	r.Data[0] = 11
	s := &landSource{nlcd: r, evt: r, sage: map[int32]bool{}}
	g := &Grid{W: 3, H: 3, CellM: 700, Lon0: -121, Lat0: 44, X0M: -1400, Y0M: 1400, Z: make([]float32, 9)}
	for i, k := range s.layer(g) {
		if k != LandWater && k != LandNone {
			t.Errorf("cell %d: %d", i, k)
		}
	}
}

func TestFetchLandCover(t *testing.T) {
	src := LandCoverSources(DefaultWaterOptions().Box)
	if len(src) != 4 || !strings.Contains(src[0].URL, "subset=Long(-122.4,-120.95)") || !strings.Contains(src[3].URL, "size=2048,1059") {
		t.Fatalf("sources: %+v", src)
	}
	status, body := 200, "II*\x00data"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.UserAgent(), "github.com/etzelm") {
			t.Errorf("user agent %q", r.UserAgent())
		}
		w.WriteHeader(status)
		w.Write([]byte(body))
	}))
	defer srv.Close()
	one := []LandCoverSource{{Name: "a.tif", URL: srv.URL, Magic: []string{"II*\x00"}}}
	dir := t.TempDir()
	var log bytes.Buffer
	now := time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)
	if err := FetchLandCover(srv.Client(), one, dir, now, &log); err != nil {
		t.Fatal(err)
	}
	var rec FetchRecord
	b, _ := os.ReadFile(filepath.Join(dir, "fetch.json"))
	if err := json.Unmarshal(b, &rec); err != nil || rec.Fetched != "2026-12-27" || rec.Files[0].Bytes != 8 {
		t.Fatalf("record %s %v", b, err)
	}
	body = "<ServiceException/>"
	if err := FetchLandCover(srv.Client(), one, dir, now, &log); err == nil || !strings.Contains(err.Error(), "unexpected answer") {
		t.Error("xml answer:", err)
	}
	status = 504
	if err := FetchLandCover(srv.Client(), one, dir, now, &log); err == nil || !strings.Contains(err.Error(), "HTTP 504") {
		t.Error("504:", err)
	}
	for _, bad := range []string{"http://127.0.0.1:1/", "::"} {
		if FetchLandCover(srv.Client(), []LandCoverSource{{Name: "a", URL: bad}}, dir, now, &log) == nil {
			t.Error("no error for", bad)
		}
	}
	if FetchLandCover(srv.Client(), one, filepath.Join(dir, "a.tif", "x"), now, &log) == nil {
		t.Error("directory under a file")
	}
}
