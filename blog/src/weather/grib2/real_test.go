package grib2

import (
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var (
	prodTMP  = Product{0, 0, 0}
	prodRH   = Product{0, 1, 1}
	prodUGRD = Product{0, 2, 2}
	prodVGRD = Product{0, 2, 3}
	prodHGT  = Product{0, 3, 5}
	prodVars = map[string]Product{"TMP": prodTMP, "RH": prodRH, "UGRD": prodUGRD, "VGRD": prodVGRD, "HGT": prodHGT}
)

// gribDir holds real messages (hrrr_TMP_850.grib2 ...) next to the full fields
// that ecCodes decoded from them (hrrr_TMP_850.f64, little endian float64) and
// the HRRR grid's own places (hrrr.lat, hrrr.lon).
func gribDir(t testing.TB) string {
	d := os.Getenv("GRIB_SAMPLE_DIR")
	if d == "" {
		t.Skip("GRIB_SAMPLE_DIR not set")
	}
	return d
}

func readF64(t testing.TB, path string) []float64 {
	b := readFile(t, path)
	out := make([]float64, len(b)/8)
	for i := range out {
		out[i] = math.Float64frombits(binary.LittleEndian.Uint64(b[8*i:]))
	}
	return out
}

func readFile(t testing.TB, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func same(a, b float64) bool {
	return a == b || math.IsNaN(a) && math.IsNaN(b) || math.Abs(a-b) <= 1e-12*max(1, math.Abs(a), math.Abs(b))
}

// TestAgainstEccodes compares whole fields and interpolated points.
func TestAgainstEccodes(t *testing.T) {
	dir := gribDir(t)
	files, _ := filepath.Glob(filepath.Join(dir, "*.grib2"))
	lat, lon := readF64(t, filepath.Join(dir, "hrrr.lat")), readF64(t, filepath.Join(dir, "hrrr.lon"))
	for _, path := range files {
		name := strings.TrimSuffix(filepath.Base(path), ".grib2")
		want := readF64(t, filepath.Join(dir, name+".f64"))
		msg := readFile(t, path)
		prod := prodVars[strings.Split(name, "_")[1]]
		f, _, err := findField(msg, prod)
		if err != nil {
			t.Fatal(name, err)
		}
		// Every value, then sparse sets that leave long runs to the hot loops.
		nan := 0
		for _, step := range []int{1, 97, 4999} {
			var need []int
			for i := step / 2; i < len(want); i += step {
				need = append(need, i)
			}
			got, err := f.valuesAt(len(want), need)
			if err != nil {
				t.Fatal(name, err)
			}
			for k, i := range need {
				if !same(got[k], want[i]) {
					t.Fatalf("%s step %d value %d: got %v want %v", name, step, i, got[k], want[i])
				}
				if step == 1 && math.IsNaN(got[k]) {
					nan++
				}
			}
		}

		// Points between grid points, against a bilinear sum of the oracle's values.
		g, err := parseGrid(f.grid)
		if err != nil {
			t.Fatal(name, err)
		}
		var pts []Point
		var exp []float64
		for j := 3; j < g.nj-1; j += 41 {
			for i := 2; i < g.ni-1; i += 67 {
				k := j*g.ni + i
				var p Point
				if g.lambert {
					p = Point{lat[k], lon[k]}
				} else {
					p = Point{90 - float64(j), float64(i)}
				}
				x, y := g.locate(p)
				if math.Abs(x-float64(i)) > 1e-3 || math.Abs(y-float64(j)) > 1e-3 {
					t.Fatalf("%s: grid point %d,%d found at %g,%g", name, i, j, x, y)
				}
				// an interior place, by moving 0.3 and 0.4 of the way to the neighbours
				q := Point{p.Lat + 0.011, p.Lon + 0.009}
				x, y = g.locate(q)
				i0, j0 := int(x), int(y)
				fx, fy := x-float64(i0), y-float64(j0)
				if i0 >= g.ni-1 || j0 >= g.nj-1 || i0 < 0 || j0 < 0 {
					continue
				}
				at := func(i, j int) float64 { return want[j*g.ni+i] }
				pts = append(pts, q)
				exp = append(exp, at(i0, j0)*(1-fx)*(1-fy)+at(i0+1, j0)*fx*(1-fy)+at(i0, j0+1)*(1-fx)*fy+at(i0+1, j0+1)*fx*fy)
			}
		}
		pv, err := DecodePoints(msg, prod, pts)
		if err != nil {
			t.Fatal(name, err)
		}
		for i := range pts {
			if !same(pv.Values[i], exp[i]) && math.Abs(pv.Values[i]-exp[i]) > 1e-9 {
				t.Fatalf("%s at %v: got %v want %v", name, pts[i], pv.Values[i], exp[i])
			}
		}
		if valid := pv.RefTime.Add(pv.Forecast); !valid.Equal(time.Date(2026, 12, 28, 21, 0, 0, 0, time.UTC)) {
			t.Errorf("%s valid %v", name, valid)
		}
		t.Logf("%s: %d values (%d missing) and %d points equal, surface %v", name, len(want), nan, len(pts), pv.Surface)
	}
}

// TestLambertAgainstEccodes checks every HRRR grid point's place, and the wind
// angle against the bearing from each point to the next one up its column.
func TestLambertAgainstEccodes(t *testing.T) {
	dir := gribDir(t)
	lat, lon := readF64(t, filepath.Join(dir, "hrrr.lat")), readF64(t, filepath.Join(dir, "hrrr.lon"))
	f, _, err := findField(readFile(t, filepath.Join(dir, "hrrr_UGRD_500.grib2")), prodUGRD)
	if err != nil {
		t.Fatal(err)
	}
	g, err := parseGrid(f.grid)
	if err != nil {
		t.Fatal(err)
	}
	var off, turn float64
	for k := range lat {
		x, y := g.locate(Point{lat[k], lon[k]})
		off = max(off, math.Hypot(x-float64(k%g.ni), y-float64(k/g.ni)))
		if k+g.ni >= len(lat) {
			continue
		}
		// A wind along the grid's column, blowing at 1 m/s.
		mid := Point{(lat[k] + lat[k+g.ni]) / 2, (lon[k] + lon[k+g.ni]) / 2}
		e, n := RotateWind(0, 1, g.windAngle(mid))
		we := (lon[k+g.ni] - lon[k]) * math.Cos(mid.Lat*math.Pi/180)
		wn := lat[k+g.ni] - lat[k]
		turn = max(turn, math.Abs(math.Remainder(math.Atan2(e, n)-math.Atan2(we, wn), 2*math.Pi)))
	}
	t.Logf("worst place error %.2g grid cells, worst angle error %.2g degrees", off, turn*180/math.Pi)
	if off > 1e-3 || turn > 1e-3 {
		t.Error("the grid does not match ecCodes")
	}
}

func BenchmarkHRRR(b *testing.B) {
	dir := gribDir(b)
	for _, n := range []string{"TMP_850", "RH_850", "UGRD_500", "HGT_cloud_base", "HGT_cloud_top"} {
		msg := readFile(b, filepath.Join(dir, "hrrr_"+n+".grib2"))
		pts := []Point{{44.05, -121.32}, {44.05, -122.3}}
		b.Run(n, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				if _, err := DecodePoints(msg, prodVars[strings.Split(n, "_")[0]], pts); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
