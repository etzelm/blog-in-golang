package terrain

import (
	"archive/zip"
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"slices"
	"sort"
	"strings"
)

// Road classes of the asset, widest first.
const (
	RoadHighway = iota // primary and secondary highways
	RoadStreet         // local streets, only in built-up areas
	roadClasses
)

// RoadUnitM is the coordinate step of the road asset, metres.
const RoadUnitM = 2

// RoadsOptions configures BuildRoads.
type RoadsOptions struct {
	Src, Out  string
	Grid      string
	SimplifyM float64
	Log       io.Writer
}

// DefaultRoadsOptions returns the settings for the committed road asset.
func DefaultRoadsOptions() RoadsOptions {
	return RoadsOptions{
		Out:       "public/terrain/roads.bin",
		Grid:      "public/terrain/terrain-wide.bin",
		SimplifyM: 2.5,
		Log:       io.Discard,
	}
}

// Road is one line of the asset, in local metres.
type Road struct {
	Class int
	Name  string
	Pts   []pt
}

// roadClass maps the Census feature class code (MTFCC) to a road class; false
// for what is not drawn: tracks, trails, private and parking lot lanes.
func roadClass(mtfcc string) (int, bool) {
	switch mtfcc {
	case "S1100", "S1200":
		return RoadHighway, true
	case "S1400", "S1630", "S1640":
		return RoadStreet, true
	}
	return 0, false
}

// shapeLines reads a polyline shapefile and its attribute table side by side
// and calls f with the attributes and the parts of every shape whose box
// touches the wanted one. Types 3, 13 and 23 (plain, with heights, with
// measures) all start with the same lines.
func shapeLines(shp, dbf io.Reader, box Box, f func(attr func(string) string, parts [][][2]float64)) error {
	le, be := binary.LittleEndian, binary.BigEndian
	sr, dr := bufio.NewReaderSize(shp, 1<<20), bufio.NewReaderSize(dbf, 1<<20)
	head := make([]byte, 100)
	if _, err := io.ReadFull(sr, head); err != nil || be.Uint32(head) != 9994 || le.Uint32(head[32:])%10 != 3 {
		return errors.New("roads: not a polyline shapefile")
	}
	dh := make([]byte, 32)
	if _, err := io.ReadFull(dr, dh); err != nil {
		return errors.New("roads: no attribute table")
	}
	hl, rl := int(le.Uint16(dh[8:])), int(le.Uint16(dh[10:]))
	if hl < 33 || rl < 2 {
		return errors.New("roads: attribute table header")
	}
	fields := make([]byte, hl-32)
	if _, err := io.ReadFull(dr, fields); err != nil {
		return fmt.Errorf("roads: attribute table: %w", err)
	}
	type span struct{ from, to int }
	at := map[string]span{}
	for off := 1; len(fields) >= 32 && fields[0] != 13; fields = fields[32:] {
		n := int(fields[16])
		name, _, _ := strings.Cut(string(fields[:11]), "\x00")
		at[strings.ToLower(name)] = span{off, off + n}
		if off += n; off > rl {
			return errors.New("roads: attribute table fields")
		}
	}
	rec := make([]byte, rl)
	attr := func(k string) string {
		s, ok := at[k]
		if !ok {
			return ""
		}
		return strings.TrimSpace(string(rec[s.from:s.to]))
	}
	rh := make([]byte, 8)
	var body []byte
	for {
		if _, err := io.ReadFull(sr, rh); errors.Is(err, io.EOF) {
			return nil
		} else if err != nil {
			return fmt.Errorf("roads: shape record: %w", err)
		}
		n := int(be.Uint32(rh[4:])) * 2
		if n < 4 || n > 1<<26 {
			return fmt.Errorf("roads: shape record of %d bytes", n)
		}
		if cap(body) < n {
			body = make([]byte, n)
		}
		body = body[:n]
		if _, err := io.ReadFull(sr, body); err != nil {
			return fmt.Errorf("roads: shape: %w", err)
		}
		if _, err := io.ReadFull(dr, rec); err != nil {
			return fmt.Errorf("roads: attribute row: %w", err)
		}
		if le.Uint32(body) == 0 {
			continue // a null shape
		}
		if n < 44 {
			return errors.New("roads: short shape")
		}
		num := func(o int) float64 { return math.Float64frombits(le.Uint64(body[o:])) }
		if num(4) > box.East || num(20) < box.West || num(12) > box.North || num(28) < box.South {
			continue
		}
		np, nv := int(le.Uint32(body[36:])), int(le.Uint32(body[40:]))
		if np < 1 || nv < 1 || np > n || nv > n || 44+4*np+16*nv > n {
			return errors.New("roads: shape counts")
		}
		parts := make([][][2]float64, np)
		for i := range parts {
			from, to := int(le.Uint32(body[44+4*i:])), nv
			if i+1 < np {
				to = int(le.Uint32(body[48+4*i:]))
			}
			if from > to || to > nv {
				return errors.New("roads: shape parts")
			}
			for v := from; v < to; v++ {
				o := 44 + 4*np + 16*v
				parts[i] = append(parts[i], [2]float64{num(o), num(o + 8)})
			}
		}
		f(attr, parts)
	}
}

// townCellM is the side of the squares street length is counted in, and
// townKmPerSqKm the street density that makes a place a neighbourhood: country
// roads on the mile grid come to about 1.3, a suburb to 10 and more.
const (
	townCellM     = 250
	townKmPerSqKm = 5
)

// neighbourhoods reports for a local position whether the streets about it are
// as dense as in a town, over a square of three cells. This finds the houses
// under the trees west of Bend, which the land cover calls forest.
func neighbourhoods(rs []Road) func(p pt) bool {
	type cell struct{ c, r int }
	at := func(p pt) cell { return cell{int(math.Floor(p.x / townCellM)), int(math.Floor(p.y / townCellM))} }
	km := map[cell]float64{}
	for _, r := range rs {
		if r.Class != RoadStreet {
			continue
		}
		for i := 1; i < len(r.Pts); i++ {
			a, b := r.Pts[i-1], r.Pts[i]
			l := math.Hypot(b.x-a.x, b.y-a.y)
			n := int(math.Ceil(l / 50))
			for k := 0; k < n; k++ {
				t := (float64(k) + 0.5) / float64(n)
				km[at(pt{a.x + t*(b.x-a.x), a.y + t*(b.y-a.y)})] += l / float64(n) / 1000
			}
		}
	}
	return func(p pt) bool {
		m := at(p)
		sum := 0.0
		for r := -1; r <= 1; r++ {
			for c := -1; c <= 1; c++ {
				sum += km[cell{m.c + c, m.r + r}]
			}
		}
		side := 3 * townCellM / 1000.0
		return sum/(side*side) >= townKmPerSqKm
	}
}

// joinRoads puts lines of one class and name end to end where exactly two of
// them meet, so the asset holds fewer, longer lines.
func joinRoads(in []Road) []Road {
	type key struct {
		class int
		name  string
		x, y  int
	}
	at := func(r *Road, p pt) key {
		return key{r.Class, r.Name, int(math.Round(p.x * 2)), int(math.Round(p.y * 2))}
	}
	ends := map[key][]int{}
	alive := make([]bool, len(in))
	rs := append([]Road(nil), in...)
	add := func(i int) {
		for _, p := range []pt{rs[i].Pts[0], rs[i].Pts[len(rs[i].Pts)-1]} {
			k := at(&rs[i], p)
			ends[k] = append(ends[k], i)
		}
	}
	for i := range rs {
		alive[i] = true
		add(i)
	}
	drop := func(k key, i int) {
		l := ends[k][:0]
		for _, j := range ends[k] {
			if j != i {
				l = append(l, j)
			}
		}
		ends[k] = l
	}
	for i := range rs {
		for alive[i] {
			joined := false
			for _, tail := range []bool{true, false} {
				p := rs[i].Pts
				e := p[0]
				if tail {
					e = p[len(p)-1]
				}
				k := at(&rs[i], e)
				if l := ends[k]; len(l) != 2 || l[0] == l[1] {
					continue
				}
				j := ends[k][0]
				if j == i {
					j = ends[k][1]
				}
				q := append([]pt(nil), rs[j].Pts...)
				if (at(&rs[j], q[0]) == k) != tail {
					for a, b := 0, len(q)-1; a < b; a, b = a+1, b-1 {
						q[a], q[b] = q[b], q[a]
					}
				}
				for _, z := range []pt{rs[j].Pts[0], rs[j].Pts[len(rs[j].Pts)-1]} {
					drop(at(&rs[j], z), j)
				}
				for _, z := range []pt{p[0], p[len(p)-1]} {
					drop(at(&rs[i], z), i)
				}
				if tail {
					rs[i].Pts = append(append([]pt(nil), p...), q[1:]...)
				} else {
					rs[i].Pts = append(q, p[1:]...)
				}
				alive[j] = false
				add(i)
				joined = true
				break
			}
			if !joined {
				break
			}
		}
	}
	var out []Road
	for i, r := range rs {
		if alive[i] {
			out = append(out, r)
		}
	}
	return out
}

// EncodeRoads writes the RDS1 asset, little endian: "RDS1", u32 lines, u32
// points; then per line u8 class, uvarint points, and per point the zigzag
// varint steps (east, north, in RoadUnitM) from the point before it, the first
// from the first point of the line before.
func EncodeRoads(rs []Road) ([]byte, error) {
	var b bytes.Buffer
	n := 0
	for _, r := range rs {
		n += len(r.Pts)
	}
	b.WriteString("RDS1")
	b.Write(binary.LittleEndian.AppendUint32(nil, uint32(len(rs))))
	b.Write(binary.LittleEndian.AppendUint32(nil, uint32(n)))
	sx, sy := 0, 0
	for _, r := range rs {
		if len(r.Pts) < 2 || r.Class < 0 || r.Class >= roadClasses {
			return nil, fmt.Errorf("roads: line %q: class %d, %d points", r.Name, r.Class, len(r.Pts))
		}
		b.WriteByte(byte(r.Class))
		b.Write(binary.AppendUvarint(nil, uint64(len(r.Pts))))
		x, y := sx, sy
		for i, p := range r.Pts {
			qx, qy := int(math.Round(p.x/RoadUnitM)), int(math.Round(p.y/RoadUnitM))
			b.Write(binary.AppendVarint(nil, int64(qx-x)))
			b.Write(binary.AppendVarint(nil, int64(qy-y)))
			x, y = qx, qy
			if i == 0 {
				sx, sy = qx, qy
			}
		}
	}
	return b.Bytes(), nil
}

// clipLine cuts a line to the pieces inside the rectangle.
func clipLine(p []pt, x0, y0, x1, y1 float64) [][]pt {
	var out [][]pt
	var cur []pt
	flush := func() {
		if len(cur) > 1 {
			out = append(out, cur)
		}
		cur = nil
	}
	for i := 1; i < len(p); i++ {
		a, b := p[i-1], p[i]
		t0, t1 := 0.0, 1.0
		ok := true
		for _, e := range [][2]float64{{a.x - b.x, a.x - x0}, {b.x - a.x, x1 - a.x}, {a.y - b.y, a.y - y0}, {b.y - a.y, y1 - a.y}} {
			switch {
			case e[0] == 0:
				ok = ok && e[1] >= 0
			case e[0] < 0:
				t0 = math.Max(t0, e[1]/e[0])
			default:
				t1 = math.Min(t1, e[1]/e[0])
			}
		}
		if !ok || t0 >= t1 {
			flush()
			continue
		}
		at := func(t float64) pt { return pt{a.x + t*(b.x-a.x), a.y + t*(b.y-a.y)} }
		if len(cur) == 0 || t0 > 0 {
			flush()
			cur = append(cur, at(t0))
		}
		cur = append(cur, at(t1))
		if t1 < 1 {
			flush()
		}
	}
	flush()
	return out
}

// BuildRoads turns the USGS National Transportation Dataset for a state
// (TRAN_<state>_State_Shape.zip) into the road asset.
func BuildRoads(o RoadsOptions) error {
	g, err := readGrid(o.Grid)
	if err != nil {
		return err
	}
	x0, y0, x1, y1 := gridRect(g)
	pr := g.Proj()
	s, w := pr.LatLon(x0, y0)
	n, e := pr.LatLon(x1, y1)
	z, err := zip.OpenReader(o.Src)
	if err != nil {
		return err
	}
	defer z.Close()
	var rs []Road
	seen := 0
	for i := 0; ; i++ {
		base := fmt.Sprintf("Shape/Trans_RoadSegment_%d", i)
		shp, err := z.Open(base + ".shp")
		if err != nil {
			if i == 0 {
				return errors.New("roads: no road segments in the archive")
			}
			break
		}
		dbf, err := z.Open(base + ".dbf")
		if err != nil {
			return err
		}
		err = shapeLines(shp, dbf, Box{West: w, East: e, South: s, North: n}, func(attr func(string) string, parts [][][2]float64) {
			class, ok := roadClass(attr("mtfcc_code"))
			if !ok {
				return
			}
			seen++
			for _, part := range parts {
				line := make([]pt, len(part))
				for k, c := range part {
					line[k].x, line[k].y = pr.XY(c[1], c[0])
				}
				for _, l := range clipLine(line, x0, y0, x1, y1) {
					rs = append(rs, Road{Class: class, Name: attr("name"), Pts: l})
				}
			}
		})
		if err != nil {
			return err
		}
	}
	town := neighbourhoods(rs)
	rs = joinRoads(slices.DeleteFunc(rs, func(r Road) bool { return r.Class == RoadStreet && !town(r.Pts[len(r.Pts)/2]) }))
	for i := range rs {
		rs[i].Pts = simplify(rs[i].Pts, o.SimplifyM)
	}
	// a loop smaller than the step comes down to a point
	rs = slices.DeleteFunc(rs, func(r Road) bool { return pathLen(r.Pts) < 2*RoadUnitM })
	points := 0
	km := [roadClasses]float64{}
	for i := range rs {
		points += len(rs[i].Pts)
		km[rs[i].Class] += pathLen(rs[i].Pts) / 1000
	}
	// west to east in 4 km strips: neighbours in the file are neighbours on the
	// ground, so the steps are short
	sort.SliceStable(rs, func(a, b int) bool {
		p, q := rs[a].Pts[0], rs[b].Pts[0]
		if rs[a].Class != rs[b].Class {
			return rs[a].Class < rs[b].Class
		}
		if sp, sq := math.Floor(p.x/4000), math.Floor(q.x/4000); sp != sq {
			return sp < sq
		}
		return p.y < q.y
	})
	b, err := EncodeRoads(rs)
	if err != nil {
		return err
	}
	fmt.Fprintf(o.Log, "roads: %d segments in the box, %d lines, %d points, %.0f km of highway, %.0f km of street, %d bytes\n", seen, len(rs), points, km[RoadHighway], km[RoadStreet], len(b))
	return os.WriteFile(o.Out, b, 0o644)
}
