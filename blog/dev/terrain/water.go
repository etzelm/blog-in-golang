package terrain

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// WaterOptions configures BuildWater and the fetch.
type WaterOptions struct {
	Src, Out       string
	Grid, FineGrid string
	Box            Box
	MinKm2         float64
	OffsetDeg      float64
	SimplifyM      float64
	Log            io.Writer
}

// DefaultWaterOptions returns the settings for the committed water asset.
func DefaultWaterOptions() WaterOptions {
	return WaterOptions{
		Out:       "public/terrain/water.bin",
		Grid:      "public/terrain/terrain-wide.bin",
		FineGrid:  "public/terrain/terrain-core-fine.bin",
		Box:       Box{West: -122.40, East: -120.95, South: 43.70, North: 44.45},
		MinKm2:    0.05,
		OffsetDeg: 0.00005,
		SimplifyM: 20,
		Log:       io.Discard,
	}
}

// WaterUnitM is the coordinate step of the water asset (int16 metres / 2).
const WaterUnitM = 2

// Lake is one lake or reservoir ready to draw: a flat surface at HeightM.
type Lake struct {
	Name    string
	HeightM int     // water surface, metres, from our terrain grid
	AreaM2  float64 // triangulated area, after clipping and simplifying
	PolyM2  float64 // outer ring minus holes, for the triangulation check
	Source  string  // which grid and rule gave the height
	Pts     []pt    // local metres
	Tris    []int   // indices into Pts, three per triangle
}

// River is one named polyline draped on the terrain by the browser.
type River struct {
	Name string
	Pts  []pt
}

type nhdFeature struct {
	Attributes map[string]any `json:"attributes"`
	Geometry   struct {
		Rings [][][2]float64 `json:"rings"`
		Paths [][][2]float64 `json:"paths"`
	} `json:"geometry"`
}

func readNHD(path string) ([]nhdFeature, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var a struct {
		Features []nhdFeature `json:"features"`
	}
	if err := json.Unmarshal(b, &a); err != nil {
		return nil, fmt.Errorf("water: %s: %w", filepath.Base(path), err)
	}
	return a.Features, nil
}

// attr reads an attribute whatever the case of its key (the service answers
// GNIS_NAME on one layer and gnis_name on the other).
func attr(m map[string]any, key string) any {
	for k, v := range m {
		if strings.EqualFold(k, key) {
			return v
		}
	}
	return nil
}

func attrString(m map[string]any, key string) string {
	s, _ := attr(m, key).(string)
	return s
}

// ringArea is the signed area (counter-clockwise positive).
func ringArea(p []pt) float64 {
	a := 0.0
	for i := range p {
		j := (i + 1) % len(p)
		a += p[i].x*p[j].y - p[j].x*p[i].y
	}
	return a / 2
}

func inRing(q pt, p []pt) bool {
	in := false
	for i, j := 0, len(p)-1; i < len(p); j, i = i, i+1 {
		if (p[i].y > q.y) != (p[j].y > q.y) && q.x < (p[j].x-p[i].x)*(q.y-p[i].y)/(p[j].y-p[i].y)+p[i].x {
			in = !in
		}
	}
	return in
}

// clipRing cuts a closed ring to the rectangle (Sutherland-Hodgman).
func clipRing(p []pt, x0, y0, x1, y1 float64) []pt {
	edges := []struct {
		in  func(pt) bool
		cut func(a, b pt) pt
	}{
		{func(q pt) bool { return q.x >= x0 }, func(a, b pt) pt { t := (x0 - a.x) / (b.x - a.x); return pt{x0, a.y + t*(b.y-a.y)} }},
		{func(q pt) bool { return q.x <= x1 }, func(a, b pt) pt { t := (x1 - a.x) / (b.x - a.x); return pt{x1, a.y + t*(b.y-a.y)} }},
		{func(q pt) bool { return q.y >= y0 }, func(a, b pt) pt { t := (y0 - a.y) / (b.y - a.y); return pt{a.x + t*(b.x-a.x), y0} }},
		{func(q pt) bool { return q.y <= y1 }, func(a, b pt) pt { t := (y1 - a.y) / (b.y - a.y); return pt{a.x + t*(b.x-a.x), y1} }},
	}
	for _, e := range edges {
		if len(p) == 0 {
			return nil
		}
		var out []pt
		for i := range p {
			a, b := p[(i+len(p)-1)%len(p)], p[i]
			switch {
			case e.in(b) && e.in(a):
				out = append(out, b)
			case e.in(b):
				out = append(out, e.cut(a, b), b)
			case e.in(a):
				out = append(out, e.cut(a, b))
			}
		}
		p = out
	}
	return p
}

// selfCrossings counts the proper crossings between edges of a closed ring.
func selfCrossings(p []pt) int {
	n := 0
	for i := range p {
		for j := i + 2; j < len(p); j++ {
			if i == 0 && j == len(p)-1 {
				continue
			}
			if segsCross(p[i], p[(i+1)%len(p)], p[j], p[(j+1)%len(p)]) {
				n++
			}
		}
	}
	return n
}

// simplifyClean simplifies a ring without adding crossings: the tolerance
// halves (down to an eighth) until the ring crosses itself no more than the
// source did; failing that the source is kept.
func simplifyClean(p []pt, tol float64) []pt {
	src := selfCrossings(p)
	for k := 0; k < 4; k++ {
		if s := simplifyRing(p, tol); selfCrossings(s) <= src {
			return s
		}
		tol /= 2
	}
	return p
}

// simplifyRing is Douglas-Peucker on a closed ring, split at the vertex
// farthest from the first one.
func simplifyRing(p []pt, tol float64) []pt {
	if len(p) < 4 {
		return p
	}
	far, best := 0, -1.0
	for i, q := range p {
		if d := math.Hypot(q.x-p[0].x, q.y-p[0].y); d > best {
			far, best = i, d
		}
	}
	a := simplify(p[:far+1], tol)
	b := simplify(append(append([]pt{}, p[far:]...), p[0]), tol)
	return append(a[:len(a)-1], b[:len(b)-1]...)
}

// clearBridge rejects a bridge that runs through another vertex or whose
// middle lies inside a hole (both pass the proper-crossing test).
func clearBridge(m, p pt, all []pt, holes [][]pt) bool {
	for _, q := range all {
		if q == m || q == p {
			continue
		}
		if cross(m, p, q) == 0 && (q.x-m.x)*(q.x-p.x)+(q.y-m.y)*(q.y-p.y) < 0 {
			return false
		}
	}
	mid := pt{(m.x + p.x) / 2, (m.y + p.y) / 2}
	for _, h := range holes {
		if inRing(mid, h) {
			return false
		}
	}
	return true
}

func cross(o, a, b pt) float64 { return (a.x-o.x)*(b.y-o.y) - (a.y-o.y)*(b.x-o.x) }

// segsCross reports a proper crossing of segments ab and cd.
func segsCross(a, b, c, d pt) bool {
	d1, d2 := cross(c, d, a), cross(c, d, b)
	d3, d4 := cross(a, b, c), cross(a, b, d)
	return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

// Triangulate fills an outer ring with holes. Rings are in any orientation;
// the result indexes into the outer ring followed by each hole in order.
// Holes are joined to the outer ring by bridges, then ears are clipped.
func Triangulate(outer []pt, holes [][]pt) ([]pt, []int) {
	all := append([]pt{}, outer...)
	idx := make([]int, len(outer))
	for i := range idx {
		idx[i] = i
	}
	if ringArea(outer) < 0 {
		for i, j := 0, len(idx)-1; i < j; i, j = i+1, j-1 {
			idx[i], idx[j] = idx[j], idx[i]
		}
	}
	type hole struct {
		idx  []int
		maxX float64
		m    int // position of the rightmost vertex in idx
	}
	var hs []hole
	for _, h := range holes {
		off := len(all)
		all = append(all, h...)
		hi := make([]int, len(h))
		for i := range hi {
			hi[i] = off + i
		}
		if ringArea(h) > 0 {
			for i, j := 0, len(hi)-1; i < j; i, j = i+1, j-1 {
				hi[i], hi[j] = hi[j], hi[i]
			}
		}
		m := 0
		for i := range hi {
			if all[hi[i]].x > all[hi[m]].x {
				m = i
			}
		}
		hs = append(hs, hole{hi, all[hi[m]].x, m})
	}
	sort.Slice(hs, func(a, b int) bool { return hs[a].maxX > hs[b].maxX })
	for k, h := range hs {
		M := all[h.idx[h.m]]
		// the nearest vertex of the polygon so far that M can see
		order := make([]int, len(idx))
		for i := range order {
			order[i] = i
		}
		sort.Slice(order, func(a, b int) bool {
			pa, pb := all[idx[order[a]]], all[idx[order[b]]]
			return math.Hypot(pa.x-M.x, pa.y-M.y) < math.Hypot(pb.x-M.x, pb.y-M.y)
		})
		// a vertex that is already a bridge end appears twice in the ring;
		// splicing at the wrong copy would break the outline, so skip those
		seen := map[int]int{}
		for _, v := range idx {
			seen[v]++
		}
		at := order[0]
		for _, i := range order {
			P := all[idx[i]]
			ok := seen[idx[i]] == 1 && clearBridge(M, P, all, holes)
			for j := range idx {
				if segsCross(M, P, all[idx[j]], all[idx[(j+1)%len(idx)]]) {
					ok = false
					break
				}
			}
			for _, o := range hs[k:] {
				for j := range o.idx {
					if ok && segsCross(M, P, all[o.idx[j]], all[o.idx[(j+1)%len(o.idx)]]) {
						ok = false
					}
				}
			}
			if ok {
				at = i
				break
			}
		}
		ring := append(append([]int{}, h.idx[h.m:]...), h.idx[:h.m+1]...)
		next := append([]int{}, idx[:at+1]...)
		next = append(next, ring...)
		next = append(next, idx[at])
		idx = append(next, idx[at+1:]...)
	}
	// ear clipping on the joined ring (counter-clockwise)
	var tris []int
	same := func(a, b pt) bool { return a.x == b.x && a.y == b.y }
	for guard := 0; len(idx) > 3 && guard < 4*len(all)*len(all)+16; guard++ {
		clipped := false
		for i := range idx {
			ia, ib, ic := idx[(i+len(idx)-1)%len(idx)], idx[i], idx[(i+1)%len(idx)]
			a, b, c := all[ia], all[ib], all[ic]
			if cross(a, b, c) <= 0 {
				continue
			}
			ear := true
			for _, j := range idx {
				q := all[j]
				if j == ia || j == ib || j == ic || same(q, a) || same(q, b) || same(q, c) {
					continue
				}
				if cross(a, b, q) >= 0 && cross(b, c, q) >= 0 && cross(c, a, q) >= 0 {
					ear = false
					break
				}
			}
			if ear {
				tris = append(tris, ia, ib, ic)
				idx = append(idx[:i], idx[i+1:]...)
				clipped = true
				break
			}
		}
		if !clipped {
			// degenerate leftovers (collinear runs): drop the flattest vertex
			worst, wi := math.Inf(1), 0
			for i := range idx {
				a, b, c := all[idx[(i+len(idx)-1)%len(idx)]], all[idx[i]], all[idx[(i+1)%len(idx)]]
				if v := math.Abs(cross(a, b, c)); v < worst {
					worst, wi = v, i
				}
			}
			idx = append(idx[:wi], idx[wi+1:]...)
		}
	}
	if len(idx) == 3 && cross(all[idx[0]], all[idx[1]], all[idx[2]]) > 0 {
		tris = append(tris, idx...)
	}
	return all, tris
}

func triArea(p []pt, tris []int) float64 {
	a := 0.0
	for i := 0; i < len(tris); i += 3 {
		a += cross(p[tris[i]], p[tris[i+1]], p[tris[i+2]]) / 2
	}
	return a
}

// gridMinInside is the lowest cell of g whose centre lies inside the outer
// ring and outside every hole; ok is false when no centre does.
func gridMinInside(g *Grid, outer []pt, holes [][]pt) (float64, bool) {
	x0, y0, x1, y1 := bounds(outer)
	c0, c1 := int(math.Floor((x0-g.X0M)/g.CellM)), int(math.Ceil((x1-g.X0M)/g.CellM))
	r0, r1 := int(math.Floor((g.Y0M-y1)/g.CellM)), int(math.Ceil((g.Y0M-y0)/g.CellM))
	lo, ok := math.Inf(1), false
	for r := max(0, r0); r <= min(g.H-1, r1); r++ {
		for c := max(0, c0); c <= min(g.W-1, c1); c++ {
			q := pt{g.X0M + float64(c)*g.CellM, g.Y0M - float64(r)*g.CellM}
			if !inRing(q, outer) {
				continue
			}
			inHole := false
			for _, h := range holes {
				inHole = inHole || inRing(q, h)
			}
			if !inHole {
				lo, ok = math.Min(lo, g.At(c, r)), true
			}
		}
	}
	return lo, ok
}

// gridBilinear samples g at a local position (clamped to the grid).
func gridBilinear(g *Grid, q pt) float64 {
	fc := math.Max(0, math.Min(float64(g.W-1), (q.x-g.X0M)/g.CellM))
	fr := math.Max(0, math.Min(float64(g.H-1), (g.Y0M-q.y)/g.CellM))
	c, r := min(int(fc), g.W-2), min(int(fr), g.H-2)
	tx, ty := fc-float64(c), fr-float64(r)
	top := g.At(c, r)*(1-tx) + g.At(c+1, r)*tx
	bot := g.At(c, r+1)*(1-tx) + g.At(c+1, r+1)*tx
	return top*(1-ty) + bot*ty
}

func bounds(p []pt) (x0, y0, x1, y1 float64) {
	x0, y0, x1, y1 = math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for _, q := range p {
		x0, y0, x1, y1 = math.Min(x0, q.x), math.Min(y0, q.y), math.Max(x1, q.x), math.Max(y1, q.y)
	}
	return
}

func gridRect(g *Grid) (x0, y0, x1, y1 float64) {
	return g.X0M, g.Y0M - float64(g.H-1)*g.CellM, g.X0M + float64(g.W-1)*g.CellM, g.Y0M
}

// lakeHeight is the water surface from our grids: the lowest cell inside the
// lake on the finest grid that covers it, else the lowest bilinear sample at
// its outline on the wide grid.
func lakeHeight(wide, fine *Grid, outer []pt, holes [][]pt) (float64, string) {
	x0, y0, x1, y1 := bounds(outer)
	if fine != nil {
		fx0, fy0, fx1, fy1 := gridRect(fine)
		if x0 >= fx0 && x1 <= fx1 && y0 >= fy0 && y1 <= fy1 {
			if v, ok := gridMinInside(fine, outer, holes); ok {
				return v, "fine-min"
			}
		}
	}
	if v, ok := gridMinInside(wide, outer, holes); ok {
		return v, "wide-min"
	}
	lo := math.Inf(1)
	for _, q := range outer {
		lo = math.Min(lo, gridBilinear(wide, q))
	}
	return lo, "wide-outline"
}

// buildLakes turns NHD waterbody features into lakes inside the wide grid.
func buildLakes(fs []nhdFeature, wide, fine *Grid, tol float64) []Lake {
	p := wide.Proj()
	gx0, gy0, gx1, gy1 := gridRect(wide)
	var out []Lake
	for _, f := range fs {
		var outers, holes [][]pt
		for _, r := range f.Geometry.Rings {
			ring := make([]pt, 0, len(r))
			for _, ll := range r {
				x, y := p.XY(ll[1], ll[0])
				ring = append(ring, pt{x, y})
			}
			if len(ring) > 1 && ring[0] == ring[len(ring)-1] {
				ring = ring[:len(ring)-1]
			}
			ring = clipRing(ring, gx0, gy0, gx1, gy1)
			if len(ring) < 3 {
				continue
			}
			ring = simplifyClean(ring, tol)
			// ArcGIS: outer rings clockwise, holes counter-clockwise
			a := ringArea(ring)
			if len(ring) < 3 || math.Abs(a) < 2000 {
				continue
			}
			if a < 0 {
				outers = append(outers, ring)
			} else {
				holes = append(holes, ring)
			}
		}
		for _, o := range outers {
			var mine [][]pt
			for _, h := range holes {
				if inRing(h[0], o) {
					mine = append(mine, h)
				}
			}
			pts, tris := Triangulate(o, mine)
			if len(tris) == 0 {
				continue
			}
			h, src := lakeHeight(wide, fine, o, mine)
			poly := math.Abs(ringArea(o))
			for _, hr := range mine {
				poly -= math.Abs(ringArea(hr))
			}
			out = append(out, Lake{Name: attrString(f.Attributes, "GNIS_NAME"), HeightM: int(math.Round(h)), AreaM2: triArea(pts, tris), PolyM2: poly, Source: src, Pts: pts, Tris: tris})
		}
	}
	sort.SliceStable(out, func(a, b int) bool { return out[a].AreaM2 > out[b].AreaM2 })
	return out
}

// buildRivers turns NHD flowlines into named polylines inside the wide grid,
// without the stretches that run through a lake.
func buildRivers(fs []nhdFeature, wide *Grid, lakes []Lake, tol float64) []River {
	p := wide.Proj()
	gx0, gy0, gx1, gy1 := gridRect(wide)
	wet := func(q pt) bool {
		for _, l := range lakes {
			for i := 0; i < len(l.Tris); i += 3 {
				a, b, c := l.Pts[l.Tris[i]], l.Pts[l.Tris[i+1]], l.Pts[l.Tris[i+2]]
				if cross(a, b, q) >= 0 && cross(b, c, q) >= 0 && cross(c, a, q) >= 0 {
					return true
				}
			}
		}
		return false
	}
	var out []River
	for _, f := range fs {
		name := attrString(f.Attributes, "GNIS_NAME")
		for _, path := range f.Geometry.Paths {
			var run []pt
			flush := func() {
				if len(run) >= 2 {
					s := simplify(run, tol)
					if pathLen(s) >= 100 {
						out = append(out, River{Name: name, Pts: s})
					}
				}
				run = nil
			}
			for _, ll := range path {
				x, y := p.XY(ll[1], ll[0])
				q := pt{x, y}
				if q.x < gx0 || q.x > gx1 || q.y < gy0 || q.y > gy1 || wet(q) {
					flush()
					continue
				}
				run = append(run, q)
			}
			flush()
		}
	}
	return out
}

func pathLen(p []pt) float64 {
	n := 0.0
	for i := 1; i < len(p); i++ {
		n += math.Hypot(p[i].x-p[i-1].x, p[i].y-p[i-1].y)
	}
	return n
}

// EncodeWater writes the WTR1 asset, little endian:
//
//	header 24 bytes: "WTR1", u16 version 1, u16 lakes, u16 rivers, u16 names,
//	  u32 lake vertices, u32 lake indices, u32 river points
//	names: u8 byte length and UTF-8 text each
//	lakes: u16 name (0xffff none), u16 surface metres, u16 area hectares,
//	  u16 vertices, u32 indices each
//	lake vertices: i16 x, i16 y (east and north, 2 m steps from the grid centre)
//	lake indices: u16, local to their lake, three per triangle
//	rivers: u16 name, u16 points each; then the river points as i16 x, i16 y
func EncodeWater(lakes []Lake, rivers []River) ([]byte, error) {
	names := []string{}
	ix := map[string]int{}
	name := func(s string) uint16 {
		if s == "" {
			return 0xffff
		}
		if i, ok := ix[s]; ok {
			return uint16(i)
		}
		ix[s] = len(names)
		names = append(names, s)
		return uint16(len(names) - 1)
	}
	var nv, ni, nr int
	for _, l := range lakes {
		if len(l.Pts) > 0xffff {
			return nil, fmt.Errorf("water: lake %q has %d vertices", l.Name, len(l.Pts))
		}
		nv, ni = nv+len(l.Pts), ni+len(l.Tris)
	}
	for _, r := range rivers {
		if len(r.Pts) > 0xffff {
			return nil, fmt.Errorf("water: river %q has %d points", r.Name, len(r.Pts))
		}
		nr += len(r.Pts)
	}
	if len(lakes) > 0xffff || len(rivers) > 0xffff {
		return nil, errors.New("water: too many features")
	}
	lakeName := make([]uint16, len(lakes))
	for i, l := range lakes {
		lakeName[i] = name(l.Name)
	}
	riverName := make([]uint16, len(rivers))
	for i, r := range rivers {
		riverName[i] = name(r.Name)
	}
	var b bytes.Buffer
	le := binary.LittleEndian
	w := func(v any) { _ = binary.Write(&b, le, v) }
	b.WriteString("WTR1")
	w(uint16(1))
	w(uint16(len(lakes)))
	w(uint16(len(rivers)))
	w(uint16(len(names)))
	w(uint32(nv))
	w(uint32(ni))
	w(uint32(nr))
	for _, s := range names {
		if len(s) > 255 {
			return nil, fmt.Errorf("water: name %q too long", s)
		}
		b.WriteByte(byte(len(s)))
		b.WriteString(s)
	}
	for i, l := range lakes {
		if l.HeightM < 0 || l.HeightM > 0xffff {
			return nil, fmt.Errorf("water: lake %q height %d", l.Name, l.HeightM)
		}
		w(lakeName[i])
		w(uint16(l.HeightM))
		w(uint16(math.Min(0xffff, math.Round(l.AreaM2/1e4))))
		w(uint16(len(l.Pts)))
		w(uint32(len(l.Tris)))
	}
	q := func(v float64) (int16, error) {
		s := math.Round(v / WaterUnitM)
		if s < math.MinInt16 || s > math.MaxInt16 {
			return 0, fmt.Errorf("water: coordinate %.0f m out of range", v)
		}
		return int16(s), nil
	}
	wp := func(p pt) error {
		x, err := q(p.x)
		if err != nil {
			return err
		}
		y, err := q(p.y)
		if err != nil {
			return err
		}
		w(x)
		w(y)
		return nil
	}
	for _, l := range lakes {
		for _, p := range l.Pts {
			if err := wp(p); err != nil {
				return nil, err
			}
		}
	}
	for _, l := range lakes {
		for _, t := range l.Tris {
			w(uint16(t))
		}
	}
	for i, r := range rivers {
		w(riverName[i])
		w(uint16(len(r.Pts)))
	}
	for _, r := range rivers {
		for _, p := range r.Pts {
			if err := wp(p); err != nil {
				return nil, err
			}
		}
	}
	return b.Bytes(), nil
}

func readGrid(path string) (*Grid, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Decode(b)
}

// BuildWater turns the saved NHD answers into the water asset.
func BuildWater(o WaterOptions) error {
	wide, err := readGrid(o.Grid)
	if err != nil {
		return err
	}
	var fine *Grid
	if o.FineGrid != "" {
		if fine, err = readGrid(o.FineGrid); err != nil {
			return err
		}
	}
	lf, err := readNHD(filepath.Join(o.Src, "nhd-lakes.json"))
	if err != nil {
		return err
	}
	rf, err := readNHD(filepath.Join(o.Src, "nhd-rivers.json"))
	if err != nil {
		return err
	}
	lakes := buildLakes(lf, wide, fine, o.SimplifyM)
	rivers := buildRivers(rf, wide, lakes, o.SimplifyM)
	b, err := EncodeWater(lakes, rivers)
	if err != nil {
		return err
	}
	if err := os.WriteFile(o.Out, b, 0o644); err != nil {
		return err
	}
	nt, np := 0, 0
	for _, l := range lakes {
		nt += len(l.Tris) / 3
		fmt.Fprintf(o.Log, "lake %-28q %5d m %8.3f km2 %4d pts %s fill %.4f\n", l.Name, l.HeightM, l.AreaM2/1e6, len(l.Pts), l.Source, l.AreaM2/l.PolyM2)
	}
	for _, r := range rivers {
		np += len(r.Pts)
	}
	fmt.Fprintf(o.Log, "water: %d lakes (%d triangles), %d river lines (%d points), %d bytes (%d gzipped)\n", len(lakes), nt, len(rivers), np, len(b), gzipSize(b))
	return nil
}
