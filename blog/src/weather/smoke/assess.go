package smoke

import "time"

// Box is a latitude-longitude rectangle.
type Box struct{ North, South, West, East float64 }

// Contains tests a point against the polygon: inside the outer ring and
// outside every hole (even-odd rule; the rings are small, so plain
// longitude-latitude is fine).
func (p *Polygon) Contains(lat, lon float64) bool {
	if !inRing(p.Outer, lat, lon) {
		return false
	}
	for _, h := range p.Inner {
		if inRing(h, lat, lon) {
			return false
		}
	}
	return true
}

func inRing(r [][2]float64, lat, lon float64) bool {
	in := false
	for i, j := 0, len(r)-1; i < len(r); j, i = i, i+1 {
		xi, yi, xj, yj := r[i][0], r[i][1], r[j][0], r[j][1]
		if (yi > lat) != (yj > lat) && lon < (xj-xi)*(lat-yi)/(yj-yi)+xi {
			in = !in
		}
	}
	return in
}

// Touches says whether the polygon's bounding box overlaps b.
func (p *Polygon) Touches(b Box) bool {
	n, s, w, e := -90.0, 90.0, 180.0, -180.0
	for _, c := range p.Outer {
		n, s, w, e = max(n, c[1]), min(s, c[1]), min(w, c[0]), max(e, c[0])
	}
	return !(s > b.North || n < b.South || w > b.East || e < b.West)
}

// Sample grid over the box: polygons are tested at these points.
const (
	SampleCols = 15
	SampleRows = 8
)

// Assessment is what the scene uses.
type Assessment struct {
	Box      int       // highest density at any sample point of the box
	Bend     int       // density at the Bend point
	Coverage float64   // share of the box's sample points under any smoke
	Time     time.Time // newest end time of the polygons that count
}

// Assess finds the polygons over the box and over a point (Bend) whose end
// time is at most maxAge before now and not in the future; the highest
// density wins at each point.
func Assess(ps []Polygon, b Box, lat, lon float64, now time.Time, maxAge time.Duration) Assessment {
	var a Assessment
	var live []*Polygon
	for i := range ps {
		p := &ps[i]
		if p.End.After(now.Add(10*time.Minute)) || now.Sub(p.End) > maxAge || !p.Touches(b) {
			continue
		}
		live = append(live, p)
	}
	hit := 0
	for y := 0; y < SampleRows; y++ {
		for x := 0; x < SampleCols; x++ {
			la := b.North - (float64(y)+0.5)*(b.North-b.South)/SampleRows
			lo := b.West + (float64(x)+0.5)*(b.East-b.West)/SampleCols
			d := densityAt(live, la, lo, &a.Time)
			if d > 0 {
				hit++
			}
			a.Box = max(a.Box, d)
		}
	}
	a.Coverage = float64(hit) / (SampleRows * SampleCols)
	a.Bend = densityAt(live, lat, lon, &a.Time)
	a.Box = max(a.Box, a.Bend)
	return a
}

func densityAt(ps []*Polygon, lat, lon float64, newest *time.Time) int {
	d := 0
	for _, p := range ps {
		if !p.Contains(lat, lon) {
			continue
		}
		d = max(d, p.Density)
		if p.End.After(*newest) {
			*newest = p.End
		}
	}
	return d
}
