package grib2

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// gaps marks some values missing: single ones, runs over whole groups, the very
// first ones, and with mode 2 also the second marker.
func gaps(v []int64, mode int) []int64 {
	for i := range v {
		switch {
		case i < 2, i%31 == 5, i > 200 && i < 290:
			v[i] = missing
		case mode == 2 && (i%37 == 9 || i > 500 && i < 590):
			v[i] = missing2
		}
	}
	return v
}

// checker masks out a pattern with long clear runs.
func checker() (mask []bool, set int) {
	mask = make([]bool, synNi*synNj)
	for i := range mask {
		mask[i] = i%5 != 0 && !(i > 300 && i < 460)
		if mask[i] {
			set++
		}
	}
	return mask, set
}

func synthCases() map[string]synth {
	n := synNi * synNj
	mask, set := checker()
	flat := make([]int64, n)
	for i := range flat {
		flat[i] = 7
	}
	c := map[string]synth{
		"simple":       {ref: 250, e: -4, d: 1},
		"simple mask":  {ref: 250, mask: mask, vals: wave(set)},
		"simple flat":  {ref: -3.5, vals: make([]int64, n)},
		"complex":      {tmpl: 2, ref: 250, e: -4},
		"complex mask": {tmpl: 2, mask: mask, vals: wave(set), d: -1},
		"complex flat": {tmpl: 2, vals: flat},
		"lambert":      {tmpl: 3, order: 2, octets: 2, lambert: true, prod: prodUGRD},
		"all masked":   {tmpl: 2, mask: make([]bool, n), vals: []int64{}},
	}
	for order := 1; order <= 2; order++ {
		k := fmt.Sprintf("order %d", order)
		c[k] = synth{tmpl: 3, order: order, octets: 3, ref: 1.5, e: 2, d: 2}
		c[k+" mask"] = synth{tmpl: 3, order: order, octets: 2, mask: mask, vals: wave(set)}
		c[k+" flat"] = synth{tmpl: 3, order: order, octets: 1, vals: flat}
	}
	for mode := 1; mode <= 2; mode++ {
		k := fmt.Sprintf("missing %d", mode)
		c[k+" order 0"] = synth{tmpl: 2, missMode: mode, vals: gaps(wave(n), mode)}
		c[k+" order 1"] = synth{tmpl: 3, order: 1, octets: 2, missMode: mode, vals: gaps(wave(n), mode)}
		c[k+" order 2"] = synth{tmpl: 3, order: 2, octets: 2, missMode: mode, vals: gaps(wave(n), mode)}
	}
	return c
}

// TestSynthetic decodes every value of every packing. With GRIB_DUMP_DIR set
// it also writes the messages and values out, for a check with ecCodes.
func TestSynthetic(t *testing.T) {
	for name, m := range synthCases() {
		data, want := m.build(), m.want()
		f, _, err := findField(data, m.prod)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		for _, step := range []int{1, 7, 400} {
			var need []int
			for i := len(want) - 1; i >= 0; i -= step { // any order will do
				need = append(need, i)
			}
			got, err := f.valuesAt(len(want), need)
			if err != nil {
				t.Errorf("%s: %v", name, err)
				break
			}
			for k, i := range need {
				if !same(got[k], want[i]) {
					t.Errorf("%s step %d: value %d is %v, want %v", name, step, i, got[k], want[i])
					break
				}
			}
		}
		if dir := os.Getenv("GRIB_DUMP_DIR"); dir != "" {
			var raw []byte
			for _, v := range want {
				raw = binary.LittleEndian.AppendUint64(raw, math.Float64bits(v))
			}
			if err := errors.Join(os.WriteFile(filepath.Join(dir, name+".grib2"), data, 0o644),
				os.WriteFile(filepath.Join(dir, name+".f64"), raw, 0o644)); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// TestRealGFS reads a whole GFS message, the wind at 500 mb on 2026-12-28.
// Wanted values are from ecCodes.
func TestRealGFS(t *testing.T) {
	msg := readFile(t, filepath.Join("testdata", "gfs_ugrd500_1deg.grib2"))
	const at44n121w, at44n122w, at45n122w, at45n121w = 10.31439208984375, 10.71439208984375, 13.514392089843751, 11.71439208984375
	pts := []Point{
		{90, 0}, {44, -121}, {44, 239}, {45, 238}, {-90, -1}, {0, 0}, {0, 359}, {-33, 151},
		{0, 359.5},      // between the last column and the first
		{44.25, -121.5}, // inside a cell
	}
	want := []float64{
		14.414392089843751, at44n121w, at44n121w, at45n122w, 4.01439208984375, -11.58560791015625, -10.08560791015625, 6.4143920898437505,
		(-11.58560791015625 - 10.08560791015625) / 2,
		0.75*(at44n121w+at44n122w)/2 + 0.25*(at45n121w+at45n122w)/2,
	}
	pv, err := DecodePoints(msg, prodUGRD, pts)
	if err != nil {
		t.Fatal(err)
	}
	for i := range want {
		if math.Abs(pv.Values[i]-want[i]) > 1e-9 {
			t.Errorf("%v: got %v want %v", pts[i], pv.Values[i], want[i])
		}
		if pv.WindAngle[i] != 0 {
			t.Errorf("wind angle %v on a lat/lon grid", pv.WindAngle[i])
		}
	}
	if !pv.RefTime.Equal(time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)) || pv.Forecast != 9*time.Hour ||
		pv.Surface != (Surface{100, 50000}) || pv.Product != prodUGRD {
		t.Errorf("header %+v", pv)
	}
}

// TestLambert checks places on the HRRR grid against ecCodes.
func TestLambert(t *testing.T) {
	g, err := parseGrid(lambertSection(1799, 1059))
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		i, j     int
		lat, lon float64
	}{
		{0, 0, 21.138123000, 237.280472000},
		{1798, 0, 21.140546625, 287.710281509},
		{0, 1058, 47.838623499, 225.904520266},
		{1798, 1058, 47.842195022, 299.082807228},
		{900, 530, 38.524222027, 262.528505446},
		{400, 800, 44.411496141, 243.618396931},
		{1200, 300, 31.913406806, 272.016726443},
	} {
		for _, lon := range []float64{c.lon, c.lon - 360} {
			x, y := g.locate(Point{c.lat, lon})
			if math.Abs(x-float64(c.i)) > 1e-5 || math.Abs(y-float64(c.j)) > 1e-5 {
				t.Errorf("%d,%d found at %g,%g", c.i, c.j, x, y)
			}
		}
	}

	// A wind along the grid's column must point the way the column runs on the
	// map. Near Bend that is well off north.
	p := Point{44.05, -121.32}
	x, y := g.locate(p)
	q := nudge(g, x, y+1)
	east, north := RotateWind(0, 1, g.windAngle(p))
	wantEast, wantNorth := (q.Lon-p.Lon)*math.Cos(p.Lat*math.Pi/180), q.Lat-p.Lat
	if d := math.Atan2(east, north) - math.Atan2(wantEast, wantNorth); math.Abs(d) > 1e-3 {
		t.Errorf("wind angle is off by %g rad", d)
	}

	// rows that run south, and two standard parallels
	sec := lambertSection(100, 100)
	sec[64] = 0
	copy(sec[69:], sm32(50))
	if g, err = parseGrid(sec); err != nil {
		t.Fatal(err)
	}
	if _, y := g.locate(Point{20.5, -122}); y < 0 {
		t.Errorf("south of the first row is row %g", y)
	}
	// the scale is true on both standard parallels
	for _, lat := range []float64{38.5, 50} {
		_, y0 := g.project(Point{lat - 0.01, -97.5})
		_, y1 := g.project(Point{lat + 0.01, -97.5})
		if s := (y1 - y0) / (6371229 * 0.02 * math.Pi / 180); math.Abs(s-1) > 1e-5 {
			t.Errorf("scale at %g is %g", lat, s)
		}
	}
}

// nudge finds the place at column x and row y by search.
func nudge(g *grid, x, y float64) Point {
	p := Point{44, -121}
	for range 50 {
		px, py := g.locate(p)
		ax, ay := g.locate(Point{p.Lat + 1e-4, p.Lon})
		bx, by := g.locate(Point{p.Lat, p.Lon + 1e-4})
		a, b, c, d := (ax-px)/1e-4, (bx-px)/1e-4, (ay-py)/1e-4, (by-py)/1e-4
		det := a*d - b*c
		p.Lat += (d*(x-px) - b*(y-py)) / det
		p.Lon += (a*(y-py) - c*(x-px)) / det
	}
	return p
}

func TestRotateWind(t *testing.T) {
	e, n := RotateWind(3, 4, math.Pi/2)
	if math.Abs(e-4) > 1e-12 || math.Abs(n+3) > 1e-12 {
		t.Errorf("got %v %v", e, n)
	}
}

func TestDecodePointsLambert(t *testing.T) {
	m := synth{tmpl: 3, order: 2, octets: 2, lambert: true, prod: prodUGRD}
	pv, err := DecodePoints(m.build(), prodUGRD, []Point{{21.138123, 237.280472}, {21.5, -122}})
	if err != nil {
		t.Fatal(err)
	}
	if math.Abs(pv.Values[0]-m.want()[0]) > 1e-3 {
		t.Errorf("corner %v, want %v", pv.Values[0], m.want()[0])
	}
	if a := pv.WindAngle[1] * 180 / math.Pi; math.Abs(a- -24.5*math.Sin(38.5*math.Pi/180)) > 1e-9 {
		t.Errorf("wind angle %v degrees", a)
	}
	// winds that already point east and north
	data := m.build()
	at := 16 + len(sec1())
	data[at+46] = 0
	if pv, err = DecodePoints(data, prodUGRD, []Point{{21.5, -122}}); err != nil || pv.WindAngle[0] != 0 {
		t.Errorf("true winds: angle %v, %v", pv, err)
	}
}

func TestMissingNeighbour(t *testing.T) {
	v := wave(synNi * synNj)
	v[5*synNi+5] = missing
	m := synth{tmpl: 2, missMode: 1, vals: v}
	// first row is 60 N, first column 230 E
	pv, err := DecodePoints(m.build(), Product{}, []Point{{54.5, 235.5}, {54.5, 236.5}, {54, 235}, {55, 235}, {60, 269}, {31, 230}})
	if err != nil {
		t.Fatal(err)
	}
	for i, nan := range []bool{true, false, false, true, false, false} {
		if math.IsNaN(pv.Values[i]) != nan {
			t.Errorf("point %d is %v", i, pv.Values[i])
		}
	}
}

// TestSeveralFields packs two winds in one message as HRRR does in some files.
func TestSeveralFields(t *testing.T) {
	mask, set := checker()
	u := synth{prod: prodUGRD, tmpl: 3, order: 2, octets: 2, mask: mask, vals: wave(set)}
	v := synth{prod: prodVGRD, tmpl: 3, order: 1, octets: 2, mask: mask, vals: wave(set), ref: 100, reuse: true}
	w := synth{prod: prodTMP, vals: wave(synNi * synNj), ref: 5}
	data := assemble(0, sec1(), u.sec3(), u.fieldSections(), v.fieldSections(), section(2, []byte{1}), w.sec3(), w.fieldSections())
	pts := []Point{{59, 231}, {55.5, 240.5}}
	for _, m := range []synth{u, v, w} {
		pv, err := DecodePoints(data, m.prod, pts)
		if err != nil {
			t.Fatal(m.prod, err)
		}
		if want := m.want()[synNi+1]; !same(pv.Values[0], want) {
			t.Errorf("%v: got %v want %v", m.prod, pv.Values[0], want)
		}
	}
	if _, err := DecodePoints(data, prodRH, pts); !errors.Is(err, ErrProduct) {
		t.Errorf("absent product: %v", err)
	}
	bad := assemble(0, sec1(), v.sec3(), v.fieldSections())
	if _, err := DecodePoints(bad, prodVGRD, pts); !errors.Is(err, ErrCorrupt) {
		t.Errorf("reused bitmap without one before: %v", err)
	}
}

func TestSpecialFields(t *testing.T) {
	// no groups at all: a constant field
	m := synth{tmpl: 2, ref: 12.5}
	data := m.build()
	at := 16 + len(sec1()) + len(m.sec3()) + len(prodSection(m.prod))
	copy(data[at+31:], u32(0))
	pv, err := DecodePoints(data, Product{}, []Point{{50, 240}})
	if err != nil || pv.Values[0] != 12.5 {
		t.Errorf("constant field: %+v, %v", pv, err)
	}

	d, s, err := parseProduct(section(4, u16(0), u16(0), []byte{0, 0, 2, 0, 0, 0, 0, 0, 0}, u32(1<<31|90),
		[]byte{104, 0x81}, u32(3), []byte{255, 0}, u32(0)))
	if err != nil || d != -90*time.Minute || s != (Surface{104, 30}) {
		t.Errorf("minutes and a negative scale: %v %v %v", d, s, err)
	}
}

// edit returns the plain test message with bytes of one section changed.
func edit(m synth, sec, off int, b ...byte) []byte {
	data := m.build()
	pos := 16
	for int(data[pos+4]) != sec {
		pos += int(be32(data[pos:]))
	}
	copy(data[pos+off:], b)
	return data
}

func TestDecodePointsErrors(t *testing.T) {
	simple, cplx := synth{}, synth{tmpl: 3, order: 2, octets: 2}
	lam := synth{lambert: true}
	mask, set := checker()
	masked := synth{mask: mask, vals: wave(set)}
	plain := simple.build()
	repr, body := (&synth{vals: wave(synNi * synNj)}).pack()
	cases := []struct {
		name string
		data []byte
		want error
	}{
		{"empty", nil, ErrCorrupt},
		{"magic", append([]byte("JUNK"), plain[4:]...), ErrCorrupt},
		{"edition", append(append([]byte{}, plain[:7]...), append([]byte{1}, plain[8:]...)...), ErrUnsupported},
		{"extra byte", append(append([]byte{}, plain...), 0), ErrCorrupt},
		{"no sections", assemble(0), ErrCorrupt},
		{"no data", assemble(0, sec1()), ErrCorrupt},
		{"order", assemble(0, sec1(), sec6()), ErrCorrupt},
		{"date", edit(simple, 1, 14, 13), ErrCorrupt},
		{"short 4", assemble(0, sec1(), simple.sec3(), section(4, []byte{0})), ErrCorrupt},
		{"short 6", assemble(0, sec1(), simple.sec3(), prodSection(Product{}), section(5), section(6)), ErrCorrupt},
		{"bitmap 1", edit(simple, 6, 5, 1), ErrUnsupported},
		{"product template", edit(simple, 4, 8, 8), ErrUnsupported},
		{"product length", assemble(0, sec1(), simple.sec3(), section(4, make([]byte, 20)), section(5), sec6(), section(7)), ErrCorrupt},
		{"time unit", edit(simple, 4, 17, 3), ErrUnsupported},
		{"time", edit(simple, 4, 18, u32(5e6)...), ErrCorrupt},
		{"short 3", assemble(0, sec1(), section(3), prodSection(Product{}), section(5), sec6(), section(7)), ErrCorrupt},
		{"grid template", edit(simple, 3, 13, 40), ErrUnsupported},
		{"grid points", edit(simple, 3, 6, u32(9)...), ErrCorrupt},

		{"lambert length", assemble(0, sec1(), section(3, []byte{0, 0, 0, 0, 0, 0, 0, 0, 30}), prodSection(Product{}), section(5), sec6(), section(7)), ErrCorrupt},
		{"lambert source", edit(lam, 3, 5, 1), ErrUnsupported},
		{"lambert earth", edit(lam, 3, 14, 4), ErrUnsupported},
		{"lambert radius", edit(lam, 3, 14, 1, 0, 0, 0, 0, 9), ErrCorrupt},
		{"lambert points", edit(lam, 3, 6, u32(9)...), ErrCorrupt},
		{"lambert pole", edit(lam, 3, 63, 0x80), ErrUnsupported},
		{"lambert scan", edit(lam, 3, 64, 0x80), ErrUnsupported},
		{"lambert step", edit(lam, 3, 55, u32(0)...), ErrCorrupt},
		{"lambert parallel", edit(lam, 3, 65, sm32(-30)...), ErrUnsupported},
		{"lambert scale", edit(lam, 3, 47, sm32(20)...), ErrUnsupported},
		{"lambert corner", edit(lam, 3, 38, sm32(90)...), ErrCorrupt},

		{"short 5", assemble(0, sec1(), simple.sec3(), prodSection(Product{}), section(5), sec6(), section(7)), ErrCorrupt},
		{"data template", edit(simple, 5, 10, 40), ErrUnsupported},
		{"data template length", edit(simple, 5, 10, 2), ErrCorrupt},
		{"value count", edit(simple, 5, 5, u32(1<<30)...), ErrCorrupt},
		{"value count off by one", edit(simple, 5, 5, u32(1201)...), ErrCorrupt},
		{"reference", edit(simple, 5, 11, 0x7f, 0xc0), ErrCorrupt},
		{"scale", edit(simple, 5, 15, 1), ErrCorrupt},
		{"bits", edit(simple, 5, 19, 33), ErrCorrupt},
		{"data length", edit(simple, 5, 19, 32), ErrCorrupt},
		{"bitmap count", edit(masked, 6, 6, 0xff), ErrCorrupt},
		{"bitmap length", assemble(0, sec1(), simple.sec3(), prodSection(Product{}), repr, section(6, []byte{0, 1}), section(7, body)), ErrCorrupt},

		{"splitting", edit(cplx, 5, 21, 0), ErrUnsupported},
		{"missing mode", edit(cplx, 5, 22, 3), ErrUnsupported},
		{"groups", edit(cplx, 5, 31, u32(5000)...), ErrCorrupt},
		{"many groups", edit(cplx, 5, 31, u32(1200)...), ErrCorrupt},
		{"width bits", edit(cplx, 5, 36, 40), ErrCorrupt},
		{"group width", edit(cplx, 5, 35, 33), ErrCorrupt},
		{"group width past the end", edit(cplx, 5, 35, 9), ErrCorrupt},
		{"group length", edit(cplx, 5, 37, u32(70)...), ErrCorrupt},
		{"last length", edit(cplx, 5, 42, u32(0)...), ErrCorrupt},
		{"diff order", edit(cplx, 5, 47, 3), ErrUnsupported},
		{"octets", edit(cplx, 5, 48, 5), ErrCorrupt},
	}
	for _, c := range cases {
		_, err := DecodePoints(c.data, Product{}, []Point{{50, 240}})
		if errors.Is(err, ErrBox) { // the Lambert test grid lies elsewhere
			_, err = DecodePoints(c.data, Product{}, []Point{{21.5, -122}})
		}
		if !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
	for _, p := range []Point{{61, 240}, {50, 229}, {50, 270}, {math.NaN(), 240}, {50, math.Inf(1)}, {91, 0}} {
		if _, err := DecodePoints(plain, Product{}, []Point{p}); !errors.Is(err, ErrBox) {
			t.Errorf("point %v: %v", p, err)
		}
	}
	tiny := (&msg{ni: 1, nj: 5, la1: 60, lo1: 230, dx: 1, dy: 1}).sec3()
	if _, err := parseGrid(tiny); !errors.Is(err, ErrUnsupported) {
		t.Errorf("one column: %v", err)
	}
}

// TestDamaged cuts every message short and flips its bits. Nothing may panic,
// and a cut message must never decode.
func TestDamaged(t *testing.T) {
	msgs := [][]byte{}
	for _, m := range synthCases() {
		msgs = append(msgs, m.build())
	}
	pts := []Point{{21.5, -122}, {50, 240}}
	for _, data := range msgs {
		prod := Product{0, 0, 0}
		if _, _, err := findField(data, prod); err != nil {
			prod = prodUGRD
		}
		try := func(b []byte) (err error) {
			for _, p := range pts {
				if _, err = DecodePoints(b, prod, []Point{p}); err == nil {
					return nil
				}
			}
			return err
		}
		if err := try(data); err != nil {
			t.Fatal(err)
		}
		for n := range data {
			if n > 400 && n < len(data)-20 && n%17 != 0 {
				continue
			}
			if try(data[:n]) == nil {
				t.Fatalf("decoded %d of %d bytes", n, len(data))
			}
			// again with an indicator length that fits the cut
			if n >= 20 {
				cut := append([]byte(nil), data[:n]...)
				binary.BigEndian.PutUint64(cut[8:], uint64(n))
				if try(cut) == nil {
					t.Fatalf("decoded %d of %d bytes with a matching length", n, len(data))
				}
			}
		}
		for i := range data {
			if i > 400 && i%13 != 0 {
				continue
			}
			for bit := range 8 {
				data[i] ^= 1 << bit
				try(data)
				data[i] ^= 1 << bit
			}
		}
	}
}

func FuzzDecodePoints(f *testing.F) {
	for _, m := range synthCases() {
		f.Add(m.build())
	}
	f.Add([]byte("GRIB"))
	pts := []Point{{21.5, -122}, {50, 240}, {44.05, -121.32}}
	f.Fuzz(func(t *testing.T, data []byte) {
		for _, prod := range []Product{{}, prodUGRD} {
			for i := range pts {
				pv, err := DecodePoints(data, prod, pts[i:i+1])
				if err == nil && (len(pv.Values) != 1 || len(pv.WindAngle) != 1) {
					t.Fatalf("%d values for one point", len(pv.Values))
				}
			}
			// every value of whatever got through
			fd, _, err := findField(data, prod)
			if err != nil {
				continue
			}
			if g, err := parseGrid(fd.grid); err == nil && g.ni*g.nj <= 1<<16 {
				need := make([]int, g.ni*g.nj)
				for i := range need {
					need[i] = i
				}
				fd.valuesAt(len(need), need)
			}
		}
	})
}
