package terrain

import (
	"bytes"
	"fmt"
	"math"
)

// Polyline is a contour piece in grid index coordinates (column, row, both
// fractional). Closed lines repeat no point; the last point joins the first.
type Polyline struct {
	Pts    [][2]float64
	Closed bool
}

// Contours runs marching squares for one level on the grid vertices in
// columns c0..c1 and rows r0..r1 (inclusive) and joins the segments.
func Contours(g *Grid, c0, r0, c1, r1 int, level float64) []Polyline {
	level += 0.001 // keep the level off exact vertex values
	hID := func(c, r int) int { return 2 * (r*g.W + c) }
	vID := func(c, r int) int { return 2*(r*g.W+c) + 1 }
	coords := map[int][2]float64{}
	interp := func(z0, z1 float64) float64 { return (level - z0) / (z1 - z0) }
	edge := func(id, side, c, r int) int { // side 0 top, 1 right, 2 bottom, 3 left
		switch side {
		case 0:
			if _, ok := coords[id]; !ok {
				coords[id] = [2]float64{float64(c) + interp(g.At(c, r), g.At(c+1, r)), float64(r)}
			}
		case 2:
			if _, ok := coords[id]; !ok {
				coords[id] = [2]float64{float64(c) + interp(g.At(c, r+1), g.At(c+1, r+1)), float64(r + 1)}
			}
		case 1:
			if _, ok := coords[id]; !ok {
				coords[id] = [2]float64{float64(c + 1), float64(r) + interp(g.At(c+1, r), g.At(c+1, r+1))}
			}
		default:
			if _, ok := coords[id]; !ok {
				coords[id] = [2]float64{float64(c), float64(r) + interp(g.At(c, r), g.At(c, r+1))}
			}
		}
		return id
	}
	var segs [][2]int
	adj := map[int][]int{}
	for r := r0; r < r1; r++ {
		for c := c0; c < c1; c++ {
			tl, tr, br, bl := g.At(c, r), g.At(c+1, r), g.At(c+1, r+1), g.At(c, r+1)
			idx := 0
			for i, v := range []float64{tl, tr, br, bl} {
				if v >= level {
					idx |= 1 << i
				}
			}
			if idx == 0 || idx == 15 {
				continue
			}
			top, right, bottom, left := hID(c, r), vID(c+1, r), hID(c, r+1), vID(c, r)
			var pairs [][2]int
			add := func(a, b int) {
				pairs = append(pairs, [2]int{a, b})
			}
			centreAbove := (tl+tr+br+bl)/4 >= level
			switch idx {
			case 1, 14:
				add(left, top)
			case 2, 13:
				add(top, right)
			case 3, 12:
				add(left, right)
			case 4, 11:
				add(right, bottom)
			case 6, 9:
				add(top, bottom)
			case 7, 8:
				add(left, bottom)
			case 5:
				if centreAbove {
					add(top, right)
					add(left, bottom)
				} else {
					add(left, top)
					add(right, bottom)
				}
			case 10:
				if centreAbove {
					add(left, top)
					add(right, bottom)
				} else {
					add(top, right)
					add(left, bottom)
				}
			}
			for _, pr := range pairs {
				for _, id := range pr {
					switch id {
					case top:
						edge(id, 0, c, r)
					case right:
						edge(id, 1, c, r)
					case bottom:
						edge(id, 2, c, r)
					default:
						edge(id, 3, c, r)
					}
				}
				adj[pr[0]] = append(adj[pr[0]], len(segs))
				adj[pr[1]] = append(adj[pr[1]], len(segs))
				segs = append(segs, pr)
			}
		}
	}
	used := make([]bool, len(segs))
	var out []Polyline
	for i := range segs {
		if used[i] {
			continue
		}
		used[i] = true
		chain := []int{segs[i][0], segs[i][1]}
		closed := false
		extend := func() {
			for {
				end := chain[len(chain)-1]
				j := -1
				for _, k := range adj[end] {
					if !used[k] {
						j = k
						break
					}
				}
				if j < 0 {
					return
				}
				used[j] = true
				nx := segs[j][0]
				if nx == end {
					nx = segs[j][1]
				}
				chain = append(chain, nx)
				if nx == chain[0] {
					closed = true
					return
				}
			}
		}
		extend()
		if !closed {
			for a, b := 0, len(chain)-1; a < b; a, b = a+1, b-1 {
				chain[a], chain[b] = chain[b], chain[a]
			}
			extend()
		}
		if closed {
			chain = chain[:len(chain)-1]
		}
		pl := Polyline{Closed: closed}
		for _, id := range chain {
			pl.Pts = append(pl.Pts, coords[id])
		}
		out = append(out, pl)
	}
	return out
}

// ContourSVG draws contour lines for the grid window c0..c1, r0..r1. One unit
// of the viewBox is unitM metres; the origin is the window's NW vertex, whose
// local position is recorded in the data-x0 and data-y0 attributes (metres).
func ContourSVG(g *Grid, c0, r0, c1, r1 int, interval, unitM, tol float64, maxBytes int) ([]byte, error) {
	if c0 < 0 || r0 < 0 || c1 >= g.W || r1 >= g.H || c1 <= c0 || r1 <= r0 {
		return nil, fmt.Errorf("terrain: contour window %d,%d..%d,%d is outside the %dx%d grid", c0, r0, c1, r1, g.W, g.H)
	}
	if interval <= 0 || unitM <= 0 {
		return nil, fmt.Errorf("terrain: contour interval and unit must be positive")
	}
	lo, hi := math.Inf(1), math.Inf(-1)
	for r := r0; r <= r1; r++ {
		for c := c0; c <= c1; c++ {
			lo, hi = math.Min(lo, g.At(c, r)), math.Max(hi, g.At(c, r))
		}
	}
	type lvl struct {
		z    float64
		line []Polyline
	}
	var levels []lvl
	for z := math.Ceil(lo/interval) * interval; z <= hi; z += interval {
		if ls := Contours(g, c0, r0, c1, r1, z); len(ls) > 0 {
			levels = append(levels, lvl{z, ls})
		}
	}
	k := g.CellM / unitM
	for try := 0; try < 30; try++ {
		var b bytes.Buffer
		fmt.Fprintf(&b, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %s %s" data-x0="%s" data-y0="%s" data-unit="%s" data-interval="%s" fill="none" stroke="currentColor" stroke-width="1">`+"\n",
			num(float64(c1-c0)*k), num(float64(r1-r0)*k),
			num(g.X0M+float64(c0)*g.CellM), num(g.Y0M-float64(r0)*g.CellM), num(unitM), num(interval))
		for _, l := range levels {
			fmt.Fprintf(&b, `<path data-m="%s" vector-effect="non-scaling-stroke" d="`, num(l.z))
			for _, pl := range l.line {
				pts := make([]pt, len(pl.Pts), len(pl.Pts)+1)
				for i, p := range pl.Pts {
					pts[i] = pt{(p[0] - float64(c0)) * k, (p[1] - float64(r0)) * k}
				}
				if pl.Closed {
					pts = append(pts, pts[0])
				}
				pts = simplify(pts, tol)
				if pl.Closed {
					pts = pts[:len(pts)-1]
				}
				if len(pts) < 2 {
					continue
				}
				for i, p := range pts {
					if i == 0 {
						b.WriteByte('M')
					} else {
						b.WriteByte('L')
					}
					b.WriteString(num(p.x) + " " + num(p.y))
				}
				if pl.Closed {
					b.WriteByte('Z')
				}
			}
			b.WriteString("\"/>\n")
		}
		b.WriteString("</svg>\n")
		if b.Len() <= maxBytes {
			return b.Bytes(), nil
		}
		tol *= 1.5
	}
	return nil, fmt.Errorf("terrain: contours do not fit in %d bytes", maxBytes)
}
