package hdf5

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"math"
	"slices"
	"testing"
)

// grid is the test pattern of make_fixtures.py.
func grid(r, c int) int { return (r*1031 + c*257) % 65536 }

// checkGrid reads many windows of a dataset and compares them with want.
func checkGrid(t *testing.T, d *Dataset, want func(r, c int) float64) {
	t.Helper()
	nr, nc := d.Shape[0], d.Shape[1]
	windows := [][4]int{{0, 0, nr, nc}, {0, 0, 1, 1}, {nr - 1, nc - 1, 1, 1}, {nr / 2, 0, 1, nc}, {0, nc / 2, nr, 1}}
	for r := 0; r < nr-3; r += 4 {
		for c := 0; c < nc-4; c += 5 {
			windows = append(windows, [4]int{r, c, min(9, nr-r), min(11, nc-c)})
		}
	}
	for _, w := range windows {
		got, err := d.Window(w[0], w[1], w[2], w[3])
		if err != nil {
			t.Fatalf("window %v: %v", w, err)
		}
		if len(got) != w[2]*w[3] {
			t.Fatalf("window %v: %d values", w, len(got))
		}
		for i, v := range got {
			r, c := w[0]+i/w[3], w[1]+i%w[3]
			if v != want(r, c) {
				t.Fatalf("window %v: value %g at %d,%d, want %g", w, v, r, c, want(r, c))
			}
		}
	}
}

func TestDatasets(t *testing.T) {
	for _, file := range []string{"v0.h5", "v2.h5"} {
		t.Run(file, func(t *testing.T) {
			f := mustOpen(t, fixture(t, file))
			u16 := func(r, c int) float64 { return float64(grid(r, c)) }
			u8 := func(r, c int) float64 { return float64(uint8(grid(r, c))) }
			grids := []struct {
				name  string
				shape []int
				want  func(r, c int) float64
			}{
				{"CMI", []int{50, 70}, u16}, // int16 marked _Unsigned
				{"COD", []int{12, 15}, u16},
				{"SUM", []int{9, 9}, u8},
				{"wide", []int{24, 24}, u8},
				{"plain", []int{20, 30}, func(r, c int) float64 { return float64(int16(grid(r, c))) }},
				{"compact", []int{2, 3}, func(r, c int) float64 { return float64(r*3 + c - 3) }},
				{"DQF", []int{30, 40}, func(r, c int) float64 {
					if r < 10 && c < 20 {
						return u8(r, c)
					}
					return 255 // never written
				}},
			}
			for _, g := range grids {
				d := mustSet(t, f, g.name)
				if !slices.Equal(d.Shape, g.shape) {
					t.Fatalf("%s: shape %v, want %v", g.name, d.Shape, g.shape)
				}
				t.Run(g.name, func(t *testing.T) { checkGrid(t, d, g.want) })
			}

			line, err := mustSet(t, f, "line").Values(30, 40)
			if err != nil {
				t.Fatal(err)
			}
			for i, v := range line {
				if v != float64(i-20) {
					t.Fatalf("line: value %g at %d", v, i)
				}
			}
			if v, err := mustSet(t, f, "time_bounds").Values(0, 2); err != nil || !slices.Equal(v, []float64{1.5, 2.5}) {
				t.Errorf("time_bounds %v, %v", v, err)
			}
			if v, err := mustSet(t, f, "unset").Values(0, 2); err != nil || !slices.Equal(v, []float64{-999, -999}) {
				t.Errorf("unset %v, %v", v, err)
			}
			if v, err := mustSet(t, f, "t").Scalar(); err != nil || v != 830000000.25 {
				t.Errorf("t %v, %v", v, err)
			}
			if v, err := mustSet(t, f, "half").Scalar(); err != nil || v != 0.5 {
				t.Errorf("half %v, %v", v, err)
			}
			if file == "v2.h5" { // links in a two level name index
				for i := range 60 {
					name := fmt.Sprintf("alias_of_the_time_%03d", i)
					if v, err := mustSet(t, f, name).Scalar(); err != nil || v != 830000000.25 {
						t.Errorf("%s %v, %v", name, v, err)
					}
				}
			}

			for name, want := range map[string]error{
				"":        ErrNotFound,
				"nothing": ErrNotFound,
				"CM":      ErrNotFound,
				"soft":    ErrUnsupported,
				"group":   ErrUnsupported,
				"text":    ErrUnsupported,
			} {
				_, err := f.Dataset(name)
				wantErr(t, name, err, want)
			}
		})
	}
}

func TestLatestFormat(t *testing.T) {
	f := mustOpen(t, fixture(t, "v3.h5"))
	checkGrid(t, mustSet(t, f, "plain"), func(r, c int) float64 { return float64(grid(r, c)) })
	if v, err := mustSet(t, f, "t").Scalar(); err != nil || v != 7 {
		t.Errorf("t %v, %v", v, err)
	}
	for name, want := range map[string]error{"chunked": ErrUnsupported, "soft": ErrUnsupported, "x": ErrNotFound} {
		_, err := f.Dataset(name)
		wantErr(t, name, err, want)
	}
}

func TestAttributes(t *testing.T) {
	for _, file := range []string{"v0.h5", "v2.h5"} {
		f := mustOpen(t, fixture(t, file))
		d := mustSet(t, f, "CMI")
		for name, want := range map[string]float64{
			"scale_factor": 0.25, "add_offset": -3, "big": -7, "count": 12, "wide": 1.5,
			"_FillValue": 65535, // stored as -1
		} {
			if v, ok := d.Attr(name); !ok || v != want {
				t.Errorf("%s: %s = %v, %v, want %v", file, name, v, ok, want)
			}
		}
		for name, want := range map[string]string{"_Unsigned": "true", "long_name": "test"} {
			if v, ok := d.AttrString(name); !ok || v != want {
				t.Errorf("%s: %s = %q, %v, want %q", file, name, v, ok, want)
			}
		}
		for _, name := range []string{"valid_range", "long_name", "vlen", "none"} {
			if v, ok := d.Attr(name); ok {
				t.Errorf("%s: %s is a number: %v", file, name, v)
			}
		}
		if v, ok := d.AttrString("vlen"); ok {
			t.Errorf("%s: vlen is a string: %q", file, v)
		}
		if d.Err() != nil {
			t.Error(d.Err())
		}
	}
}

func TestWindowErrors(t *testing.T) {
	f := mustOpen(t, fixture(t, "v2.h5"))
	d := mustSet(t, f, "CMI")
	for _, w := range [][4]int{
		{-1, 0, 1, 1}, {0, -1, 1, 1}, {0, 0, 0, 1}, {0, 0, 1, 0}, {0, 0, 51, 1}, {0, 0, 1, 71},
		{50, 0, 1, 1}, {49, 0, 2, 1}, {0, 69, 1, 2}, {0, 0, math.MaxInt, math.MaxInt}, {math.MaxInt, 0, 1, 1},
	} {
		_, err := d.Window(w[0], w[1], w[2], w[3])
		wantErr(t, fmt.Sprint(w), err, ErrWindow)
	}
	_, err := d.Values(0, 1)
	wantErr(t, "Values on 2D", err, ErrWindow)
	_, err = d.Scalar()
	wantErr(t, "Scalar on 2D", err, ErrWindow)
	line := mustSet(t, f, "line")
	_, err = line.Window(0, 0, 1, 1)
	wantErr(t, "Window on 1D", err, ErrWindow)
	_, err = line.Values(99, 2)
	wantErr(t, "Values past the end", err, ErrWindow)
	cube := mustSet(t, f, "cube")
	if !slices.Equal(cube.Shape, []int{2, 2, 2}) {
		t.Errorf("cube shape %v", cube.Shape)
	}
	_, err = cube.Scalar()
	wantErr(t, "Scalar on 3D", err, ErrUnsupported)
}

func TestLimits(t *testing.T) {
	b := fixture(t, "v2.h5")
	open := func(l Limits) *File {
		f, err := OpenLimits(&mem{b: b}, int64(len(b)), l)
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	_, err := mustSet(t, open(Limits{MaxCells: 100}), "CMI").Window(0, 0, 10, 11)
	wantErr(t, "cells", err, ErrTooLarge)

	_, err = OpenLimits(&mem{b: b}, 4096, Limits{MaxBytes: 1000})
	wantErr(t, "bytes", err, ErrTooLarge)
	f, err := OpenLimits(&mem{b: b}, 512, Limits{MaxReads: 2, Block: 512})
	if err == nil {
		_, err = f.Dataset("CMI")
	}
	wantErr(t, "reads", err, ErrTooLarge)

	d := &Dataset{Shape: []int{1 << 20, 1 << 20}, f: open(Limits{}), typ: numType{size: 1},
		layout: layout{class: layoutChunked, addr: undefined, rows: 1, cols: 1 << 20}}
	_, err = d.Window(0, 0, 1<<20, 1)
	wantErr(t, "decoded bytes", err, ErrTooLarge)
}

// TestRealWindows reads windows of two NOAA files (see make_fixtures.py) and
// compares them with h5py. It also pins the number of reads, because each one
// is an HTTP request.
func TestRealWindows(t *testing.T) {
	for _, c := range []struct {
		file, name string
		sha        string // of the window as bytes
		start, end float64
		requests   int
		bytes      int64
	}{
		{"c13.nc", "DQF", "05e2161d341e45866d0cc3dc385baecc718c5bc4459fd53b85b22e22c47ba0ee", 0, 0, 2, 184822},
		{"actp.nc", "Phase", "c8dba819d066c598e612f226165395377bc29b939dbf0f69975bffaae505d5e9", 0, 0, 2, 196608},
	} {
		m := &mem{b: fixture(t, c.file)}
		f, err := Open(m, 128<<10)
		if err != nil {
			t.Fatal(err)
		}
		d := mustSet(t, f, c.name)
		if !slices.Equal(d.Shape, []int{1500, 2500}) {
			t.Errorf("%s: shape %v", c.file, d.Shape)
		}
		if v, ok := d.Attr("_FillValue"); !ok || v != 255 {
			t.Errorf("%s: fill value %v, %v", c.file, v, ok)
		}
		v, err := d.Window(158, 1724, 120, 220)
		if err != nil {
			t.Fatal(err)
		}
		raw := make([]byte, len(v))
		for i, x := range v {
			raw[i] = byte(x)
		}
		if got := fmt.Sprintf("%x", sha256.Sum256(raw)); got != c.sha {
			t.Errorf("%s: window differs from h5py", c.file)
		}
		if n, size := f.Reads(); n != c.requests || size != c.bytes || len(m.log) != n {
			t.Errorf("%s: %d reads of %d bytes, want %d of %d", c.file, n, size, c.requests, c.bytes)
		}
		tb, err := mustSet(t, f, "time_bounds").Values(0, 2)
		if err != nil || !(tb[0] > 8.5e8 && tb[1] > tb[0] && tb[1] < tb[0]+300) {
			t.Errorf("%s: time bounds %v, %v", c.file, tb, err)
		}
		if n, _ := f.Reads(); n != c.requests {
			t.Errorf("%s: time_bounds took %d more reads", c.file, n-c.requests)
		}
	}
}

// TestReadsMerge checks that chunk reads are joined across small gaps only and
// that nothing is read twice.
func TestReadsMerge(t *testing.T) {
	b := fixture(t, "v2.h5")
	chunkReads := func(gap int64) []span {
		m := &mem{b: b}
		f, err := OpenLimits(m, 512, Limits{Block: 512, Gap: gap})
		if err != nil {
			t.Fatal(err)
		}
		d := mustSet(t, f, "CMI")
		m.log = nil
		if _, err := d.Window(0, 0, 50, 30); err != nil { // chunks 0, 3, 6
			t.Fatal(err)
		}
		return m.log[1:] // the first read is the index
	}
	if got := chunkReads(1); len(got) != 3 {
		t.Errorf("small gap: reads %v, want 3", got)
	}
	if got := chunkReads(64 << 10); len(got) != 1 {
		t.Errorf("large gap: reads %v, want 1", got)
	}

	// everything in the head: one read in all
	m := &mem{b: b}
	f, err := Open(m, int64(len(b)))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"CMI", "DQF", "wide", "plain"} {
		if _, err := mustSet(t, f, name).Window(0, 0, 20, 20); err != nil {
			t.Fatal(err)
		}
	}
	if len(m.log) != 1 {
		t.Errorf("reads %v, want 1", m.log)
	}
}

func TestReadSpans(t *testing.T) {
	b := make([]byte, 4000)
	for i := range b {
		b[i] = byte(i * 7)
	}
	f := raw(b)
	f.lim.Block, f.lim.Gap = 512, 100
	f.head = b[:600]
	in := []span{{3000, 700}, {100, 50}, {1000, 600}, {1650, 10}, {1000, 700}, {580, 40}}
	out, err := f.readSpans(in)
	if err != nil {
		t.Fatal(err)
	}
	for i, s := range in {
		if !bytes.Equal(out[i], b[s.off:s.off+s.n]) {
			t.Errorf("span %v: wrong bytes", s)
		}
	}
	if n, _ := f.Reads(); n != 3 {
		t.Errorf("%d reads, want 3", n)
	}
	// across a cached block and one that only the head holds
	f.head = b[:1024]
	if got, err := f.read(1000, 100); err != nil || !bytes.Equal(got, b[1000:1100]) {
		t.Errorf("read over head and block: %v", err)
	}
	if got, ok := f.held(1000, 100); !ok || !bytes.Equal(got, b[1000:1100]) {
		t.Error("part not held after reading it")
	}
	for _, s := range []span{{-1, 5}, {0, 0}, {3999, 2}, {0, 5000}} {
		_, err := f.readSpans([]span{s})
		wantErr(t, fmt.Sprint(s), err, ErrCorrupt)
	}
}

// flaky fails after some reads.
type flaky struct {
	mem
	left int
}

var errNet = errors.New("network down")

func (f *flaky) ReadAt(off, n int64) ([]byte, error) {
	if f.left--; f.left < 0 {
		return nil, errNet
	}
	return f.mem.ReadAt(off, n)
}

// TestReaderErrors checks that an error of the reader comes back unchanged
// from every place that reads.
func TestReaderErrors(t *testing.T) {
	for _, file := range []string{"v0.h5", "v2.h5", "v3.h5"} {
		b := fixture(t, file)
		for _, name := range []string{"CMI", "wide", "plain", "t", "alias_of_the_time_007"} {
			for n := 0; ; n++ {
				r := &flaky{mem: mem{b: b}, left: n}
				f, err := OpenLimits(r, 512, Limits{Block: 512, Gap: 1})
				var d *Dataset
				if err == nil {
					d, err = f.Dataset(name)
				}
				if err == nil {
					if len(d.Shape) == 0 {
						_, err = d.Scalar()
					} else {
						_, err = d.Window(0, 0, 4, 5)
					}
				}
				if err == nil {
					d.Attr("x")
					err = d.Err()
				}
				if err != nil && r.left < 0 && err != errNet {
					t.Fatalf("%s %s: after %d reads: %v", file, name, n, err)
				}
				if r.left >= 0 {
					break
				}
			}
		}
	}
	_, err := Open(nil, 100)
	wantErr(t, "nil reader", err, ErrCorrupt)
}

func TestSuperblock(t *testing.T) {
	good := fixture(t, "v3.h5")
	change := func(at int, v ...byte) []byte {
		b := bytes.Clone(good)
		copy(b[at:], v)
		return b
	}
	v0 := fixture(t, "v0.h5")
	base := bytes.Clone(v0)
	base[24] = 1
	size := bytes.Clone(v0)
	copy(size[40:], bytes.Repeat([]byte{0xff}, 8))
	for _, c := range []struct {
		name string
		b    []byte
		want error
	}{
		{"empty", nil, errPastEnd},
		{"signature", change(1, 'X'), ErrCorrupt},
		{"version 1", change(8, 1), ErrUnsupported},
		{"checksum", change(12, 1), ErrCorrupt},
		{"offsets", sumAt(change(9, 4), 44), ErrUnsupported},
		{"base", base, ErrUnsupported},
		{"file size", size, ErrCorrupt},
		{"short", good[:40], ErrCorrupt},
		{"root address", sumAt(change(36, 0, 0, 1), 44), ErrCorrupt},
		{"root header", sumAt(change(36, 1, 0, 0), 44), ErrCorrupt},
	} {
		_, err := Open(&mem{b: c.b}, 100)
		wantErr(t, c.name, err, c.want)
	}
}

// sumAt rewrites the checksum of b[:at].
func sumAt(b []byte, at int) []byte {
	copy(b[at:], pack(lookup3(b[:at])))
	return b
}
