package snow

import (
	"encoding/json"
	"os"
	"testing"
)

// fileReader reads a local copy of a SNODAS tar and counts the reads.
type fileReader struct {
	b     []byte
	reads int
	bytes int64
}

func (f *fileReader) ReadAt(off, n int64) ([]byte, error) {
	f.reads++
	b, err := cutTest(f.b, off, n)
	f.bytes += int64(len(b))
	return b, err
}

// TestRealTar checks the walk and the decoder on a real national tar. It
// runs only by hand: SNODAS_TAR=<tar> SNODAS_BOX_JSON=<box json decoded by
// the reference script in the research notes> go test -run TestRealTar.
func TestRealTar(t *testing.T) {
	path, ref := os.Getenv("SNODAS_TAR"), os.Getenv("SNODAS_BOX_JSON")
	if path == "" {
		t.Skip("SNODAS_TAR not set")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var want [][]int
	if ref != "" {
		b, err := os.ReadFile(ref)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(b, &want); err != nil {
			t.Fatal(err)
		}
	}
	{
		f := &fileReader{b: raw}
		h, data, err := Find(f, IsDepth)
		if err != nil {
			t.Fatal(err)
		}
		valid, err := ValidTime(h.Name)
		if err != nil {
			t.Fatal(err)
		}
		box, err := DecodeBox(data, valid)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%s at %d, %d reads, %d bytes, valid %s", h.Name, h.Off, f.reads, f.bytes, valid)
		if want != nil {
			for y := range BoxRows {
				for x := range BoxCols {
					w := want[y][x]
					if w < 0 {
						w = -1
					}
					if int(box.MM[y*BoxCols+x]) != w {
						t.Fatalf("cell %d,%d: %d, reference %d", y, x, box.MM[y*BoxCols+x], w)
					}
				}
			}
		}
		for _, p := range []struct {
			name     string
			lat, lon float64
		}{{"Bend", 44.06, -121.31}, {"Three Sisters", 44.10, -121.77}} {
			v, ok := box.At(p.lat, p.lon)
			t.Logf("%s: %d mm (%v)", p.name, v, ok)
		}
	}
}
