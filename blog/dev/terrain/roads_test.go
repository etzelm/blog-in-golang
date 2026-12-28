package terrain

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type seg struct {
	class, name string
	parts       [][][2]float64
}

// roadFiles writes the segments as a shapefile and its attribute table
func roadFiles(segs []seg) (shp, dbf []byte) {
	le, be := binary.LittleEndian, binary.BigEndian
	head := make([]byte, 100)
	be.PutUint32(head, 9994)
	le.PutUint32(head[32:], 13)
	shp = head
	const fc, nm = 6, 10
	dh := make([]byte, 32+2*32+1)
	le.PutUint16(dh[8:], uint16(len(dh)))
	le.PutUint16(dh[10:], 1+fc+nm)
	copy(dh[32:], "mtfcc_code")
	dh[32+16] = fc
	copy(dh[64:], "name")
	dh[64+16] = nm
	dh[96] = 13
	dbf = dh
	for i, s := range segs {
		var b []byte
		if len(s.parts) == 0 {
			b = make([]byte, 4)
		} else {
			w, so, e, n := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
			var idx, pts []byte
			k := 0
			for _, p := range s.parts {
				idx = le.AppendUint32(idx, uint32(k))
				for _, c := range p {
					k++
					w, e, so, n = math.Min(w, c[0]), math.Max(e, c[0]), math.Min(so, c[1]), math.Max(n, c[1])
					pts = le.AppendUint64(le.AppendUint64(pts, math.Float64bits(c[0])), math.Float64bits(c[1]))
				}
			}
			b = le.AppendUint32(b, 13)
			for _, v := range []float64{w, so, e, n} {
				b = le.AppendUint64(b, math.Float64bits(v))
			}
			b = le.AppendUint32(le.AppendUint32(b, uint32(len(s.parts))), uint32(k))
			b = append(append(b, idx...), pts...)
		}
		shp = be.AppendUint32(be.AppendUint32(shp, uint32(i+1)), uint32(len(b)/2))
		shp = append(shp, b...)
		rec := []byte(" " + s.class + strings.Repeat(" ", fc-len(s.class)) + s.name + strings.Repeat(" ", nm-len(s.name)))
		dbf = append(dbf, rec...)
	}
	return shp, dbf
}

func writeZip(t *testing.T, files map[string][]byte) string {
	t.Helper()
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for n, d := range files {
		w, _ := z.Create(n)
		w.Write(d)
	}
	z.Close()
	p := filepath.Join(t.TempDir(), "roads.zip")
	if err := os.WriteFile(p, b.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

// decodeRoads reads the asset back
func decodeRoads(t *testing.T, b []byte) []Road {
	t.Helper()
	if string(b[:4]) != "RDS1" {
		t.Fatal("magic")
	}
	lines, points := binary.LittleEndian.Uint32(b[4:]), binary.LittleEndian.Uint32(b[8:])
	r := bytes.NewReader(b[12:])
	var out []Road
	sx, sy, total := int64(0), int64(0), uint64(0)
	for range lines {
		c, _ := r.ReadByte()
		n, _ := binary.ReadUvarint(r)
		total += n
		road := Road{Class: int(c)}
		x, y := sx, sy
		for i := range n {
			dx, _ := binary.ReadVarint(r)
			dy, err := binary.ReadVarint(r)
			if err != nil {
				t.Fatal(err)
			}
			x, y = x+dx, y+dy
			if i == 0 {
				sx, sy = x, y
			}
			road.Pts = append(road.Pts, pt{float64(x) * RoadUnitM, float64(y) * RoadUnitM})
		}
		out = append(out, road)
	}
	if r.Len() != 0 || total != uint64(points) {
		t.Fatalf("%d bytes left, %d points of %d", r.Len(), total, points)
	}
	return out
}

func TestBuildRoads(t *testing.T) {
	g, err := readGrid("../../public/terrain/terrain-wide.bin")
	if err != nil {
		t.Fatal(err)
	}
	pr := g.Proj()
	at := func(x, y float64) [2]float64 { lat, lon := pr.LatLon(x, y); return [2]float64{lon, lat} }
	line := func(p ...float64) [][][2]float64 {
		var l [][2]float64
		for i := 0; i < len(p); i += 2 {
			l = append(l, at(p[i], p[i+1]))
		}
		return [][][2]float64{l}
	}
	x0, _, _, _ := gridRect(g)
	segs := []seg{
		// a highway in two pieces, the second drawn backwards, and one that
		// leaves the map
		{"S1200", "US 20", line(0, 5000, 3000, 5000)},
		{"S1200", "US 20", line(6000, 5000, 3000, 5000)},
		{"S1100", "Off", line(x0-4000, 0, x0+4000, 0)},
		// a country road alone, a track, an empty shape and one far away
		{"S1400", "Lonely", line(-9000, -9000, -8000, -9000)},
		{"S1500", "Track", line(0, 0, 1000, 0)},
		{"S1400", "", nil},
		{"S1400", "Coast", [][][2]float64{{{-124, 44}, {-123.9, 44}}}},
	}
	// a neighbourhood: a street every 100 m
	for i := range 12 {
		y := float64(i) * 100
		segs = append(segs, seg{"S1400", "St", line(20000, y, 21200, y)})
	}
	shp, dbf := roadFiles(segs)
	o := DefaultRoadsOptions()
	o.Grid = "../../public/terrain/terrain-wide.bin"
	o.Out = filepath.Join(t.TempDir(), "roads.bin")
	var log bytes.Buffer
	o.Log = &log
	o.Src = writeZip(t, map[string][]byte{"Shape/Trans_RoadSegment_0.shp": shp, "Shape/Trans_RoadSegment_0.dbf": dbf})
	if err := BuildRoads(o); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(o.Out)
	rs := decodeRoads(t, b)
	// two highways and the middle of the neighbourhood; not the lonely road
	if len(rs) != 9 || !strings.Contains(log.String(), "9 lines") {
		t.Fatalf("%d roads; %s", len(rs), log.String())
	}
	// highways first, joined, cut at the edge, straight lines down to two points
	if rs[0].Class != RoadHighway || rs[1].Class != RoadHighway || rs[2].Class != RoadStreet {
		t.Error("order")
	}
	var us20, off Road
	for _, r := range rs[:2] {
		if math.Abs(r.Pts[0].y-5000) < 5 {
			us20 = r
		} else {
			off = r
		}
	}
	if len(us20.Pts) != 2 || math.Abs(pathLen(us20.Pts)-6000) > 5 {
		t.Errorf("US 20: %v", us20.Pts)
	}
	if math.Abs(pathLen(off.Pts)-4000) > 5 || math.Min(off.Pts[0].x, off.Pts[1].x) < x0-RoadUnitM {
		t.Errorf("not cut at the map's edge: %v", off.Pts)
	}

	fail := func(name string, change func(*RoadsOptions)) {
		t.Helper()
		bad := o
		change(&bad)
		if BuildRoads(bad) == nil {
			t.Error(name)
		}
	}
	fail("no grid", func(o *RoadsOptions) { o.Grid = "none" })
	fail("no source", func(o *RoadsOptions) { o.Src = "none" })
	fail("no roads in it", func(o *RoadsOptions) { o.Src = writeZip(t, map[string][]byte{"a": nil}) })
	fail("no table", func(o *RoadsOptions) {
		o.Src = writeZip(t, map[string][]byte{"Shape/Trans_RoadSegment_0.shp": shp})
	})
	fail("bad shapes", func(o *RoadsOptions) {
		o.Src = writeZip(t, map[string][]byte{"Shape/Trans_RoadSegment_0.shp": nil, "Shape/Trans_RoadSegment_0.dbf": dbf})
	})
	fail("cannot write", func(o *RoadsOptions) { o.Out = filepath.Join(t.TempDir(), "no", "x") })
	if DefaultRoadsOptions().SimplifyM > 5 {
		t.Error("streets would lose their bends")
	}
}

func TestShapeLinesRejects(t *testing.T) {
	box := Box{West: -180, East: 180, South: -90, North: 90}
	shp, dbf := roadFiles([]seg{{"S1400", "A", [][][2]float64{{{1, 1}, {2, 2}}, {{3, 3}, {4, 4}}}}})
	read := func(shp, dbf []byte) error {
		return shapeLines(bytes.NewReader(shp), bytes.NewReader(dbf), box, func(func(string) string, [][][2]float64) {})
	}
	n := 0
	err := shapeLines(bytes.NewReader(shp), bytes.NewReader(dbf), box, func(attr func(string) string, p [][][2]float64) {
		n++
		if attr("name") != "A" || attr("mtfcc_code") != "S1400" || attr("none") != "" || len(p) != 2 || p[1][1] != [2]float64{4, 4} {
			t.Errorf("read %v %v", attr("name"), p)
		}
	})
	if err != nil || n != 1 {
		t.Fatal(err, n)
	}
	edit := func(b []byte, f func(b []byte)) []byte { c := bytes.Clone(b); f(c); return c }
	le, be := binary.LittleEndian, binary.BigEndian
	const body = 108
	for name, c := range map[string][2][]byte{
		"empty shapes":        {nil, dbf},
		"points, not lines":   {edit(shp, func(b []byte) { le.PutUint32(b[32:], 1) }), dbf},
		"empty table":         {shp, nil},
		"table header":        {shp, edit(dbf, func(b []byte) { le.PutUint16(b[8:], 3) })},
		"table cut in fields": {shp, dbf[:50]},
		"field past the row":  {shp, edit(dbf, func(b []byte) { b[48] = 200 })},
		"record cut":          {shp[:104], dbf},
		"record size":         {edit(shp, func(b []byte) { be.PutUint32(b[104:], 1) }), dbf},
		"shape cut":           {shp[:150], dbf},
		"row missing":         {shp, dbf[:100]},
		"short shape":         {edit(shp[:body+20], func(b []byte) { be.PutUint32(b[104:], 10) }), dbf},
		"counts":              {edit(shp, func(b []byte) { le.PutUint32(b[body+40:], 9999) }), dbf},
		"parts":               {edit(shp, func(b []byte) { le.PutUint32(b[body+48:], 77) }), dbf},
	} {
		if read(c[0], c[1]) == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

func TestJoinRoads(t *testing.T) {
	r := func(class int, name string, p ...float64) Road {
		var l []pt
		for i := 0; i < len(p); i += 2 {
			l = append(l, pt{p[i], p[i+1]})
		}
		return Road{class, name, l}
	}
	// four pieces end to end in any direction make one line
	one := joinRoads([]Road{r(1, "A", 10, 0, 20, 0), r(1, "A", 10, 0, 0, 0), r(1, "A", 30, 0, 20, 0), r(1, "A", 30, 0, 40, 5)})
	if len(one) != 1 || len(one[0].Pts) != 5 || pathLen(one[0].Pts) < 41 || pathLen(one[0].Pts) > 41.5 {
		t.Errorf("joined: %v", one)
	}
	// a fork, another name, another class and a ring stay as they are
	in := []Road{r(1, "B", 0, 0, 10, 0), r(1, "B", 10, 0, 20, 0), r(1, "B", 10, 0, 10, 9), r(1, "C", 20, 0, 30, 0), r(0, "B", 20, 0, 30, 0), r(1, "D", 50, 0, 60, 0, 60, 9, 50, 0)}
	if got := joinRoads(in); len(got) != len(in) {
		t.Errorf("%d lines: %v", len(got), got)
	}
}

func TestClipLine(t *testing.T) {
	// in, out and in again; a line outside; one along the edge
	got := clipLine([]pt{{1, 1}, {15, 1}, {15, 5}, {5, 5}}, 0, 0, 10, 10)
	if len(got) != 2 || got[0][1] != (pt{10, 1}) || got[1][0] != (pt{10, 5}) || got[1][1] != (pt{5, 5}) {
		t.Errorf("%v", got)
	}
	if got := clipLine([]pt{{11, 1}, {11, 9}}, 0, 0, 10, 10); got != nil {
		t.Errorf("outside: %v", got)
	}
	if got := clipLine([]pt{{1, 1}, {2, 2}, {3, 3}}, 0, 0, 10, 10); len(got) != 1 || len(got[0]) != 3 {
		t.Errorf("inside: %v", got)
	}
}

func TestEncodeRoadsRejects(t *testing.T) {
	for _, r := range []Road{{Class: 0, Pts: []pt{{0, 0}}}, {Class: 9, Pts: []pt{{0, 0}, {1, 1}}}, {Class: -1, Pts: []pt{{0, 0}, {1, 1}}}} {
		if _, err := EncodeRoads([]Road{r}); err == nil {
			t.Errorf("%v accepted", r)
		}
	}
}

func TestCommittedRoads(t *testing.T) {
	b, err := os.ReadFile("../../public/terrain/roads.bin")
	if err != nil {
		t.Fatal(err)
	}
	if len(b) > 100_000 {
		t.Errorf("%d bytes", len(b))
	}
	g, err := readGrid("../../public/terrain/terrain-wide.bin")
	if err != nil {
		t.Fatal(err)
	}
	pr := g.Proj()
	near := func(lat, lon, r float64, class int) float64 {
		x, y := pr.XY(lat, lon)
		km := 0.0
		for _, l := range decodeRoads(t, b) {
			for i := 1; i < len(l.Pts); i++ {
				if l.Class == class && math.Hypot(l.Pts[i].x-x, l.Pts[i].y-y) < r {
					km += pathLen(l.Pts[i-1:i+1]) / 1000
				}
			}
		}
		return km
	}
	// downtown Bend and Redmond have streets, the top of South Sister none
	if km := near(44.058, -121.313, 1500, RoadStreet); km < 60 {
		t.Errorf("Bend: %.0f km of street", km)
	}
	if km := near(44.272, -121.174, 1500, RoadStreet); km < 40 {
		t.Errorf("Redmond: %.0f km of street", km)
	}
	if km := near(44.103, -121.769, 5000, RoadStreet) + near(44.103, -121.769, 5000, RoadHighway); km > 0 {
		t.Errorf("South Sister: %.0f km of road", km)
	}
	if km := near(44.058, -121.313, 3000, RoadHighway); km < 5 {
		t.Errorf("Bend: %.0f km of highway", km)
	}
}
