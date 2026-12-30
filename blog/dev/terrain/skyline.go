package terrain

import (
	"bytes"
	"fmt"
	"math"
	"strconv"
)

// SkylineParams controls the horizon scan.
type SkylineParams struct {
	AzFrom, AzTo, AzStep float64 // degrees clockwise from north
	EyeM                 float64 // eye height above the ground
	MaxDistM, StepM      float64 // ray length and march step
	Refraction           float64 // coefficient k, the curvature term is scaled by (1-k)
}

// Skyline returns the highest elevation angle in degrees for each azimuth, as
// seen from the point. Samples outside the DEM are skipped.
func Skyline(m *Mosaic, lat, lon float64, sp SkylineParams) ([]float64, error) {
	ground, ok := m.Elev(lat, lon)
	if !ok {
		return nil, fmt.Errorf("terrain: observer %.5f,%.5f is outside the DEM", lat, lon)
	}
	if sp.AzStep <= 0 || sp.AzTo < sp.AzFrom || sp.StepM <= 0 || sp.MaxDistM < sp.StepM {
		return nil, fmt.Errorf("terrain: bad skyline parameters %+v", sp)
	}
	eye := ground + sp.EyeM
	n := int(math.Round((sp.AzTo-sp.AzFrom)/sp.AzStep)) + 1
	out := make([]float64, n)
	cosLat := math.Cos(lat * math.Pi / 180)
	for i := range out {
		az := (sp.AzFrom + float64(i)*sp.AzStep) * math.Pi / 180
		sinA, cosA := math.Sin(az), math.Cos(az)
		best := math.Inf(-1)
		for d := sp.StepM; d <= sp.MaxDistM; d += sp.StepM {
			la := lat + d*cosA/metresPerDeg
			lo := lon + d*sinA/(metresPerDeg*cosLat)
			h, ok := m.Elev(la, lo)
			if !ok {
				continue
			}
			drop := d * d * (1 - sp.Refraction) / (2 * EarthRadiusM)
			best = math.Max(best, math.Atan((h-eye-drop)/d))
		}
		if math.IsInf(best, -1) {
			best = 0
		}
		out[i] = round(best*180/math.Pi, 2)
	}
	return out, nil
}

type pt struct{ x, y float64 }

// simplify is Douglas-Peucker; the first and last points are always kept.
func simplify(p []pt, tol float64) []pt {
	if len(p) < 3 {
		return p
	}
	keep := make([]bool, len(p))
	keep[0], keep[len(p)-1] = true, true
	stack := [][2]int{{0, len(p) - 1}}
	for len(stack) > 0 {
		s := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		worst, at := -1.0, -1
		for i := s[0] + 1; i < s[1]; i++ {
			if d := segDist(p[i], p[s[0]], p[s[1]]); d > worst {
				worst, at = d, i
			}
		}
		if at >= 0 && worst > tol {
			keep[at] = true
			stack = append(stack, [2]int{s[0], at}, [2]int{at, s[1]})
		}
	}
	var out []pt
	for i, k := range keep {
		if k {
			out = append(out, p[i])
		}
	}
	return out
}

func segDist(p, a, b pt) float64 {
	dx, dy := b.x-a.x, b.y-a.y
	l2 := dx*dx + dy*dy
	if l2 == 0 {
		return math.Hypot(p.x-a.x, p.y-a.y)
	}
	t := math.Max(0, math.Min(1, ((p.x-a.x)*dx+(p.y-a.y)*dy)/l2))
	return math.Hypot(p.x-(a.x+t*dx), p.y-(a.y+t*dy))
}

// simplifyMax raises the tolerance until at most maxN points remain.
func simplifyMax(p []pt, tol float64, maxN int) []pt {
	for {
		out := simplify(p, tol)
		if len(out) <= maxN {
			return out
		}
		tol *= 1.5
	}
}

func num(v float64) string {
	s := strconv.FormatFloat(v, 'f', 1, 64)
	if len(s) > 2 && s[len(s)-2:] == ".0" {
		s = s[:len(s)-2]
	}
	if s == "-0" {
		s = "0"
	}
	return s
}

// SkylineSVG draws the horizon as one path in a 1000 unit wide viewBox. The
// observer looks west, so the left edge is azimuth azFrom (south-west) and the
// right edge is azTo. vexag scales vertical against horizontal degrees.
func SkylineSVG(angles []float64, azFrom, azStep, vexag, tol float64, maxPts, maxBytes int) ([]byte, error) {
	if len(angles) < 2 {
		return nil, fmt.Errorf("terrain: skyline needs at least two angles")
	}
	lo, hi := angles[0], angles[0]
	for _, a := range angles {
		lo, hi = math.Min(lo, a), math.Max(hi, a)
	}
	span := float64(len(angles)-1) * azStep
	scale := 1000 / span
	h := math.Ceil((hi-lo)*scale*vexag) + 2
	pts := make([]pt, len(angles))
	for i, a := range angles {
		pts[i] = pt{float64(i) * azStep * scale, 1 + (hi-a)*scale*vexag}
	}
	pts = simplifyMax(pts, tol, maxPts)
	var b bytes.Buffer
	fmt.Fprintf(&b, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 %s" data-az-from="%s" data-az-to="%s"><path fill="none" stroke="currentColor" stroke-width="1" vector-effect="non-scaling-stroke" d="`,
		num(h), num(azFrom), num(azFrom+span))
	for i, p := range pts {
		if i == 0 {
			b.WriteByte('M')
		} else {
			b.WriteByte('L')
		}
		b.WriteString(num(p.x) + " " + num(p.y))
	}
	b.WriteString("\"/></svg>\n")
	if b.Len() > maxBytes {
		return nil, fmt.Errorf("terrain: skyline svg is %d bytes, limit %d", b.Len(), maxBytes)
	}
	return b.Bytes(), nil
}
