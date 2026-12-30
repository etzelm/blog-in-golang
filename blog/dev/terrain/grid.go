package terrain

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
)

// Grid is a regular height grid in the local projection. Cell (c, r) has its
// centre at x = X0M + c*CellM, y = Y0M - r*CellM metres from (Lon0, Lat0).
// Rows run north to south, columns west to east. Cell (0, 0) is the NW corner.
type Grid struct {
	W, H              int
	CellM             float64
	MinM, StepM, MaxM float64
	Lon0, Lat0        float64
	X0M, Y0M          float64
	Z                 []float32
}

// Proj returns the projection the grid is defined in.
func (g *Grid) Proj() Proj { return Proj{Lon0: g.Lon0, Lat0: g.Lat0} }

// At returns the elevation of cell (c, r).
func (g *Grid) At(c, r int) float64 { return float64(g.Z[r*g.W+c]) }

// Range returns the lowest and highest cell values.
func (g *Grid) Range() (lo, hi float64) {
	lo, hi = math.Inf(1), math.Inf(-1)
	for _, v := range g.Z {
		lo, hi = math.Min(lo, float64(v)), math.Max(hi, float64(v))
	}
	return
}

// Resample builds a grid covering box with square cells of cellM metres. Each
// cell is the mean of the native pixels inside its footprint, or the bilinear
// value at its centre when the footprint holds no pixel centre.
func Resample(m *Mosaic, box Box, cellM float64) (*Grid, error) {
	return ResampleAt(m, box, cellM, Proj{Lon0: (box.West + box.East) / 2, Lat0: (box.South + box.North) / 2})
}

// ResampleAt is Resample with an explicit projection centre, so that several
// grids can share one local coordinate frame.
func ResampleAt(m *Mosaic, box Box, cellM float64, p Proj) (*Grid, error) {
	if err := box.validate(); err != nil {
		return nil, err
	}
	if cellM <= 0 {
		return nil, fmt.Errorf("terrain: cell size must be positive, got %v", cellM)
	}
	x0, _ := p.XY(p.Lat0, box.West)
	x1, _ := p.XY(p.Lat0, box.East)
	_, y0 := p.XY(box.North, p.Lon0)
	_, y1 := p.XY(box.South, p.Lon0)
	w, h := int(math.Floor((x1-x0)/cellM))+1, int(math.Floor((y0-y1)/cellM))+1
	if w > math.MaxUint16 || h > math.MaxUint16 {
		return nil, fmt.Errorf("terrain: grid %dx%d too large", w, h)
	}
	g := &Grid{W: w, H: h, CellM: cellM, Lon0: p.Lon0, Lat0: p.Lat0, X0M: x0, Y0M: y0, Z: make([]float32, w*h)}
	sum := make([]float64, w*h)
	cnt := make([]int32, w*h)
	pad := cellM / 2
	sLat, wLon := p.LatLon(x0-pad, y1-pad)
	nLat, eLon := p.LatLon(x1+pad, y0+pad)
	m.EachPixel(sLat, nLat, wLon, eLon, func(lat, lon, z float64) {
		x, y := p.XY(lat, lon)
		c, r := int(math.Round((x-x0)/cellM)), int(math.Round((y0-y)/cellM))
		if c < 0 || r < 0 || c >= w || r >= h {
			return
		}
		sum[r*w+c] += z
		cnt[r*w+c]++
	})
	for r := 0; r < h; r++ {
		for c := 0; c < w; c++ {
			i := r*w + c
			if cnt[i] > 0 {
				g.Z[i] = float32(sum[i] / float64(cnt[i]))
				continue
			}
			lat, lon := p.LatLon(x0+float64(c)*cellM, y0-float64(r)*cellM)
			v, ok := m.Elev(lat, lon)
			if !ok {
				return nil, fmt.Errorf("terrain: no elevation data for cell (%d,%d) at %.5f,%.5f, near the %s corner of the box", c, r, lat, lon, cornerName(c, r, w, h))
			}
			g.Z[i] = float32(v)
		}
	}
	return g, nil
}

// TRN1 binary format (all values little-endian), 56-byte header then data:
//
//	offset size  field
//	 0     4     magic "TRN1"
//	 4     2     u16 version = 2
//	 6     2     u16 W, number of columns
//	 8     2     u16 H, number of rows
//	10     2     u16 reserved = 0
//	12     4     f32 cellM, cell size in metres
//	16     4     f32 minM, elevation of quantised value 0
//	20     4     f32 stepM, elevation step per quantised unit
//	24     4     f32 maxM, highest elevation (informational)
//	28     4     u32 padding = 0 (keeps the f64 fields 8-byte aligned)
//	32     8     f64 lon0, projection centre longitude (degrees)
//	40     8     f64 lat0, projection centre latitude (degrees)
//	48     4     f32 x0M, local metres east of the centre of cell (0, 0)
//	52     4     f32 y0M, local metres north of the centre of cell (0, 0)
//	56     W*H   low bytes of the residuals, row-major, rows north to south
//	56+W*H W*H   high bytes of the residuals
//
// The elevation of cell (c, r) is minM + q*stepM. With wrap-around uint16
// arithmetic, q = left + above - above left + d, where a neighbour outside the
// grid counts as 0, and the residual is stored folded: d = (z >> 1) ^ -(z & 1).
// Two directions and split bytes gzip to about 70% of version 1 (plain i16
// row deltas), with the same heights.
// Local metres: x = (lon-lon0)*R*pi/180*cos(lat0), y = (lat-lat0)*R*pi/180 with
// R = 6371008.8. Centre of cell (c, r): x = x0M + c*cellM, y = y0M - r*cellM.
const HeaderSize = 56

// Encode quantises the grid to stepM and returns the TRN1 bytes.
func (g *Grid) Encode(stepM float64) ([]byte, error) {
	if stepM <= 0 {
		return nil, fmt.Errorf("terrain: step must be positive, got %v", stepM)
	}
	lo, hi := g.Range()
	minM := float64(float32(math.Floor(lo)))
	if (hi-minM)/stepM > math.MaxUint16 {
		return nil, fmt.Errorf("terrain: elevation range %.0f..%.0f needs more than 16 bits at step %v", lo, hi, stepM)
	}
	var buf bytes.Buffer
	buf.Grow(HeaderSize + 2*len(g.Z))
	buf.WriteString("TRN1")
	le := binary.LittleEndian
	put := func(v any) { _ = binary.Write(&buf, le, v) }
	put(uint16(2))
	put(uint16(g.W))
	put(uint16(g.H))
	put(uint16(0))
	put(float32(g.CellM))
	put(float32(minM))
	put(float32(stepM))
	put(float32(math.Ceil(hi)))
	put(uint32(0))
	put(g.Lon0)
	put(g.Lat0)
	put(float32(g.X0M))
	put(float32(g.Y0M))
	q := make([]uint16, len(g.Z))
	for i, v := range g.Z {
		q[i] = uint16(math.Round((float64(v) - minM) / stepM))
	}
	n := len(q)
	planes := make([]byte, 2*n)
	for i := range q {
		d := q[i] - predict(q, g.W, i)
		z := d<<1 ^ uint16(int16(d)>>15)
		planes[i], planes[n+i] = byte(z), byte(z>>8)
	}
	buf.Write(planes)
	return buf.Bytes(), nil
}

// predict is the guess for cell i from the cells west and north of it.
func predict(q []uint16, w, i int) uint16 {
	var left, up, corner uint16
	if i%w > 0 {
		left = q[i-1]
	}
	if i >= w {
		up = q[i-w]
		if i%w > 0 {
			corner = q[i-w-1]
		}
	}
	return left + up - corner
}

// Decode parses TRN1 bytes written by Encode, or TRN2 bytes written by Pack.
func Decode(b []byte) (*Grid, error) {
	if len(b) > HeaderSize && string(b[:4]) == "TRN2" {
		var err error
		if b, err = unpack(b); err != nil {
			return nil, err
		}
	}
	if len(b) < HeaderSize || string(b[:4]) != "TRN1" {
		return nil, errors.New("terrain: not a TRN1 file")
	}
	le := binary.LittleEndian
	if v := le.Uint16(b[4:]); v != 2 {
		return nil, fmt.Errorf("terrain: unsupported TRN1 version %d", v)
	}
	f32 := func(o int) float64 { return float64(math.Float32frombits(le.Uint32(b[o:]))) }
	g := &Grid{
		W: int(le.Uint16(b[6:])), H: int(le.Uint16(b[8:])),
		CellM: f32(12), MinM: f32(16), StepM: f32(20), MaxM: f32(24),
		Lon0: math.Float64frombits(le.Uint64(b[32:])), Lat0: math.Float64frombits(le.Uint64(b[40:])),
		X0M: f32(48), Y0M: f32(52),
	}
	if len(b) != HeaderSize+2*g.W*g.H {
		return nil, fmt.Errorf("terrain: TRN1 size %d does not match %dx%d", len(b), g.W, g.H)
	}
	g.Z = make([]float32, g.W*g.H)
	q := make([]uint16, len(g.Z))
	n, data := len(q), b[HeaderSize:]
	for i := range q {
		z := uint16(data[i]) | uint16(data[n+i])<<8
		q[i] = predict(q, g.W, i) + (z>>1 ^ -(z & 1))
		g.Z[i] = float32(g.MinM + float64(q[i])*g.StepM)
	}
	return g, nil
}

func cornerName(c, r, w, h int) string {
	ns, ew := "N", "W"
	if r*2 >= h {
		ns = "S"
	}
	if c*2 >= w {
		ew = "E"
	}
	return ns + ew
}
