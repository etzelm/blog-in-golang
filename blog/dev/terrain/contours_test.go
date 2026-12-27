package terrain

import (
	"math"
	"strings"
	"testing"
)

func coneGrid(n int, apex, slope float64) *Grid {
	g := &Grid{W: n, H: n, CellM: 100, X0M: -float64(n/2) * 100, Y0M: float64(n/2) * 100, Z: make([]float32, n*n)}
	for r := 0; r < n; r++ {
		for c := 0; c < n; c++ {
			g.Z[r*n+c] = float32(apex - slope*math.Hypot(float64(c-n/2), float64(r-n/2)))
		}
	}
	return g
}

func TestContoursConeClosed(t *testing.T) {
	g := coneGrid(41, 100, 1)
	ls := Contours(g, 0, 0, 40, 40, 88) // radius 12 cells
	if len(ls) != 1 || !ls[0].Closed {
		t.Fatalf("want one closed loop, got %d (closed=%v)", len(ls), len(ls) > 0 && ls[0].Closed)
	}
	for _, p := range ls[0].Pts {
		if r := math.Hypot(p[0]-20, p[1]-20); math.Abs(r-12) > 0.1 {
			t.Fatalf("point %v at radius %.3f", p, r)
		}
	}
	if len(ls[0].Pts) < 40 {
		t.Fatalf("only %d points", len(ls[0].Pts))
	}
	if n := len(Contours(g, 0, 0, 40, 40, 500)); n != 0 {
		t.Fatalf("level above the summit gave %d lines", n)
	}
}

func TestContoursOpenAndJoin(t *testing.T) {
	g := coneGrid(41, 100, 1)
	// Cutting the window at row 25 leaves an arch whose scan start is its apex,
	// so the chain is extended both forward and backward.
	ls := Contours(g, 0, 0, 40, 25, 88)
	if len(ls) != 1 || ls[0].Closed {
		t.Fatalf("want one open arch, got %d", len(ls))
	}
	first, last := ls[0].Pts[0], ls[0].Pts[len(ls[0].Pts)-1]
	if first[1] != 25 || last[1] != 25 {
		t.Fatalf("arch ends %v %v should lie on row 25", first, last)
	}
}

func TestContoursAllCases(t *testing.T) {
	for idx := 0; idx < 16; idx++ {
		var z [4]float32
		for i := range z {
			z[i] = 0
			if idx&(1<<i) != 0 {
				z[i] = 10
			}
		}
		// grid order tl, tr, bl, br
		g := &Grid{W: 2, H: 2, CellM: 1, Z: []float32{z[0], z[1], z[3], z[2]}}
		n := len(Contours(g, 0, 0, 1, 1, 5))
		want := 1
		switch idx {
		case 0, 15:
			want = 0
		case 5, 10:
			want = 2
		}
		if n != want {
			t.Errorf("case %d: %d lines, want %d", idx, n, want)
		}
	}
	// Saddle: tl and br high, tr and bl low. A low centre separates the highs.
	low := &Grid{W: 2, H: 2, CellM: 1, Z: []float32{10, 0, 0, 10}}
	hi := &Grid{W: 2, H: 2, CellM: 1, Z: []float32{10, 4.9, 4.9, 10}}
	touch := func(ls []Polyline, edge func(p [2]float64) bool) int {
		n := 0
		for _, l := range ls {
			for _, p := range l.Pts {
				if edge(p) {
					n++
					break
				}
			}
		}
		return n
	}
	lowLines := Contours(low, 0, 0, 1, 1, 5)
	// Low centre: one line joins the left and top edges, the other the right and bottom edges.
	for _, l := range lowLines {
		left := touch([]Polyline{l}, func(p [2]float64) bool { return p[0] == 0 })
		top := touch([]Polyline{l}, func(p [2]float64) bool { return p[1] == 0 })
		right := touch([]Polyline{l}, func(p [2]float64) bool { return p[0] == 1 })
		if !((left == 1 && top == 1) || (right == 1 && touch([]Polyline{l}, func(p [2]float64) bool { return p[1] == 1 }) == 1)) {
			t.Fatalf("low-centre saddle joined wrong edges: %v", l.Pts)
		}
	}
	for _, l := range Contours(hi, 0, 0, 1, 1, 5) {
		if touch([]Polyline{l}, func(p [2]float64) bool { return p[0] == 0 }) == 1 && touch([]Polyline{l}, func(p [2]float64) bool { return p[1] == 0 }) == 1 {
			t.Fatalf("high-centre saddle must cut the corners instead: %v", l.Pts)
		}
	}
}

func TestContourSVG(t *testing.T) {
	g := coneGrid(41, 1000, 10) // 1000 m apex falling 10 m per cell, so levels 100..1000 step 100 plus some
	b, err := ContourSVG(g, 2, 3, 38, 36, 100, 10, 0.5, 40000)
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	for _, want := range []string{
		`viewBox="0 0 360 330"`, `data-x0="` + num(g.X0M+200) + `"`, `data-y0="` + num(g.Y0M-300) + `"`, `data-unit="10"`,
		`stroke="currentColor"`, `fill="none"`, `vector-effect="non-scaling-stroke"`, `data-m="900"`, "Z",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %s in\n%.400s", want, s)
		}
	}
	if strings.Contains(s, "NaN") {
		t.Fatal("NaN in output")
	}
	// A tight limit forces the tolerance up until the file fits.
	tight, err := ContourSVG(g, 2, 3, 38, 36, 100, 10, 0.01, len(b)-30)
	if err != nil {
		t.Fatal(err)
	}
	if len(tight) >= len(b) {
		t.Fatal("tolerance was not raised")
	}
	if _, err := ContourSVG(g, 2, 3, 38, 36, 100, 10, 0.5, 50); err == nil || !strings.Contains(err.Error(), "do not fit") {
		t.Fatalf("limit: %v", err)
	}
	// A huge tolerance reduces closed rings to nothing; the output stays valid.
	if _, err := ContourSVG(g, 2, 3, 38, 36, 100, 10, 1e9, 40000); err != nil {
		t.Fatal(err)
	}
	for _, c := range [][4]int{{-1, 0, 5, 5}, {0, 0, 41, 5}, {5, 0, 5, 5}, {0, 0, 5, 41}} {
		if _, err := ContourSVG(g, c[0], c[1], c[2], c[3], 100, 10, 0.5, 40000); err == nil {
			t.Errorf("window %v accepted", c)
		}
	}
	if _, err := ContourSVG(g, 0, 0, 5, 5, 0, 10, 0.5, 40000); err == nil {
		t.Fatal("zero interval accepted")
	}
}
