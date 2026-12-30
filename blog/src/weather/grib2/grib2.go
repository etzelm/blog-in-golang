// Package grib2 decodes a small window out of an MRMS GRIB2 message.
//
// It understands exactly what NOAA MRMS publishes: edition 2, a regular
// lat/lon grid (template 3.0), PNG packed data (template 5.41) and no bitmap.
// Everything else is rejected with an error. The package uses the Go standard
// library only, never panics on bad input and never sizes an allocation from a
// header value without a limit check first.
package grib2

import (
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"math"
	"time"
)

// Errors returned by DecodeSubset. They are wrapped with detail, so test with
// errors.Is.
var (
	ErrCorrupt     = errors.New("grib2: corrupt or truncated message")
	ErrUnsupported = errors.New("grib2: unsupported message layout")
	ErrProduct     = errors.New("grib2: unexpected product")
	ErrTooLarge    = errors.New("grib2: input exceeds size limit")
	ErrBox         = errors.New("grib2: box not inside the grid")
)

// Product identifies a GRIB2 parameter by discipline, category and number.
type Product struct {
	Discipline, Category, Number uint8
}

// Box is a window on the source grid. North and West are the outer edges of
// the north-west cell (degrees, West may be negative or 0-360). The window is
// Rows cells south and Cols cells east of that corner. Edges are snapped to the
// nearest cell edge.
type Box struct {
	North, West float64
	Rows, Cols  int
}

// Limits bounds the work done for one message. Zero fields use the defaults.
type Limits struct {
	// MaxDecompressed caps the gunzipped message size in bytes.
	MaxDecompressed int64
	// MaxCells caps Box.Rows*Box.Cols.
	MaxCells int
}

// DefaultLimits returns the limits used for zero fields.
func DefaultLimits() Limits {
	return Limits{MaxDecompressed: 32 << 20, MaxCells: 1 << 20}
}

// Grid is the decoded window, row-major from north to south, west to east.
// North and West are the outer edges of the north-west cell (West in
// -180..180). DLat and DLon are the positive cell sizes in degrees. Missing
// and no-coverage cells keep their raw product codes.
type Grid struct {
	Rows, Cols  int
	North, West float64
	DLat, DLon  float64
	Values      []float32
	RefTime     time.Time
	Product     Product
}

// At returns the value of the cell holding lat/lon (lon -180..180 or 0-360).
func (g *Grid) At(lat, lon float64) (float32, bool) {
	if g == nil || g.DLat <= 0 || g.DLon <= 0 {
		return 0, false
	}
	r := math.Floor((g.North - lat) / g.DLat)
	dl := math.Mod(lon-g.West, 360)
	if dl < 0 {
		dl += 360
	}
	c := math.Floor(dl / g.DLon)
	if !(r >= 0 && r < float64(g.Rows) && c >= 0 && c < float64(g.Cols)) {
		return 0, false
	}
	return g.Values[int(r)*g.Cols+int(c)], true
}

// DecodeSubset reads a gzipped GRIB2 stream and returns the window box. The
// message must hold exactly the product want.
func DecodeSubset(r io.Reader, want Product, box Box, limits Limits) (*Grid, error) {
	d := DefaultLimits()
	if limits.MaxDecompressed <= 0 {
		limits.MaxDecompressed = d.MaxDecompressed
	}
	if limits.MaxCells <= 0 {
		limits.MaxCells = d.MaxCells
	}
	if box.Rows <= 0 || box.Cols <= 0 || box.Rows > limits.MaxCells || box.Cols > limits.MaxCells ||
		box.Rows > limits.MaxCells/box.Cols {
		return nil, fmt.Errorf("%w: bad box size %dx%d", ErrBox, box.Rows, box.Cols)
	}
	if r == nil {
		return nil, fmt.Errorf("%w: nil reader", ErrCorrupt)
	}
	zr, err := gzip.NewReader(r)
	if err != nil {
		return nil, fmt.Errorf("%w: gzip: %v", ErrCorrupt, err)
	}
	data, err := io.ReadAll(io.LimitReader(zr, limits.MaxDecompressed+1))
	if err != nil {
		return nil, fmt.Errorf("%w: gzip: %v", ErrCorrupt, err)
	}
	if int64(len(data)) > limits.MaxDecompressed {
		return nil, fmt.Errorf("%w: more than %d bytes after gunzip", ErrTooLarge, limits.MaxDecompressed)
	}
	return decodeMessage(data, want, box)
}

type gridDef struct {
	ni, nj     int
	la1, lo1   float64 // centre of the first point, lon in 0..360
	dLat, dLon float64
	reference  float32
	binE, decD int
	bits       int
	refTime    time.Time
	pngPayload []byte
}

func be16(b []byte) uint16 { return uint16(b[0])<<8 | uint16(b[1]) }
func be32(b []byte) uint32 {
	return uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
}

// signMag32 and signMag16 decode GRIB2 sign and magnitude integers.
func signMag32(u uint32) int64 {
	if u&0x80000000 != 0 {
		return -int64(u & 0x7fffffff)
	}
	return int64(u)
}

func signMag16(u uint16) int {
	if u&0x8000 != 0 {
		return -int(u & 0x7fff)
	}
	return int(u)
}

func corrupt(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrCorrupt, fmt.Sprintf(format, a...))
}

func unsupported(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrUnsupported, fmt.Sprintf(format, a...))
}

func decodeMessage(data []byte, want Product, box Box) (*Grid, error) {
	if len(data) < 20 {
		return nil, corrupt("message shorter than the fixed headers (%d bytes)", len(data))
	}
	if string(data[:4]) != "GRIB" {
		return nil, corrupt("missing GRIB magic")
	}
	if data[7] != 2 {
		return nil, unsupported("GRIB edition %d", data[7])
	}
	if data[6] != want.Discipline {
		return nil, fmt.Errorf("%w: discipline %d, want %d", ErrProduct, data[6], want.Discipline)
	}
	var total uint64
	for _, b := range data[8:16] {
		total = total<<8 | uint64(b)
	}
	if total != uint64(len(data)) {
		return nil, corrupt("indicator length %d does not match message length %d", total, len(data))
	}

	var g gridDef
	last := 0
	pos := 16
	for {
		if len(data)-pos < 4 {
			return nil, corrupt("truncated before end marker")
		}
		if string(data[pos:pos+4]) == "7777" {
			if pos+4 != len(data) {
				return nil, corrupt("%d bytes after end marker", len(data)-pos-4)
			}
			if last != 7 {
				return nil, corrupt("end marker before data section")
			}
			break
		}
		if len(data)-pos < 5 {
			return nil, corrupt("truncated section header")
		}
		l := int(be32(data[pos:]))
		n := int(data[pos+4])
		if l < 5 || l > len(data)-pos || l < 0 {
			return nil, corrupt("section %d length %d out of range", n, l)
		}
		sec := data[pos : pos+l]
		if !sectionAllowed(last, n) {
			return nil, unsupported("section %d after section %d (only a single field is supported)", n, last)
		}
		var err error
		switch n {
		case 1:
			err = parseSection1(sec, &g)
		case 2:
			// local use section, ignored
		case 3:
			err = parseSection3(sec, &g)
		case 4:
			err = parseSection4(sec, data[6], want)
		case 5:
			err = parseSection5(sec, &g)
		case 6:
			if l != 6 || sec[5] != 255 {
				err = unsupported("bitmap indicator %d (only 255, no bitmap)", sec[5])
			}
		case 7:
			g.pngPayload = sec[5:]
		}
		if err != nil {
			return nil, err
		}
		last = n
		pos += l
	}

	r0, c0, north, west, err := g.window(box)
	if err != nil {
		return nil, err
	}
	raw, err := readPNGWindow(g.pngPayload, g.ni, g.nj, g.bits, r0, c0, box.Rows, box.Cols)
	if err != nil {
		return nil, err
	}
	scale := math.Ldexp(1, g.binE)
	div := math.Pow(10, float64(g.decD))
	out := make([]float32, len(raw))
	for i, x := range raw {
		out[i] = float32((float64(g.reference) + float64(x)*scale) / div)
	}
	if west > 180 {
		west -= 360
	}
	return &Grid{
		Rows: box.Rows, Cols: box.Cols,
		North: north, West: west,
		DLat: g.dLat, DLon: g.dLon,
		Values:  out,
		RefTime: g.refTime,
		Product: want,
	}, nil
}

// sectionAllowed enforces the order 1, [2], 3, 4, 5, 6, 7 for one field.
func sectionAllowed(last, n int) bool {
	switch last {
	case 0:
		return n == 1
	case 1:
		return n == 2 || n == 3
	case 2:
		return n == 3
	case 3, 4, 5, 6:
		return n == last+1
	}
	return false
}

func parseSection1(sec []byte, g *gridDef) error {
	if len(sec) < 21 {
		return corrupt("section 1 too short (%d)", len(sec))
	}
	y, mo, d := int(be16(sec[12:])), int(sec[14]), int(sec[15])
	h, mi, s := int(sec[16]), int(sec[17]), int(sec[18])
	t := time.Date(y, time.Month(mo), d, h, mi, s, 0, time.UTC)
	if t.Year() != y || int(t.Month()) != mo || t.Day() != d || t.Hour() != h || t.Minute() != mi || t.Second() != s {
		return corrupt("invalid reference time %04d-%02d-%02d %02d:%02d:%02d", y, mo, d, h, mi, s)
	}
	g.refTime = t
	return nil
}

func parseSection3(sec []byte, g *gridDef) error {
	if len(sec) < 14 {
		return corrupt("section 3 too short (%d)", len(sec))
	}
	if sec[5] != 0 {
		return unsupported("grid definition source %d", sec[5])
	}
	if sec[10] != 0 || sec[11] != 0 {
		return unsupported("optional point lists in section 3")
	}
	if t := be16(sec[12:]); t != 0 {
		return unsupported("grid template 3.%d (only 3.0 regular lat/lon)", t)
	}
	if len(sec) != 72 {
		return corrupt("section 3.0 length %d, want 72", len(sec))
	}
	npts := int64(be32(sec[6:]))
	ni, nj := int64(be32(sec[30:])), int64(be32(sec[34:]))
	if ni <= 0 || nj <= 0 || ni > 1<<20 || nj > 1<<20 || ni*nj != npts {
		return corrupt("grid size %dx%d with %d points", ni, nj, npts)
	}
	unit := 1e-6
	basic, sub := be32(sec[38:]), be32(sec[42:])
	if basic != 0 && sub != 0 && sub != 0xffffffff {
		unit = float64(basic) / float64(sub)
	}
	la1 := float64(signMag32(be32(sec[46:]))) * unit
	lo1 := float64(signMag32(be32(sec[50:]))) * unit
	la2 := float64(signMag32(be32(sec[55:]))) * unit
	lo2 := float64(signMag32(be32(sec[59:]))) * unit
	dx := float64(be32(sec[63:])) * unit
	dy := float64(be32(sec[67:])) * unit
	if sec[54]&0x30 != 0x30 {
		return unsupported("resolution flags %#x: increments not given", sec[54])
	}
	if sec[71] != 0 {
		return unsupported("scanning mode %#x (only 0: west to east, north to south)", sec[71])
	}
	if !(dx > 0 && dy > 0 && dx <= 90 && dy <= 90) {
		return corrupt("grid increments %g x %g", dx, dy)
	}
	if math.Abs(la1) > 90 || math.Abs(la2) > 90 || math.Abs(lo1) > 360 || math.Abs(lo2) > 360 {
		return corrupt("grid corner out of range")
	}
	const tol = 1e-3
	if math.Abs(la1-float64(nj-1)*dy-la2) > tol || la2 < -90 {
		return corrupt("grid latitudes %g..%g inconsistent with %d rows of %g", la1, la2, nj, dy)
	}
	spanLon := math.Mod(lo2-lo1+720, 360)
	if math.Abs(spanLon-float64(ni-1)*dx) > tol || float64(ni-1)*dx >= 360 {
		return corrupt("grid longitudes %g..%g inconsistent with %d columns of %g", lo1, lo2, ni, dx)
	}
	g.ni, g.nj = int(ni), int(nj)
	g.la1, g.lo1 = la1, math.Mod(lo1+720, 360)
	g.dLat, g.dLon = dy, dx
	return nil
}

func parseSection4(sec []byte, discipline uint8, want Product) error {
	if len(sec) < 11 {
		return corrupt("section 4 too short (%d)", len(sec))
	}
	if t := be16(sec[7:]); t != 0 {
		return unsupported("product template 4.%d (only 4.0)", t)
	}
	if len(sec) != 34 {
		return corrupt("section 4.0 length %d, want 34", len(sec))
	}
	got := Product{discipline, sec[9], sec[10]}
	if got != want {
		return fmt.Errorf("%w: got %d/%d/%d, want %d/%d/%d", ErrProduct,
			got.Discipline, got.Category, got.Number, want.Discipline, want.Category, want.Number)
	}
	return nil
}

func parseSection5(sec []byte, g *gridDef) error {
	if len(sec) < 11 {
		return corrupt("section 5 too short (%d)", len(sec))
	}
	if t := be16(sec[9:]); t != 41 {
		return unsupported("data representation template 5.%d (only 5.41 PNG)", t)
	}
	if len(sec) != 21 {
		return corrupt("section 5.41 length %d, want 21", len(sec))
	}
	if int64(be32(sec[5:])) != int64(g.ni)*int64(g.nj) {
		return corrupt("section 5 data point count %d does not match the grid", be32(sec[5:]))
	}
	g.reference = math.Float32frombits(be32(sec[11:]))
	if math.IsNaN(float64(g.reference)) || math.IsInf(float64(g.reference), 0) {
		return corrupt("non-finite reference value")
	}
	g.binE = signMag16(be16(sec[15:]))
	g.decD = signMag16(be16(sec[17:]))
	if g.binE < -60 || g.binE > 60 || g.decD < -30 || g.decD > 30 {
		return corrupt("scale factors E=%d D=%d out of range", g.binE, g.decD)
	}
	g.bits = int(sec[19])
	if g.bits != 8 && g.bits != 16 {
		return unsupported("%d bits per value (only 8 or 16)", g.bits)
	}
	return nil
}

// window converts a box into source grid indices. north and west are the outer
// edges of the north-west cell of the window, west in 0..360.
func (g *gridDef) window(box Box) (r0, c0 int, north, west float64, err error) {
	if math.IsNaN(box.North) || math.IsNaN(box.West) || math.Abs(box.North) > 90 || math.Abs(box.West) > 720 {
		return 0, 0, 0, 0, fmt.Errorf("%w: bad box corner %g,%g", ErrBox, box.North, box.West)
	}
	gridNorth := g.la1 + g.dLat/2
	gridWest := g.lo1 - g.dLon/2
	w := math.Mod(box.West+720, 360)
	rf := math.Round((gridNorth - box.North) / g.dLat)
	cf := math.Round((w - gridWest) / g.dLon)
	if !(rf >= 0 && cf >= 0 && rf < float64(g.nj) && cf < float64(g.ni)) {
		return 0, 0, 0, 0, fmt.Errorf("%w: corner %g,%g is outside the grid", ErrBox, box.North, box.West)
	}
	r0, c0 = int(rf), int(cf)
	if box.Rows > g.nj-r0 || box.Cols > g.ni-c0 {
		return 0, 0, 0, 0, fmt.Errorf("%w: %dx%d window at row %d col %d runs off the %dx%d grid",
			ErrBox, box.Rows, box.Cols, r0, c0, g.nj, g.ni)
	}
	return r0, c0, gridNorth - float64(r0)*g.dLat, gridWest + float64(c0)*g.dLon, nil
}
