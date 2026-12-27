package terrain

import (
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testData(w, h int) []float32 {
	d := make([]float32, w*h)
	seed := uint32(5)
	for i := range d {
		seed ^= seed << 13
		seed ^= seed >> 17
		seed ^= seed << 5
		d[i] = float32(seed%300000)/100 - 50 + float32(i)*0.001
	}
	d[3] = -999999
	return d
}

func TestDecodeTIFFMatrix(t *testing.T) {
	const w, h = 37, 29
	data := testData(w, h)
	for _, bo := range []binary.ByteOrder{binary.LittleEndian, binary.BigEndian} {
		for _, tile := range []int{0, 16} {
			for _, comp := range []int{1, 5, 8} {
				for _, pred := range []int{1, 3} {
					name := strings.Join([]string{bo.String(), string(rune('0' + tile/16)), string(rune('0' + comp)), string(rune('0' + pred))}, "/")
					t.Run(name, func(t *testing.T) {
						b := buildTIFF(tspec{w: w, h: h, data: data, tile: tile, rps: 8, comp: comp, pred: pred, bo: bo,
							lon: -122.5, lat: 45.25, pd: 0.001, nodata: "-999999"})
						r, err := DecodeTIFF(b)
						if err != nil {
							t.Fatal(err)
						}
						if r.W != w || r.H != h || r.OriginLon != -122.5 || r.OriginLat != 45.25 || r.PixelDeg != 0.001 {
							t.Fatalf("bad geometry %+v", r)
						}
						if !r.HasNoData || r.NoData != -999999 {
							t.Fatalf("nodata %v %v", r.HasNoData, r.NoData)
						}
						for i, v := range data {
							if r.Data[i] != v {
								t.Fatalf("pixel %d: got %v want %v", i, r.Data[i], v)
							}
						}
						if _, ok := r.At(3, 0); ok {
							t.Fatal("nodata pixel reported valid")
						}
						if v, ok := r.At(4, 0); !ok || v != data[4] {
							t.Fatal("valid pixel lost")
						}
					})
				}
			}
		}
	}
}

func TestDecodeTIFFTiepointOffset(t *testing.T) {
	b := buildTIFF(tspec{w: 4, h: 4, data: make([]float32, 16), pd: 0.5, tiepoint: []float64{2, 1, 0, 10, 20, 0}})
	r, err := DecodeTIFF(b)
	if err != nil {
		t.Fatal(err)
	}
	if r.OriginLon != 9 || r.OriginLat != 20.5 {
		t.Fatalf("origin %v %v", r.OriginLon, r.OriginLat)
	}
	if r.HasNoData {
		t.Fatal("unexpected nodata")
	}
	if _, ok := (&Raster{W: 1, H: 1, Data: []float32{float32(math.NaN())}}).At(0, 0); ok {
		t.Fatal("NaN reported valid")
	}
}

func TestDecodeTIFFErrors(t *testing.T) {
	base := func() tspec {
		return tspec{w: 20, h: 20, data: testData(20, 20), tile: 16, comp: 5, pred: 3, lon: 1, lat: 2, pd: 0.01}
	}
	le := binary.LittleEndian
	with := func(f func(s *tspec)) []byte { s := base(); f(&s); return buildTIFF(s) }
	good := buildTIFF(base())
	tests := []struct {
		name string
		in   []byte
		want string
	}{
		{"short", []byte("II*"), "too short"},
		{"badBOM", append([]byte("XX\x2a\x00\x08\x00\x00\x00"), 0, 0), "byte order"},
		{"bigtiff", append([]byte("II\x2b\x00\x08\x00\x00\x00"), 0, 0), "BigTIFF"},
		{"badMagic", append([]byte("II\x29\x00\x08\x00\x00\x00"), 0, 0), "bad magic"},
		{"ifdOffset", append([]byte("II\x2a\x00\xff\xff\x00\x00"), 0, 0), "IFD offset"},
		{"ifdTruncated", good[:len(good)-10], "truncated"},
		{"valueRange", with(func(s *tspec) { s.set = map[uint16]tent{tagPixelScale: {12, 1 << 20, make([]byte, 24)}} }), "out of range"},
		{"bits16", with(func(s *tspec) { s.set = map[uint16]tent{tagBits: shorts(le, 16)} }), "float32"},
		{"int", with(func(s *tspec) { s.set = map[uint16]tent{tagSampleFmt: shorts(le, 1)} }), "float32"},
		{"rgb", with(func(s *tspec) { s.set = map[uint16]tent{tagSamples: shorts(le, 3)} }), "one band"},
		{"planar2", with(func(s *tspec) { s.set = map[uint16]tent{tagPlanar: shorts(le, 2)} }), "one band"},
		{"predictor2", with(func(s *tspec) { s.set = map[uint16]tent{tagPredictor: shorts(le, 2)} }), "predictor 2"},
		{"compression7", with(func(s *tspec) { s.set = map[uint16]tent{tagCompression: shorts(le, 7)} }), "compression 7"},
		{"noScale", with(func(s *tspec) { s.drop = []uint16{tagPixelScale} }), "georeferencing"},
		{"noTie", with(func(s *tspec) { s.drop = []uint16{tagTiepoint} }), "georeferencing"},
		{"scaleType", with(func(s *tspec) { s.set = map[uint16]tent{tagPixelScale: shorts(le, 1, 1, 1)} }), "doubles"},
		{"nonSquare", with(func(s *tspec) { s.set = map[uint16]tent{tagPixelScale: dbls(le, 0.01, 0.02, 0)} }), "square"},
		{"badNodata", with(func(s *tspec) { s.nodata = "abc" }), "nodata"},
		{"zeroWidth", with(func(s *tspec) { s.set = map[uint16]tent{tagWidth: longs(le, 0)} }), "unsupported"},
		{"widthType", with(func(s *tspec) { s.set = map[uint16]tent{tagWidth: ascii("zz")} }), "SHORT or LONG"},
		{"widthMany", with(func(s *tspec) { s.set = map[uint16]tent{tagWidth: longs(le, 20, 20)} }), "want 1"},
		{"halfTile", with(func(s *tspec) { s.drop = []uint16{tagTileH} }), "incomplete tile"},
		{"offsetCount", with(func(s *tspec) { s.set = map[uint16]tent{tagTileOffs: longs(le, 8)} }), "offsets"},
		{"noOffsets", with(func(s *tspec) { s.drop = []uint16{tagTileOffs} }), "offsets"},
		{"chunkOutside", with(func(s *tspec) { s.set = map[uint16]tent{tagTileOffs: longs(le, 1<<30, 1<<30, 1<<30, 1<<30)} }), "outside the file"},
		{"badStripType", with(func(s *tspec) { s.tile = 0; s.set = map[uint16]tent{tagStripOffs: ascii("x")} }), "SHORT or LONG"},
		{"badRPS", with(func(s *tspec) { s.tile = 0; s.set = map[uint16]tent{tagRowsPerStr: ascii("x")} }), "SHORT or LONG"},
		{"zeroRPSMeansWholeImage", with(func(s *tspec) { s.tile = 0; s.set = map[uint16]tent{tagRowsPerStr: longs(le, 0)} }), ""},
		{"unknownType", with(func(s *tspec) { s.set = map[uint16]tent{9999: {99, 1, []byte{1}}} }), ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			_, err := DecodeTIFF(tc.in)
			if tc.want == "" {
				if err != nil {
					t.Fatalf("unknown entry types must be skipped: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %v, want error containing %q", err, tc.want)
			}
		})
	}
}

func TestDecodeTIFFCorruptChunks(t *testing.T) {
	data := testData(20, 20)
	le := binary.LittleEndian
	for _, comp := range []int{5, 8, 1} {
		b := buildTIFF(tspec{w: 20, h: 20, data: data, tile: 16, comp: comp, pred: 3, lon: 1, lat: 2, pd: 0.01})
		// Shrink every byte count so the chunk data is cut short.
		ifd := int(le.Uint32(b[4:]))
		n := int(le.Uint16(b[ifd:]))
		for i := 0; i < n; i++ {
			p := b[ifd+2+12*i:]
			if le.Uint16(p) == tagTileCounts {
				off := int(le.Uint32(p[8:]))
				for k := 0; k < 4; k++ {
					le.PutUint32(b[off+4*k:], 5)
				}
			}
		}
		if _, err := DecodeTIFF(b); err == nil {
			t.Fatalf("comp %d: corrupt chunks accepted", comp)
		}
	}
	// Garbage that is not a zlib stream.
	b := buildTIFF(tspec{w: 20, h: 20, data: data, tile: 16, comp: 1, lon: 1, lat: 2, pd: 0.01,
		set: map[uint16]tent{tagCompression: shorts(le, 8)}})
	if _, err := DecodeTIFF(b); err == nil {
		t.Fatal("garbage zlib accepted")
	}
}

func TestReadTIFF(t *testing.T) {
	dir := t.TempDir()
	good := filepath.Join(dir, "a.tif")
	os.WriteFile(good, buildTIFF(tspec{w: 4, h: 4, data: make([]float32, 16), pd: 1}), 0o644)
	if r, err := ReadTIFF(good); err != nil || r.W != 4 {
		t.Fatalf("%v %v", r, err)
	}
	if _, err := ReadTIFF(filepath.Join(dir, "missing.tif")); err == nil {
		t.Fatal("missing file accepted")
	}
	bad := filepath.Join(dir, "b.tif")
	os.WriteFile(bad, []byte("not a tiff at all"), 0o644)
	if _, err := ReadTIFF(bad); err == nil || !strings.Contains(err.Error(), "b.tif") {
		t.Fatalf("error should name the file: %v", err)
	}
}

// TestDecodeTIFFThirdArcSecondLayout mirrors the layout of the USGS 1/3
// arc-second tiles (512 pixel tiles, LZW, floating point predictor, float32,
// nodata -999999, pixel size 1/10800 degree, a width that is not a multiple
// of the tile size) on a small raster.
func TestDecodeTIFFThirdArcSecondLayout(t *testing.T) {
	const w, h = 1100, 700
	data := testData(w, h)
	data[5*w+7] = -999999
	pd := 1.0 / 10800
	b := buildTIFF(tspec{w: w, h: h, data: data, tile: 512, comp: 5, pred: 3, lon: -122 - 6*pd, lat: 45 + 6*pd, pd: pd, nodata: "-999999"})
	r, err := DecodeTIFF(b)
	if err != nil {
		t.Fatal(err)
	}
	if r.W != w || r.H != h || math.Abs(r.PixelDeg-pd) > 1e-15 || !r.HasNoData || r.NoData != -999999 {
		t.Fatalf("raster %dx%d pixel %v nodata %v %v", r.W, r.H, r.PixelDeg, r.HasNoData, r.NoData)
	}
	for i, want := range data {
		if r.Data[i] != want {
			t.Fatalf("pixel %d = %v, want %v", i, r.Data[i], want)
		}
	}
	if _, ok := r.At(7, 5); ok {
		t.Fatal("nodata pixel reported valid")
	}
	if v, ok := r.At(8, 5); !ok || v != data[5*w+8] {
		t.Fatalf("pixel (8,5) = %v %v", v, ok)
	}
	// a pixel centre of the buffered tile is where the metadata says it is
	m := &Mosaic{Tiles: []*Raster{r}}
	if _, ok := m.Elev(45+3*pd, -122-3*pd); !ok {
		t.Fatal("point inside the buffer has no elevation")
	}
}
