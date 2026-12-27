package grib2

import (
	"bytes"
	"path/filepath"
	"testing"
)

// FuzzDecodeSubset feeds raw (not yet gzipped) GRIB2 bytes, so mutations reach
// the section and PNG parsers instead of stopping at the gzip header.
func FuzzDecodeSubset(f *testing.F) {
	f.Add(msg{bits: 8, ref: -3}.build())
	f.Add(msg{bits: 16, ref: -999, d: 1, e: 1, ni: 12, nj: 9, filter: func(y int) byte { return byte(y % 5) }, idatChunk: 20}.build())
	f.Add(readGz(f, filepath.Join("testdata", "rala_scene.grib2.gz")))
	f.Add(readGz(f, filepath.Join("testdata", "pflag_scene.grib2.gz")))
	f.Add([]byte("GRIB"))
	f.Add([]byte{})
	boxes := []Box{
		{North: 55.0, West: -130.0, Rows: 5, Cols: 7},
		sceneBox,
		{North: 44.45, West: -122.40, Rows: 1, Cols: 1},
	}
	limits := Limits{MaxDecompressed: 1 << 20, MaxCells: 1 << 14}
	f.Fuzz(func(t *testing.T, data []byte) {
		for _, box := range boxes {
			for _, p := range []Product{prodRALA, prodFlag} {
				g, err := DecodeSubset(gz(data), p, box, limits)
				if err == nil && (len(g.Values) != box.Rows*box.Cols || g.Rows != box.Rows || g.Cols != box.Cols) {
					t.Fatalf("bad grid shape %dx%d with %d values", g.Rows, g.Cols, len(g.Values))
				}
			}
		}
		// the gzip layer sees the raw bytes too
		DecodeSubset(bytes.NewReader(data), prodRALA, boxes[0], limits)
	})
}
