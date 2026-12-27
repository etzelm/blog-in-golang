package grib2

import (
	"bytes"
	"compress/gzip"
	"errors"
	"math"
	"strings"
	"testing"
	"time"
)

var rala = Product{209, 3, 57}

// fullBox is the whole default synthetic grid (40 x 30 at 0.01 deg).
var fullBox = Box{North: 55.0, West: -130.0, Rows: 30, Cols: 40}

func wantVal(m msg, x uint16) float32 {
	return float32((float64(m.ref) + float64(x)*math.Ldexp(1, m.e)) / math.Pow(10, float64(m.d)))
}

func decode(t *testing.T, b []byte, p Product, box Box) (*Grid, error) {
	t.Helper()
	return DecodeSubset(gz(b), p, box, Limits{})
}

func TestDecodeBitsAndFilters(t *testing.T) {
	for _, bits := range []int{8, 16} {
		for ft := 0; ft <= 5; ft++ {
			ft := ft
			m := msg{bits: bits, ref: -999, e: 1, d: 1, idatChunk: 97}
			if ft == 5 { // rotate through every filter
				m.filter = func(y int) byte { return byte(y % 5) }
			} else {
				m.filter = func(int) byte { return byte(ft) }
			}
			m.fill()
			g, err := decode(t, m.build(), rala, fullBox)
			if err != nil {
				t.Fatalf("bits %d filter %d: %v", bits, ft, err)
			}
			for i, x := range m.vals {
				if g.Values[i] != wantVal(m, x) {
					t.Fatalf("bits %d filter %d cell %d: got %v want %v", bits, ft, i, g.Values[i], wantVal(m, x))
				}
			}
			if g.RefTime != time.Date(2026, 12, 27, 1, 4, 38, 0, time.UTC) {
				t.Fatalf("reftime %v", g.RefTime)
			}
			if g.Product != rala || g.Rows != 30 || g.Cols != 40 {
				t.Fatalf("grid meta %+v", g)
			}
		}
	}
}

func TestDecodeInnerBoxAndAt(t *testing.T) {
	m := msg{ref: -3, d: 0, bits: 8}
	m.fill()
	box := Box{North: 54.95, West: -129.9, Rows: 10, Cols: 12}
	g, err := decode(t, m.build(), rala, box)
	if err != nil {
		t.Fatal(err)
	}
	if math.Abs(g.North-54.95) > 1e-9 || math.Abs(g.West+129.9) > 1e-9 || g.DLat != 0.01 || g.DLon != 0.01 {
		t.Fatalf("geometry %+v", g)
	}
	for r := 0; r < 10; r++ {
		for c := 0; c < 12; c++ {
			if got, want := g.Values[r*12+c], wantVal(m, m.vals[(r+5)*40+c+10]); got != want {
				t.Fatalf("r%d c%d got %v want %v", r, c, got, want)
			}
		}
	}
	// cell (3,4) of the window has centre lat 54.95-0.035, lon -129.9+0.045
	v, ok := g.At(54.95-0.035, -129.9+0.045)
	if !ok || v != g.Values[3*12+4] {
		t.Fatalf("At = %v %v", v, ok)
	}
	if v, ok := g.At(54.95-0.035, 360-129.9+0.045); !ok || v != g.Values[3*12+4] {
		t.Fatalf("At 0-360 = %v %v", v, ok)
	}
	for _, p := range [][2]float64{{54.96, -129.85}, {54.0, -129.85}, {54.9, -130}, {54.9, -129.0}} {
		if _, ok := g.At(p[0], p[1]); ok {
			t.Fatalf("At(%v) should be outside", p)
		}
	}
	var nilGrid *Grid
	if _, ok := nilGrid.At(0, 0); ok {
		t.Fatal("nil grid")
	}
}

func TestBoxEdgesAndOutside(t *testing.T) {
	m := msg{bits: 8, ref: 0}
	m.fill()
	b := m.build()
	ok := []Box{
		fullBox,
		{North: 55.0, West: -130.0, Rows: 1, Cols: 1},               // north-west cell
		{North: 55.0 - 0.29, West: -130.0 + 0.39, Rows: 1, Cols: 1}, // south-east cell
		{North: 55.0, West: 230.0, Rows: 30, Cols: 40},              // 0-360 west
		{North: 55.004, West: -130.004, Rows: 30, Cols: 40},         // snaps to nearest edge
	}
	for i, box := range ok {
		if _, err := decode(t, b, rala, box); err != nil {
			t.Fatalf("ok box %d: %v", i, err)
		}
	}
	bad := []Box{
		{North: 55.0, West: -130.0, Rows: 31, Cols: 40},
		{North: 55.0, West: -130.0, Rows: 30, Cols: 41},
		{North: 55.01, West: -130.0, Rows: 1, Cols: 1},
		{North: 55.0, West: -130.01, Rows: 1, Cols: 1},
		{North: 54.70, West: -130.0, Rows: 1, Cols: 1},
		{North: 55.0, West: -129.6, Rows: 1, Cols: 1},
		{North: 10, West: -50, Rows: 5, Cols: 5},
		{North: math.NaN(), West: -130, Rows: 1, Cols: 1},
		{North: 55, West: math.Inf(1), Rows: 1, Cols: 1},
		{North: 95, West: -130, Rows: 1, Cols: 1},
		{North: 55, West: -130, Rows: 0, Cols: 1},
		{North: 55, West: -130, Rows: 1, Cols: -1},
		{North: 55, West: -130, Rows: 1 << 30, Cols: 1 << 30},
		{North: 55, West: -130, Rows: 2000, Cols: 2000},
	}
	for i, box := range bad {
		if _, err := decode(t, b, rala, box); !errors.Is(err, ErrBox) {
			t.Fatalf("bad box %d: got %v", i, err)
		}
	}
}

func TestSouthernAndWrappedGrid(t *testing.T) {
	m := msg{bits: 8, la1: -10.005, lo1: 359.905, ni: 30, nj: 20}
	m.fill()
	g, err := decode(t, m.build(), rala, Box{North: -10.0, West: -0.10, Rows: 20, Cols: 30})
	if err != nil {
		t.Fatal(err)
	}
	if math.Abs(g.West+0.10) > 1e-9 || math.Abs(g.North+10.0) > 1e-9 {
		t.Fatalf("geometry north %v west %v", g.North, g.West)
	}
	if g.Values[0] != wantVal(m, m.vals[0]) {
		t.Fatal("values")
	}
}

func TestLimits(t *testing.T) {
	m := msg{bits: 8}
	b := m.build()
	if _, err := DecodeSubset(gz(b), rala, fullBox, Limits{MaxDecompressed: int64(len(b)) - 1}); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("oversize: %v", err)
	}
	if _, err := DecodeSubset(gz(b), rala, fullBox, Limits{MaxDecompressed: int64(len(b))}); err != nil {
		t.Fatalf("exact size: %v", err)
	}
	bomb := gz(make([]byte, 64<<20))
	if _, err := DecodeSubset(bomb, rala, fullBox, Limits{MaxDecompressed: 1 << 20}); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("bomb: %v", err)
	}
	if _, err := DecodeSubset(gz(b), rala, fullBox, Limits{MaxCells: 100}); !errors.Is(err, ErrBox) {
		t.Fatalf("cells: %v", err)
	}
	if _, err := DecodeSubset(strings.NewReader("not gzip at all"), rala, fullBox, Limits{}); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("not gzip: %v", err)
	}
	if _, err := DecodeSubset(nil, rala, fullBox, Limits{}); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("nil reader: %v", err)
	}
	// valid gzip header, truncated body
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	zw.Write(b)
	zw.Close()
	if _, err := DecodeSubset(bytes.NewReader(buf.Bytes()[:buf.Len()/2]), rala, fullBox, Limits{}); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("truncated gzip: %v", err)
	}
}

func TestWrongProduct(t *testing.T) {
	m := msg{bits: 8}
	b := m.build()
	for _, p := range []Product{{209, 3, 58}, {209, 6, 57}, {208, 3, 57}} {
		if _, err := decode(t, b, p, fullBox); !errors.Is(err, ErrProduct) {
			t.Fatalf("%v: %v", p, err)
		}
	}
}

// parts returns the sections of a default message for tampering.
func parts(m msg) (s1, s3, s4, s5, s6, s7 []byte) {
	m.fill()
	return sec1(), m.sec3(), m.sec4(), m.sec5(), sec6(), m.sec7()
}

func TestRejectedLayouts(t *testing.T) {
	m := msg{bits: 8, ref: 0}
	pngOK := func() []byte { _, _, _, _, _, s := parts(m); return s[5:] }
	with := func(f func(s1, s3, s4, s5, s6, s7 []byte) [][]byte) []byte {
		s1, s3, s4, s5, s6, s7 := parts(m)
		return assemble(209, f(s1, s3, s4, s5, s6, s7)...)
	}
	set := func(b []byte, i int, v ...byte) []byte { copy(b[i:], v); return b }
	cases := []struct {
		name string
		b    []byte
		want error
	}{
		{"template 3.1", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 13, 1), d, e, f, g} }), ErrUnsupported},
		{"grid source", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 5, 1), d, e, f, g} }), ErrUnsupported},
		{"optional list", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 10, 4), d, e, f, g} }), ErrUnsupported},
		{"short sec3", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, section(3, []byte{0}), d, e, f, g} }), ErrCorrupt},
		{"long sec3", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, section(3, c[5:], []byte{0}), d, e, f, g} }), ErrCorrupt},
		{"scan mode", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 71, 0x40), d, e, f, g} }), ErrUnsupported},
		{"increments flag", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 54, 0), d, e, f, g} }), ErrUnsupported},
		{"zero increment", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 63, 0, 0, 0, 0), d, e, f, g} }), ErrCorrupt},
		{"npts mismatch", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 9, 7), d, e, f, g} }), ErrCorrupt},
		{"zero columns", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 30, 0, 0, 0, 0), d, e, f, g} }), ErrCorrupt},
		{"huge columns", with(func(a, c, d, e, f, g []byte) [][]byte {
			return [][]byte{a, set(c, 30, 0xff, 0xff, 0xff, 0xff), d, e, f, g}
		}), ErrCorrupt},
		{"la2 inconsistent", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 55, 0, 0, 0, 1), d, e, f, g} }), ErrCorrupt},
		{"lo2 inconsistent", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 59, 0, 0, 0, 1), d, e, f, g} }), ErrCorrupt},
		{"latitude range", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, set(c, 46, 0x07, 0, 0, 0), d, e, f, g} }), ErrCorrupt},
		{"template 4.8", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, set(d, 8, 8), e, f, g} }), ErrUnsupported},
		{"sec4 length", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, section(4, d[5:], []byte{0}), e, f, g} }), ErrCorrupt},
		{"sec4 short", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, section(4, []byte{0}), e, f, g} }), ErrCorrupt},
		{"template 5.0", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, set(e, 10, 0), f, g} }), ErrUnsupported},
		{"template 5.40", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, set(e, 10, 40), f, g} }), ErrUnsupported},
		{"sec5 short", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, section(5, []byte{0}), f, g} }), ErrCorrupt},
		{"sec5 length", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, section(5, e[5:], []byte{0}), f, g} }), ErrCorrupt},
		{"sec5 npts", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, set(e, 8, 1), f, g} }), ErrCorrupt},
		{"sec5 NaN ref", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, set(e, 11, 0x7f, 0xc0, 0, 0), f, g} }), ErrCorrupt},
		{"sec5 Inf ref", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, set(e, 11, 0x7f, 0x80, 0, 0), f, g} }), ErrCorrupt},
		{"sec5 big E", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, set(e, 15, 0x7f, 0xff), f, g} }), ErrCorrupt},
		{"sec5 big D", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, set(e, 17, 0x00, 0x40), f, g} }), ErrCorrupt},
		{"12 bits", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, set(e, 19, 12), f, g} }), ErrUnsupported},
		{"bitmap", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, e, set(f, 5, 0), g} }), ErrUnsupported},
		{"sec6 length", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, e, section(6, []byte{255, 0}), g} }), ErrUnsupported},
		{"sec1 short", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{section(1, []byte{0}), c, d, e, f, g} }), ErrCorrupt},
		{"bad month", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{set(a, 14, 13), c, d, e, f, g} }), ErrCorrupt},
		{"bad day", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{set(a, 15, 32), c, d, e, f, g} }), ErrCorrupt},
		{"bad hour", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{set(a, 16, 25), c, d, e, f, g} }), ErrCorrupt},
		{"section 5 before 4", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, e, d, f, g} }), ErrUnsupported},
		{"no section 1", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{c, d, e, f, g} }), ErrUnsupported},
		{"second field", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, e, f, g, c, d, e, f, g} }), ErrUnsupported},
		{"two section 2", with(func(a, c, d, e, f, g []byte) [][]byte {
			return [][]byte{a, section(2, []byte{1}), section(2, []byte{1}), c, d, e, f, g}
		}), ErrUnsupported},
		{"unknown section 9", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, section(9, []byte{1}), c, d, e, f, g} }), ErrUnsupported},
		{"no data section", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, e, f} }), ErrCorrupt},
		{"section length too big", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, e, f, set(g, 0, 0x7f, 0, 0, 0)} }), ErrCorrupt},
		{"section length tiny", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, e, f, set(g, 0, 0, 0, 0, 2)} }), ErrCorrupt},
		{"empty data section", with(func(a, c, d, e, f, g []byte) [][]byte { return [][]byte{a, c, d, e, f, section(7)} }), ErrCorrupt},
	}
	for _, c := range cases {
		if _, err := decode(t, c.b, rala, fullBox); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
	_ = pngOK

	// section 2 (local use) is tolerated.
	s1, s3, s4, s5, s6, s7 := parts(m)
	if _, err := decode(t, assemble(209, s1, section(2, []byte{1, 2, 3}), s3, s4, s5, s6, s7), rala, fullBox); err != nil {
		t.Fatalf("with section 2: %v", err)
	}
	// basic angle 0 falls back to micro degrees.
	s3b := append([]byte(nil), s3...)
	copy(s3b[38:], []byte{0, 0, 0, 0})
	if _, err := decode(t, assemble(209, s1, s3b, s4, s5, s6, s7), rala, fullBox); err != nil {
		t.Fatalf("basic angle 0: %v", err)
	}
}

func TestIndicatorErrors(t *testing.T) {
	m := msg{bits: 8}
	b := m.build()
	mod := func(f func([]byte) []byte) []byte { return f(append([]byte(nil), b...)) }
	cases := []struct {
		name string
		b    []byte
		want error
	}{
		{"empty", nil, ErrCorrupt},
		{"short", b[:10], ErrCorrupt},
		{"magic", mod(func(x []byte) []byte { x[0] = 'X'; return x }), ErrCorrupt},
		{"edition 1", mod(func(x []byte) []byte { x[7] = 1; return x }), ErrUnsupported},
		{"length field", mod(func(x []byte) []byte { x[15]++; return x }), ErrCorrupt},
		{"no end marker", mod(func(x []byte) []byte { x[len(x)-1] = '8'; return x }), ErrCorrupt},
		{"trailing bytes", append(append([]byte(nil), b...), 0), ErrCorrupt},
		{"early end marker", mod(func(x []byte) []byte {
			s1 := sec1()
			return assemble(209, s1)
		}), ErrCorrupt},
		{"marker with junk after", mod(func(x []byte) []byte {
			y := assemble(209, sec1())
			y = append(y, 'x')
			y[15] = byte(len(y))
			return y
		}), ErrCorrupt},
		{"truncated section header", mod(func(x []byte) []byte {
			y := append([]byte(nil), x[:16]...)
			y = append(y, 0, 0, 0)
			y[15] = 19
			return append(y, 'a')
		}), ErrCorrupt},
	}
	for _, c := range cases {
		if _, err := decode(t, c.b, rala, fullBox); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
}

func TestTruncationAndBitFlipsNeverPanic(t *testing.T) {
	m := msg{bits: 16, ni: 12, nj: 9, ref: -999, d: 1, filter: func(y int) byte { return byte(y % 5) }}
	b := m.build()
	box := Box{North: 55.0, West: -130.0, Rows: 9, Cols: 12}
	for n := 0; n < len(b); n++ {
		if _, err := decode(t, b[:n], rala, box); err == nil {
			t.Fatalf("truncated to %d bytes decoded", n)
		}
	}
	if _, err := decode(t, b, rala, box); err != nil {
		t.Fatal(err)
	}
	for i := range b {
		for _, mask := range []byte{0x01, 0x80, 0xff} {
			c := append([]byte(nil), b...)
			c[i] ^= mask
			decode(t, c, rala, box) // must not panic; either result is fine
		}
	}
}

func TestPNGRejections(t *testing.T) {
	m := msg{bits: 8, ref: 0}
	m.fill()
	box := fullBox
	z := zlibRows(40, 30, 8, m.vals, func(int) byte { return 0 })
	hdr := func(w, h, depth int, ct, comp, filt, il byte) []byte {
		return pngChunk("IHDR", cat(u32(uint32(w)), u32(uint32(h)), []byte{byte(depth), ct, comp, filt, il}))
	}
	sig := pngSignature
	idat := pngChunk("IDAT", z)
	iend := pngChunk("IEND", nil)
	badCRC := func() []byte {
		x := append([]byte(nil), idat...)
		x[len(x)-1] ^= 1
		return x
	}()
	flipped := func() []byte {
		x := append([]byte(nil), idat...)
		x[10] ^= 0x55
		return x
	}()
	bogusZ := pngChunk("IDAT", []byte("this is not zlib data"))
	cases := []struct {
		name string
		png  []byte
		want error
	}{
		{"empty", nil, ErrCorrupt},
		{"bad signature", cat([]byte("notapng!"), hdr(40, 30, 8, 0, 0, 0, 0), idat, iend), ErrCorrupt},
		{"ok", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), idat, iend), nil},
		{"truncated header", sig[:5], ErrCorrupt},
		{"chunk header cut", cat(sig, []byte{0, 0, 0}), ErrCorrupt},
		{"huge chunk length", cat(sig, []byte{0x7f, 0xff, 0xff, 0xff}, []byte("IHDRxxxxxxxxxxxxxxxx")), ErrCorrupt},
		{"crc", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), badCRC, iend), ErrCorrupt},
		{"first chunk not IHDR", cat(sig, idat, iend), ErrCorrupt},
		{"duplicate IHDR", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), hdr(40, 30, 8, 0, 0, 0, 0), idat, iend), ErrCorrupt},
		{"short IHDR", cat(sig, pngChunk("IHDR", []byte{1, 2, 3}), idat, iend), ErrCorrupt},
		{"zero width", cat(sig, hdr(0, 30, 8, 0, 0, 0, 0), idat, iend), ErrCorrupt},
		{"depth 4", cat(sig, hdr(40, 30, 4, 0, 0, 0, 0), idat, iend), ErrUnsupported},
		{"colour type 2", cat(sig, hdr(40, 30, 8, 2, 0, 0, 0), idat, iend), ErrUnsupported},
		{"compression method", cat(sig, hdr(40, 30, 8, 0, 1, 0, 0), idat, iend), ErrUnsupported},
		{"filter method", cat(sig, hdr(40, 30, 8, 0, 0, 1, 0), idat, iend), ErrUnsupported},
		{"interlaced", cat(sig, hdr(40, 30, 8, 0, 0, 0, 1), idat, iend), ErrUnsupported},
		{"critical chunk", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), pngChunk("PLTE", []byte{1, 2, 3}), idat, iend), ErrUnsupported},
		{"ancillary chunk ok", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), pngChunk("gAMA", []byte{0, 0, 0, 1}), idat, iend), nil},
		{"split idat ok", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), pngChunk("IDAT", z[:5]), pngChunk("IDAT", z[5:]), iend), nil},
		{"idat not contiguous", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), pngChunk("IDAT", z[:5]), pngChunk("tEXt", []byte("a\x00b")), pngChunk("IDAT", z[5:]), iend), ErrCorrupt},
		{"no idat", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), iend), ErrCorrupt},
		{"no iend", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), idat), ErrCorrupt},
		{"iend with data", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), idat, pngChunk("IEND", []byte{1})), ErrCorrupt},
		{"after iend", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), idat, iend, []byte{0}), ErrCorrupt},
		{"width mismatch", cat(sig, hdr(41, 30, 8, 0, 0, 0, 0), idat, iend), ErrCorrupt},
		{"height mismatch", cat(sig, hdr(40, 31, 8, 0, 0, 0, 0), idat, iend), ErrCorrupt},
		{"depth vs section 5", cat(sig, hdr(40, 30, 16, 0, 0, 0, 0), idat, iend), ErrCorrupt},
		{"not zlib", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), bogusZ, iend), ErrCorrupt},
		{"corrupt zlib body", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), flipped, iend), ErrCorrupt},
		{"truncated zlib", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), pngChunk("IDAT", z[:len(z)/2]), iend), ErrCorrupt},
		{"short image", cat(sig, hdr(40, 31, 8, 0, 0, 0, 0), idat, iend), ErrCorrupt},
		{"unknown filter", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), pngChunk("IDAT", zlibRows(40, 30, 8, m.vals, func(y int) byte {
			if y == 3 {
				return 9
			}
			return 0
		})), iend), ErrCorrupt},
		{"extra image data", cat(sig, hdr(40, 30, 8, 0, 0, 0, 0), pngChunk("IDAT", zlibRows(40, 31, 8, append(append([]uint16(nil), m.vals...), make([]uint16, 40)...), func(int) byte { return 0 })), iend), ErrCorrupt},
	}
	for _, c := range cases {
		b := assemble(209, sec1(), m.sec3(), m.sec4(), m.sec5(), sec6(), section(7, c.png))
		_, err := decode(t, b, rala, box)
		if c.want == nil {
			if err != nil {
				t.Errorf("%s: %v", c.name, err)
			}
		} else if !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
}

func TestReadPNGWindowGuards(t *testing.T) {
	m := msg{bits: 8}
	m.fill()
	p := encodePNG(40, 30, 8, m.vals, func(int) byte { return 0 }, 0)
	if _, err := readPNGWindow(p, 40, 30, 8, 29, 0, 2, 1); !errors.Is(err, ErrBox) {
		t.Fatalf("window outside: %v", err)
	}
	if _, err := readPNGWindow(p, 40, 30, 8, -1, 0, 1, 1); !errors.Is(err, ErrBox) {
		t.Fatalf("negative: %v", err)
	}
}

func TestPaethAndAbs(t *testing.T) {
	cases := [][4]byte{{10, 20, 30, 0}, {50, 10, 5, 0}, {5, 50, 5, 0}, {0, 0, 0, 0}, {100, 90, 80, 0}, {20, 10, 30, 0}}
	for _, c := range cases {
		a, b, cc := c[0], c[1], c[2]
		p := int(a) + int(b) - int(cc)
		best, bd := a, abs(p-int(a))
		if d := abs(p - int(b)); d < bd {
			best, bd = b, d
		}
		if d := abs(p - int(cc)); d < bd {
			best = cc
		}
		if got := paeth(a, b, cc); got != best {
			t.Errorf("paeth(%d,%d,%d) = %d want %d", a, b, cc, got, best)
		}
	}
}

func TestPrecipKind(t *testing.T) {
	cases := map[float32]Kind{
		-3: KindNoCoverage, -1: KindMissing, 0: KindNone,
		1: KindRain, 3: KindSnow, 6: KindConvective, 7: KindConvective,
		10: KindRain, 91: KindRain, 96: KindConvective,
		2: KindUnknown, 4: KindUnknown, 5: KindUnknown, 8: KindUnknown, 9: KindUnknown,
		-2: KindUnknown, 0.5: KindUnknown, 255: KindUnknown, -999: KindUnknown,
	}
	for code, want := range cases {
		if got := PrecipKind(code); got != want {
			t.Errorf("PrecipKind(%v) = %v, want %v", code, got, want)
		}
	}
	if ProductPrecipFlag != (Product{209, 6, 0}) || ProductRALA != rala || ProductRQI != (Product{209, 8, 0}) {
		t.Fatal("product constants")
	}
}

func TestSignMag(t *testing.T) {
	if signMag32(0x80000005) != -5 || signMag32(7) != 7 || signMag16(0x8003) != -3 || signMag16(9) != 9 {
		t.Fatal("sign magnitude")
	}
}
