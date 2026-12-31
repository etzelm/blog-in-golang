package hdf5

import (
	"bytes"
	"errors"
	"testing"
)

// fuzzLimits keep one damaged file cheap.
var fuzzLimits = Limits{Block: 1024, Gap: 4096, MaxReads: 200, MaxBytes: 1 << 20, MaxCells: 1 << 12}

// exercise opens every dataset of the fixtures in b and reads from it. It
// fails the test on an unexpected error or a wrong result shape.
func exercise(t testing.TB, b []byte, noSum bool) {
	t.Helper()
	check := func(err error) bool {
		if err == nil {
			return true
		}
		for _, known := range []error{ErrCorrupt, ErrUnsupported, ErrTooLarge, ErrNotFound, ErrWindow, errPastEnd} {
			if errors.Is(err, known) {
				return false
			}
		}
		t.Fatalf("unexpected error: %v", err)
		return false
	}
	m := &mem{b: b}
	f, err := open(m, 4096, fuzzLimits, noSum)
	if !check(err) {
		return
	}
	for _, name := range []string{"CMI", "DQF", "COD", "SUM", "wide", "line", "plain", "compact", "t", "time_bounds", "unset", "alias_of_the_time_033", "cube", "text", "soft"} {
		d, err := f.Dataset(name)
		if !check(err) {
			continue
		}
		d.Attr("scale_factor")
		d.AttrString("_Unsigned")
		check(d.Err())
		if _, err := d.Scalar(); err != nil {
			check(err)
		}
		var v []float64
		var n int
		switch len(d.Shape) {
		case 1:
			n = min(d.Shape[0], 40)
			v, err = d.Values(d.Shape[0]-n, n)
		case 2:
			rows, cols := min(d.Shape[0], 30), min(d.Shape[1], 40)
			n = rows * cols
			v, err = d.Window(d.Shape[0]-rows, d.Shape[1]-cols, rows, cols)
		default:
			continue
		}
		if check(err) && len(v) != n {
			t.Fatalf("%s: %d values, want %d", name, len(v), n)
		}
	}
	if calls, size := f.Reads(); calls > fuzzLimits.MaxReads || size > fuzzLimits.MaxBytes || calls < len(m.log) {
		t.Fatalf("%d reads of %d bytes, over the limit", calls, size)
	}
}

func FuzzHDF5(f *testing.F) {
	for _, name := range []string{"v0.h5", "v2.h5", "v3.h5"} {
		f.Add(fixture(f, name))
	}
	f.Add([]byte("\x89HDF\r\n\x1a\n"))
	f.Add([]byte{})
	f.Fuzz(func(t *testing.T, data []byte) {
		exercise(t, data, false)
		exercise(t, data, true) // past the checksums
	})
}

func TestTruncated(t *testing.T) {
	for _, name := range []string{"v0.h5", "v2.h5", "v3.h5"} {
		b := fixture(t, name)
		for n := 0; n < len(b); n += 1 + n/15 {
			exercise(t, b[:n], false)
			exercise(t, b[:n], true)
		}
		// a file cut inside the data must not give values
		f, err := Open(&mem{b: b[:len(b)/2]}, 4096)
		if err != nil {
			continue
		}
		for _, set := range []string{"CMI", "plain"} {
			if d, err := f.Dataset(set); err == nil {
				if _, err := d.Window(0, 0, d.Shape[0], d.Shape[1]); err == nil && name != "v3.h5" {
					t.Errorf("%s %s: read from half a file", name, set)
				}
			}
		}
	}
}

func TestBitFlips(t *testing.T) {
	for _, name := range []string{"v0.h5", "v2.h5", "v3.h5"} {
		good := fixture(t, name)
		b := bytes.Clone(good)
		for i, x := range good {
			if i%23 != 0 || x == 0 && i%3 != 0 { // most zeros are unused space
				continue
			}
			b[i] = x ^ 1<<(i%8)
			exercise(t, b, true)
			b[i] = x ^ 0xff
			exercise(t, b, i%2 == 0)
			b[i] = x
		}
	}
}
