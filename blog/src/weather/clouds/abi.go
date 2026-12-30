// Package clouds turns raw GOES-18 cloud products, airport cloud reports and a
// forecast profile into a small grid of cloud layers around Bend: where each
// layer is, its top and base, and how much light it stops. The browser draws
// volumes inside that grid (public/js/terrain/clouds.js).
package clouds

import "math"

// GOES-18 looks from above the equator at 137.0 W. The numbers are those of the
// goes_imager_projection variable in every file (GRS80 ellipsoid).
const (
	satHeight = 35786023.0
	satLon    = -137.0 * math.Pi / 180
	axisA     = 6378137.0
	axisB     = 6356752.31414
	satDist   = satHeight + axisA
	ecc2      = 1 - (axisB*axisB)/(axisA*axisA)
	rad       = math.Pi / 180
)

// scanAngle is the direction (radians, east-west and north-south) in which the
// satellite sees a point at height h metres. A cloud 10 km up is seen where the
// ground 13 km further from the satellite is: the scan angle already holds that.
func scanAngle(lat, lon, h float64) (x, y float64) {
	p, l := lat*rad, lon*rad-satLon
	s, c := math.Sincos(p)
	n := axisA / math.Sqrt(1-ecc2*s*s)
	px := (n + h) * c * math.Cos(l)
	py := (n + h) * c * math.Sin(l)
	pz := (n*(1-ecc2) + h) * s
	dx := satDist - px
	return math.Asin(py / math.Sqrt(dx*dx+py*py+pz*pz)), math.Atan(pz / dx)
}

// zenithCos is the cosine of the angle between straight up and the satellite.
func zenithCos(lat, lon float64) float64 {
	p, l := lat*rad, lon*rad-satLon
	s, c := math.Sincos(p)
	n := axisA / math.Sqrt(1-ecc2*s*s)
	px, py, pz := n*c*math.Cos(l), n*c*math.Sin(l), n*(1-ecc2)*s
	dx, dy, dz := satDist-px, -py, -pz
	return (dx*c*math.Cos(l) + dy*c*math.Sin(l) + dz*s) / math.Sqrt(dx*dx+dy*dy+dz*dz)
}

// Raster is a window of one ABI dataset in physical units, NaN for no data.
type Raster struct {
	Rows, Cols int
	V          []float32
	// scan angle of the centre of cell (0, 0) and the step per cell
	X0, Y0, DX, DY float64
}

// at is the value of the cell a scan angle falls in.
func (r *Raster) at(x, y float64) float64 {
	if r == nil {
		return math.NaN()
	}
	i, j := math.Floor((y-r.Y0)/r.DY+0.5), math.Floor((x-r.X0)/r.DX+0.5)
	if !(i >= 0 && j >= 0 && i < float64(r.Rows) && j < float64(r.Cols)) {
		return math.NaN()
	}
	return float64(r.V[int(i)*r.Cols+int(j)])
}

// smooth is the bilinear value of f over the four cells around a scan angle.
// f maps a raw value to the one averaged; cells outside the window count as NaN
// and are left out.
func (r *Raster) smooth(x, y float64, f func(float64) float64) float64 {
	if r == nil {
		return math.NaN()
	}
	fy, fx := (y-r.Y0)/r.DY, (x-r.X0)/r.DX
	i, j := math.Floor(fy), math.Floor(fx)
	sum, w := 0.0, 0.0
	for a := 0.0; a < 2; a++ {
		for b := 0.0; b < 2; b++ {
			ii, jj := i+a, j+b
			if !(ii >= 0 && jj >= 0 && ii < float64(r.Rows) && jj < float64(r.Cols)) {
				continue
			}
			v := f(float64(r.V[int(ii)*r.Cols+int(jj)]))
			if math.IsNaN(v) {
				continue
			}
			k := (1 - math.Abs(fy-ii)) * (1 - math.Abs(fx-jj))
			sum += v * k
			w += k
		}
	}
	if w < 1e-6 {
		return math.NaN()
	}
	return sum / w
}

// On is the value of the pixel that shows a place on the ground.
func (r *Raster) On(lat, lon float64) float64 { return r.Seen(lat, lon, 0) }

// Seen is the value of the pixel that shows a place h metres up over a point.
func (r *Raster) Seen(lat, lon, h float64) float64 {
	return r.at(scanAngle(lat, lon, h))
}
