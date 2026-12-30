// Package terrain turns USGS 3DEP elevation tiles and GNIS names into the small
// static assets used by the terrain page: a quantised height grid, peak
// positions, a skyline profile and contour lines.
package terrain

import (
	"fmt"
	"math"
)

// EarthRadiusM is the sphere radius used for the local projection and for the
// curvature term in the skyline.
const EarthRadiusM = 6371008.8

// Proj is a local equirectangular projection about (Lon0, Lat0). X is metres
// east, Y is metres north.
type Proj struct{ Lon0, Lat0 float64 }

const metresPerDeg = EarthRadiusM * math.Pi / 180

// XY projects a geographic position to local metres.
func (p Proj) XY(lat, lon float64) (x, y float64) {
	return (lon - p.Lon0) * metresPerDeg * math.Cos(p.Lat0*math.Pi/180), (lat - p.Lat0) * metresPerDeg
}

// LatLon is the inverse of XY.
func (p Proj) LatLon(x, y float64) (lat, lon float64) {
	return p.Lat0 + y/metresPerDeg, p.Lon0 + x/(metresPerDeg*math.Cos(p.Lat0*math.Pi/180))
}

// Mosaic samples several rasters that sit on one common pixel lattice.
type Mosaic struct{ Tiles []*Raster }

// Elev returns the bilinearly interpolated elevation at a point. It reports
// false when no tile covers the point or a neighbouring pixel is nodata.
func (m *Mosaic) Elev(lat, lon float64) (float64, bool) {
	for _, r := range m.Tiles {
		fx := (lon-r.OriginLon)/r.PixelDeg - 0.5
		fy := (r.OriginLat-lat)/r.PixelDeg - 0.5
		if fx < 0 || fy < 0 || fx > float64(r.W-1) || fy > float64(r.H-1) {
			continue
		}
		i, j := int(fx), int(fy)
		if i >= r.W-1 {
			i = r.W - 2
		}
		if j >= r.H-1 {
			j = r.H - 2
		}
		if i < 0 || j < 0 {
			continue
		}
		tx, ty := fx-float64(i), fy-float64(j)
		a, ok1 := r.At(i, j)
		b, ok2 := r.At(i+1, j)
		c, ok3 := r.At(i, j+1)
		d, ok4 := r.At(i+1, j+1)
		if !(ok1 && ok2 && ok3 && ok4) {
			return 0, false
		}
		top := float64(a)*(1-tx) + float64(b)*tx
		bot := float64(c)*(1-tx) + float64(d)*tx
		return top*(1-ty) + bot*ty, true
	}
	return 0, false
}

// EachPixel calls fn for every valid native pixel whose centre lies in the
// given rectangle. Pixels covered by two overlapping tiles are reported once.
func (m *Mosaic) EachPixel(south, north, west, east float64, fn func(lat, lon, z float64)) {
	for t, r := range m.Tiles {
		i0 := int(math.Floor((west-r.OriginLon)/r.PixelDeg - 0.5))
		i1 := int(math.Ceil((east-r.OriginLon)/r.PixelDeg - 0.5))
		j0 := int(math.Floor((r.OriginLat-north)/r.PixelDeg - 0.5))
		j1 := int(math.Ceil((r.OriginLat-south)/r.PixelDeg - 0.5))
		i0, j0 = max(i0, 0), max(j0, 0)
		i1, j1 = min(i1, r.W-1), min(j1, r.H-1)
		for j := j0; j <= j1; j++ {
			lat := r.OriginLat - (float64(j)+0.5)*r.PixelDeg
			if lat < south || lat > north {
				continue
			}
			for i := i0; i <= i1; i++ {
				lon := r.OriginLon + (float64(i)+0.5)*r.PixelDeg
				if lon < west || lon > east {
					continue
				}
				if m.ownedEarlier(t, lat, lon) {
					continue
				}
				if z, ok := r.At(i, j); ok {
					fn(lat, lon, float64(z))
				}
			}
		}
	}
}

func (m *Mosaic) ownedEarlier(t int, lat, lon float64) bool {
	for _, u := range m.Tiles[:t] {
		if u.covers(lat, lon) {
			return true
		}
	}
	return false
}

// HighestWithin finds the highest native pixel whose centre is within radiusM
// of the point. Ties keep the first pixel in tile and row-major order.
func (m *Mosaic) HighestWithin(lat, lon, radiusM float64) (pLat, pLon, z float64, ok bool) {
	p := Proj{Lon0: lon, Lat0: lat}
	dLat := radiusM / metresPerDeg
	dLon := radiusM / (metresPerDeg * math.Cos(lat*math.Pi/180))
	m.EachPixel(lat-dLat, lat+dLat, lon-dLon, lon+dLon, func(la, lo, v float64) {
		x, y := p.XY(la, lo)
		if x*x+y*y > radiusM*radiusM {
			return
		}
		if !ok || v > z {
			pLat, pLon, z, ok = la, lo, v, true
		}
	})
	return
}

// Box is a geographic rectangle in degrees.
type Box struct {
	West  float64 `json:"west"`
	East  float64 `json:"east"`
	South float64 `json:"south"`
	North float64 `json:"north"`
}

// Contains reports whether the point lies inside the box.
func (b Box) Contains(lat, lon float64) bool {
	return lat >= b.South && lat <= b.North && lon >= b.West && lon <= b.East
}

func (b Box) validate() error {
	if !(b.West < b.East && b.South < b.North) {
		return fmt.Errorf("terrain: empty box %+v", b)
	}
	return nil
}
