package clouds

import (
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/hdf5"
)

// Scan is one satellite look at the area: the windows of the products that are
// used. Any of them may be missing (nil).
type Scan struct {
	Time  time.Time
	Top   *Raster // ACHA2KMC: cloud top height, m above sea level
	Depth *Raster // CODC: optical depth at 640 nm
	Phase *Raster // ACTPC: 0 clear, 1 liquid, 2 supercooled, 3 mixed, 4 ice
	Prob  *Raster // ACMC: probability that the pixel is cloudy
	IR    *Raster // CMIPC band 13: brightness temperature, K
	Vis   *Raster // CMIPC band 2 (0.64 um, 0.5 km): reflectance; nil at night
}

// Product names one dataset of one file kind on the noaa-goes18 bucket.
type Product struct {
	Name    string // key prefix, e.g. ABI-L2-CODC
	Band    string // e.g. C13 for the imagery, else empty
	Dataset string
	Near    bool // only the inner area (the 0.5 km band)
}

var Products = map[string]Product{
	"top":   {Name: "ABI-L2-ACHA2KMC", Dataset: "HT"},
	"depth": {Name: "ABI-L2-CODC", Dataset: "COD"},
	"phase": {Name: "ABI-L2-ACTPC", Dataset: "Phase"},
	"prob":  {Name: "ABI-L2-ACMC", Dataset: "Cloud_Probabilities"},
	"ir":    {Name: "ABI-L2-CMIPC", Band: "C13", Dataset: "CMI"},
	"vis":   {Name: "ABI-L2-CMIPC", Band: "C02", Dataset: "CMI", Near: true},
}

// Set puts a raster where a product key belongs.
func (s *Scan) Set(key string, r *Raster) {
	switch key {
	case "top":
		s.Top = r
	case "depth":
		s.Depth = r
	case "phase":
		s.Phase = r
	case "prob":
		s.Prob = r
	case "ir":
		s.IR = r
	case "vis":
		s.Vis = r
	}
}

const (
	maxTopM = 16000.0
	nearKm  = 72.0 // the 0.5 km band is read this far around the middle
)

var errGeometry = errors.New("clouds: the file does not cover the area")

// span is the range of scan angles that can hold cloud over the area.
func span(near bool) (x0, x1, y0, y1 float64) {
	r := HalfKm
	if near {
		r = nearKm
	}
	x0, y0, x1, y1 = math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for i := -4; i <= 4; i++ {
		for j := -4; j <= 4; j++ {
			lat, lon := LatLon(MidX+r*float64(i)/4, MidN+r*float64(j)/4)
			for _, h := range []float64{0, maxTopM} {
				x, y := scanAngle(lat, lon, h)
				x0, x1, y0, y1 = math.Min(x0, x), math.Max(x1, x), math.Min(y0, y), math.Max(y1, y)
			}
		}
	}
	return x0, x1, y0, y1
}

// ReadProduct cuts the area out of one file. It reads only the chunks it needs.
func ReadProduct(r hdf5.ReaderAt, p Product) (*Raster, time.Time, error) {
	var zero time.Time
	f, err := hdf5.Open(r, 128<<10)
	if err != nil {
		return nil, zero, err
	}
	d, err := f.Dataset(p.Dataset)
	if err != nil {
		return nil, zero, err
	}
	if len(d.Shape) != 2 {
		return nil, zero, errGeometry
	}
	axis := func(name string) (scale, off float64, err error) {
		a, err := f.Dataset(name)
		if err != nil {
			return 0, 0, err
		}
		s, ok := a.Attr("scale_factor")
		o, ok2 := a.Attr("add_offset")
		if !ok || !ok2 || !(math.Abs(s) > 1e-6 && math.Abs(s) < 1e-3) || !(math.Abs(o) < 0.2) {
			return 0, 0, errGeometry
		}
		return s, o, nil
	}
	sx, ox, err := axis("x")
	if err != nil {
		return nil, zero, err
	}
	sy, oy, err := axis("y")
	if err != nil {
		return nil, zero, err
	}
	if sx < 0 || sy > 0 {
		return nil, zero, errGeometry
	}
	x0, x1, y0, y1 := span(p.Near)
	c0, c1 := int(math.Floor((x0-ox)/sx))-1, int(math.Ceil((x1-ox)/sx))+1
	r0, r1 := int(math.Floor((y1-oy)/sy))-1, int(math.Ceil((y0-oy)/sy))+1
	if c0 < 0 || r0 < 0 || c1 >= d.Shape[1] || r1 >= d.Shape[0] {
		return nil, zero, errGeometry
	}
	raw, err := d.Window(r0, c0, r1-r0+1, c1-c0+1)
	if err != nil {
		return nil, zero, err
	}
	scale, offset := 1.0, 0.0
	if v, ok := d.Attr("scale_factor"); ok {
		scale = v
	}
	if v, ok := d.Attr("add_offset"); ok {
		offset = v
	}
	fill, hasFill := d.Attr("_FillValue")
	if err := d.Err(); err != nil {
		return nil, zero, err
	}
	out := &Raster{Rows: r1 - r0 + 1, Cols: c1 - c0 + 1, V: make([]float32, len(raw)), X0: ox + sx*float64(c0), Y0: oy + sy*float64(r0), DX: sx, DY: sy}
	for i, v := range raw {
		if hasFill && v == fill {
			out.V[i] = float32(math.NaN())
			continue
		}
		out.V[i] = float32(v*scale + offset)
	}
	at, err := scanTime(f)
	if err != nil {
		return nil, zero, err
	}
	return out, at, nil
}

// scanTime is the middle of the scan: `t`, seconds since 2000-01-01 12:00 UTC.
func scanTime(f *hdf5.File) (time.Time, error) {
	d, err := f.Dataset("t")
	if err != nil {
		return time.Time{}, err
	}
	s, err := d.Scalar()
	if err != nil {
		return time.Time{}, err
	}
	if !(s > 5e8 && s < 3e9) {
		return time.Time{}, fmt.Errorf("clouds: bad scan time %v", s)
	}
	return time.Date(2000, 1, 1, 12, 0, 0, 0, time.UTC).Add(time.Duration(s * float64(time.Second))).Truncate(time.Second), nil
}
