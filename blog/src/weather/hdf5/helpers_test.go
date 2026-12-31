package hdf5

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"
)

// mem serves a file from memory with the rules of upstream.Ranger and keeps a
// log of the reads.
type mem struct {
	b   []byte
	log []span
}

func (m *mem) ReadAt(off, n int64) ([]byte, error) {
	if off < 0 || n <= 0 {
		return nil, fmt.Errorf("bad range %d+%d", off, n)
	}
	if off >= int64(len(m.b)) {
		return nil, errPastEnd
	}
	m.log = append(m.log, span{off, n})
	return m.b[off:min(off+n, int64(len(m.b)))], nil
}

var errPastEnd = errors.New("range past the end")

// fixture reads a gzipped file from testdata.
func fixture(t testing.TB, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name+".gz"))
	if err != nil {
		t.Fatal(err)
	}
	zr, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	if b, err = io.ReadAll(zr); err != nil {
		t.Fatal(err)
	}
	return b
}

func mustOpen(t testing.TB, b []byte) *File {
	t.Helper()
	f, err := Open(&mem{b: b}, 4096)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func mustSet(t testing.TB, f *File, name string) *Dataset {
	t.Helper()
	d, err := f.Dataset(name)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func wantErr(t *testing.T, what string, err, want error) {
	t.Helper()
	if !errors.Is(err, want) {
		t.Errorf("%s: error %v, want %v", what, err, want)
	}
}

// pack concatenates little endian numbers, strings and byte slices.
func pack(parts ...any) []byte {
	var out []byte
	for _, p := range parts {
		switch v := p.(type) {
		case string:
			out = append(out, v...)
		case []byte:
			out = append(out, v...)
		default:
			var err error
			if out, err = binary.Append(out, binary.LittleEndian, v); err != nil {
				panic(err)
			}
		}
	}
	return out
}

// sum appends the metadata checksum.
func sum(b []byte) []byte { return pack(b, lookup3(b)) }

// raw is a File over b without a superblock.
func raw(b []byte) *File {
	return &File{r: &mem{b: b}, lim: DefaultLimits(), eof: int64(len(b)), blocks: map[int64][]byte{}}
}
