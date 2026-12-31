package grib2

import (
	"fmt"
	"math"
	"time"
)

// Point is a place to read a field at. Lon may be -180..180 or 0..360.
type Point struct {
	Lat, Lon float64
}

// Surface is a fixed surface of code table 4.5, such as type 100, an isobaric
// surface with Value in Pa. Value is 0 for surfaces without one, like the
// ground or a cloud base.
type Surface struct {
	Type  uint8
	Value float64
}

// PointValues holds one field read at the requested points.
type PointValues struct {
	Product  Product
	RefTime  time.Time
	Forecast time.Duration // the field is valid at RefTime.Add(Forecast)
	Surface  Surface
	// Values are interpolated between the four grid points around each point,
	// NaN when one that counts is missing.
	Values []float64
	// WindAngle is the angle in radians to give RotateWind for a wind at each
	// point. It is 0 when the file's winds already point true east and north.
	WindAngle []float64
}

// RotateWind turns the wind components of a file into true east and north
// components. angle is PointValues.WindAngle at the same point.
func RotateWind(u, v, angle float64) (east, north float64) {
	s, c := math.Sincos(angle)
	return u*c + v*s, v*c - u*s
}

// maxPoints caps the grid size, and with it the time one message can take.
// HRRR has 1.9 million points, the 0.25 degree GFS 1 million.
const maxPoints = 1 << 24

// field holds the sections of one field. They alias the message.
type field struct {
	grid, prod, repr, bitmap, data []byte
}

// DecodePoints reads one bare GRIB2 message (not gzipped) and returns its field
// want at each point. A message may hold several fields, then the first one
// with that product is used. A point outside the grid gives ErrBox.
//
// Supported are the grid templates 3.0 and 3.30, product template 4.0 and the
// data templates 5.0, 5.2 and 5.3, with or without a bitmap.
func DecodePoints(msg []byte, want Product, pts []Point) (*PointValues, error) {
	f, refTime, err := findField(msg, want)
	if err != nil {
		return nil, err
	}
	out := &PointValues{Product: want, RefTime: refTime}
	if out.Forecast, out.Surface, err = parseProduct(f.prod); err != nil {
		return nil, err
	}
	g, err := parseGrid(f.grid)
	if err != nil {
		return nil, err
	}
	// The four neighbours of every point, and the weight of each.
	need := make([]int, 0, 4*len(pts))
	weight := make([]float64, 0, 4*len(pts))
	angles := make([]float64, len(pts))
	for k, p := range pts {
		if !(math.Abs(p.Lat) <= 90 && math.Abs(p.Lon) <= 360) {
			return nil, fmt.Errorf("%w: bad point %g,%g", ErrBox, p.Lat, p.Lon)
		}
		x, y := g.locate(p)
		x0, x1, fx, okx := cell(x, g.ni, g.wrap)
		y0, y1, fy, oky := cell(y, g.nj, false)
		if !okx || !oky {
			return nil, fmt.Errorf("%w: point %g,%g", ErrBox, p.Lat, p.Lon)
		}
		need = append(need, y0*g.ni+x0, y0*g.ni+x1, y1*g.ni+x0, y1*g.ni+x1)
		weight = append(weight, (1-fx)*(1-fy), fx*(1-fy), (1-fx)*fy, fx*fy)
		angles[k] = g.windAngle(p)
	}
	vals, err := f.valuesAt(g.ni*g.nj, need)
	if err != nil {
		return nil, err
	}
	out.Values, out.WindAngle = make([]float64, len(pts)), angles
	for i, w := range weight {
		if w != 0 {
			out.Values[i/4] += w * vals[i]
		}
	}
	return out, nil
}

// findField walks all sections and returns the first field with product want.
func findField(msg []byte, want Product) (f field, refTime time.Time, err error) {
	fail := func(err error) (field, time.Time, error) { return field{}, time.Time{}, err }
	if len(msg) < 20 {
		return fail(corrupt("message shorter than the fixed headers (%d bytes)", len(msg)))
	}
	if string(msg[:4]) != "GRIB" {
		return fail(corrupt("missing GRIB magic"))
	}
	if msg[7] != 2 {
		return fail(unsupported("GRIB edition %d", msg[7]))
	}
	if total := uint64(be32(msg[8:]))<<32 | uint64(be32(msg[12:])); total != uint64(len(msg)) {
		return fail(corrupt("indicator length %d does not match message length %d", total, len(msg)))
	}
	var g gridDef
	var cur field
	var ownBitmap []byte
	var seen Product
	found := false
	last, pos := 0, 16
	for {
		if len(msg)-pos < 4 {
			return fail(corrupt("truncated before end marker"))
		}
		if string(msg[pos:pos+4]) == "7777" {
			break
		}
		if len(msg)-pos < 5 {
			return fail(corrupt("truncated section header"))
		}
		l, n := int64(be32(msg[pos:])), int(msg[pos+4])
		if l < 5 || l > int64(len(msg)-pos) {
			return fail(corrupt("section %d length %d out of range", n, l))
		}
		// Sections 2 to 7, 3 to 7 or 4 to 7 may repeat for the next field.
		if !sectionAllowed(last, n) && !(last == 7 && n >= 2 && n <= 4) {
			return fail(corrupt("section %d after section %d", n, last))
		}
		sec := msg[pos : pos+int(l)]
		switch n {
		case 1:
			if err := parseSection1(sec, &g); err != nil {
				return fail(err)
			}
		case 3:
			cur.grid = sec
		case 4:
			cur.prod = sec
			if len(sec) < 11 {
				return fail(corrupt("section 4 too short (%d)", len(sec)))
			}
			seen = Product{msg[6], sec[9], sec[10]}
		case 5:
			cur.repr = sec
		case 6:
			if len(sec) < 6 {
				return fail(corrupt("section 6 too short (%d)", len(sec)))
			}
			switch sec[5] {
			case 0:
				ownBitmap = sec[6:]
				cur.bitmap = ownBitmap
			case 254: // the bitmap of an earlier field
				if ownBitmap == nil {
					return fail(corrupt("no earlier bitmap to reuse"))
				}
				cur.bitmap = ownBitmap
			case 255:
				cur.bitmap = nil
			default:
				return fail(unsupported("predefined bitmap %d", sec[5]))
			}
		case 7:
			cur.data = sec[5:]
			if !found && seen == want {
				f, found = cur, true
			}
		}
		last = n
		pos += int(l)
	}
	if last != 7 || pos+4 != len(msg) {
		return fail(corrupt("end marker after section %d, %d bytes before the end", last, len(msg)-pos-4))
	}
	if !found {
		return fail(fmt.Errorf("%w: want %v, last field is %v", ErrProduct, want, seen))
	}
	return f, g.refTime, nil
}

// parseProduct reads the forecast time and first surface of template 4.0.
func parseProduct(sec []byte) (time.Duration, Surface, error) {
	if t := be16(sec[7:]); t != 0 {
		return 0, Surface{}, unsupported("product template 4.%d (only 4.0)", t)
	}
	if len(sec) < 34 {
		return 0, Surface{}, corrupt("section 4.0 length %d", len(sec))
	}
	unit, ok := map[byte]time.Duration{
		0: time.Minute, 1: time.Hour, 2: 24 * time.Hour,
		10: 3 * time.Hour, 11: 6 * time.Hour, 12: 12 * time.Hour, 13: time.Second,
	}[sec[17]]
	if !ok {
		return 0, Surface{}, unsupported("forecast time unit %d", sec[17])
	}
	n := signMag32(be32(sec[18:]))
	if n > 1e6 || n < -1e6 {
		return 0, Surface{}, corrupt("forecast time %d", n)
	}
	s := Surface{Type: sec[22]}
	// All bits set means that the surface has no value.
	if scaled := be32(sec[24:]); sec[23] != 255 && scaled != 0xffffffff {
		s.Value = float64(signMag32(scaled)) / math.Pow(10, float64(signMag8(sec[23])))
	}
	return time.Duration(n) * unit, s, nil
}

func signMag8(b byte) int {
	if b&0x80 != 0 {
		return -int(b & 0x7f)
	}
	return int(b)
}

// grid turns places into fractional column and row numbers.
type grid struct {
	ni, nj int
	wrap   bool // the last column is followed by the first

	// regular lat/lon: first point and steps in degrees
	la1, lo1, dLat, dLon float64

	// Lambert conformal
	lambert      bool
	n, rf, lov   float64 // cone constant, earth radius times F, central longitude
	x1, y1       float64 // first point on the projection plane, metres
	dx, dy       float64 // steps in metres, dy negative when rows run south
	gridRelative bool    // winds follow the grid's own axes
}

func parseGrid(sec []byte) (*grid, error) {
	if len(sec) < 14 {
		return nil, corrupt("section 3 too short (%d)", len(sec))
	}
	var g *grid
	if be16(sec[12:]) == 30 {
		var err error
		if g, err = parseLambert(sec); err != nil {
			return nil, err
		}
	} else {
		var d gridDef
		if err := parseSection3(sec, &d); err != nil {
			return nil, err
		}
		// Winds on this grid are true east and north whatever the flag says.
		g = &grid{ni: d.ni, nj: d.nj, la1: d.la1, lo1: d.lo1, dLat: d.dLat, dLon: d.dLon}
		g.wrap = math.Abs(float64(d.ni)*d.dLon-360) < 1e-3
	}
	if g.ni < 2 || g.nj < 2 || g.ni > maxPoints/g.nj {
		return nil, unsupported("grid size %dx%d", g.ni, g.nj)
	}
	return g, nil
}

// parseLambert reads grid template 3.30 on a spherical earth.
func parseLambert(sec []byte) (*grid, error) {
	if len(sec) != 81 {
		return nil, corrupt("section 3.30 length %d, want 81", len(sec))
	}
	if sec[5] != 0 || sec[10] != 0 || sec[11] != 0 {
		return nil, unsupported("grid definition source or point lists in section 3")
	}
	var radius float64
	switch sec[14] {
	case 0:
		radius = 6367470
	case 1:
		radius = float64(be32(sec[16:])) / math.Pow(10, float64(signMag8(sec[15])))
	case 6:
		radius = 6371229
	case 8:
		radius = 6371200
	default:
		return nil, unsupported("earth shape %d (only spheres)", sec[14])
	}
	if !(radius > 6.3e6 && radius < 6.4e6) {
		return nil, corrupt("earth radius %g", radius)
	}
	ni, nj := int64(be32(sec[30:])), int64(be32(sec[34:]))
	if ni <= 0 || nj <= 0 || ni > maxPoints || nj > maxPoints || ni*nj != int64(be32(sec[6:])) {
		return nil, corrupt("grid size %dx%d with %d points", ni, nj, be32(sec[6:]))
	}
	deg := func(off int) float64 { return float64(signMag32(be32(sec[off:]))) * 1e-6 }
	la1, lo1, lad, lov := deg(38), deg(42), deg(47), deg(51)
	latin1, latin2 := deg(65), deg(69)
	g := &grid{
		ni: int(ni), nj: int(nj), lambert: true, lov: lov,
		dx: float64(be32(sec[55:])) / 1000, dy: float64(be32(sec[59:])) / 1000,
		gridRelative: sec[46]&0x08 != 0,
	}
	if sec[63] != 0 {
		return nil, unsupported("projection centre flag %#x", sec[63])
	}
	if sec[64]&^0x40 != 0 {
		return nil, unsupported("scanning mode %#x (only 0 and 0x40)", sec[64])
	}
	if sec[64] == 0 {
		g.dy = -g.dy
	}
	if g.dx == 0 || g.dy == 0 || g.dx > 1e6 || math.Abs(g.dy) > 1e6 {
		return nil, corrupt("grid increments %g x %g m", g.dx, g.dy)
	}
	for _, v := range []float64{latin1, latin2} {
		if !(v >= 1 && v <= 89) {
			return nil, unsupported("standard parallel %g", v)
		}
	}
	if lad != latin1 && lad != latin2 {
		return nil, unsupported("increments given at %g, not at a standard parallel", lad)
	}
	if math.Abs(la1) > 89 || math.Abs(lo1) > 360 || math.Abs(lov) > 360 {
		return nil, corrupt("grid corner out of range")
	}
	p1, p2 := latin1*math.Pi/180, latin2*math.Pi/180
	g.n = math.Sin(p1)
	if math.Abs(latin1-latin2) > 1e-6 {
		g.n = math.Log(math.Cos(p1)/math.Cos(p2)) / math.Log(coneTan(latin2)/coneTan(latin1))
	}
	g.rf = radius * math.Cos(p1) * math.Pow(coneTan(latin1), g.n) / g.n
	g.x1, g.y1 = g.project(Point{la1, lo1})
	return g, nil
}

func coneTan(lat float64) float64 { return math.Tan(math.Pi/4 + lat*math.Pi/360) }

// project gives plane coordinates in metres with the pole at 0,0.
func (g *grid) project(p Point) (x, y float64) {
	rho := g.rf / math.Pow(coneTan(p.Lat), g.n)
	s, c := math.Sincos(g.meridianAngle(p.Lon))
	return rho * s, -rho * c
}

// meridianAngle is how far the meridian of lon leans from the grid's rows of
// points, in radians. It is positive east of the central longitude.
func (g *grid) meridianAngle(lon float64) float64 {
	return g.n * math.Remainder(lon-g.lov, 360) * math.Pi / 180
}

func (g *grid) windAngle(p Point) float64 {
	if !g.gridRelative {
		return 0
	}
	return g.meridianAngle(p.Lon)
}

// locate returns the fractional column and row of p.
func (g *grid) locate(p Point) (x, y float64) {
	if g.lambert {
		px, py := g.project(p)
		return (px - g.x1) / g.dx, (py - g.y1) / g.dy
	}
	east := math.Mod(p.Lon-g.lo1+720, 360)
	return east / g.dLon, (g.la1 - p.Lat) / g.dLat
}

// cell finds the two grid lines around x and how far x is between them.
func cell(x float64, n int, wrap bool) (i0, i1 int, frac float64, ok bool) {
	const eps = 1e-6 // rounding at the edges
	if wrap && x >= float64(n-1) && x <= float64(n) {
		return n - 1, 0, x - float64(n-1), true
	}
	if !(x >= -eps && x <= float64(n-1)+eps) {
		return 0, 0, 0, false
	}
	x = min(max(x, 0), float64(n-1))
	i0 = min(int(x), n-2)
	return i0, i0 + 1, x - float64(i0), true
}
