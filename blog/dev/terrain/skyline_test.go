package terrain

import (
	"math"
	"math/rand"
	"strings"
	"testing"
)

// ridgeWorld is flat at 1000 m with a plateau of 1500 m starting distM west of the observer.
func ridgeWorld(distM float64) (*Mosaic, float64, float64) {
	lat, lon := 44.0, -121.5
	wallLon := lon - distM/(metresPerDeg*math.Cos(lat*math.Pi/180))
	r := makeRaster(500, 500, lon-0.15, lat+0.1, 0.0004, func(la, lo float64) float64 {
		if lo < wallLon {
			return 1500
		}
		return 1000
	})
	return &Mosaic{Tiles: []*Raster{r}}, lat, lon
}

func TestSkylineRidge(t *testing.T) {
	const dist = 5000.0
	m, lat, lon := ridgeWorld(dist)
	sp := SkylineParams{AzFrom: 250, AzTo: 290, AzStep: 20, EyeM: 1.7, MaxDistM: 12000, StepM: 30, Refraction: 0.13}
	got, err := Skyline(m, lat, lon, sp)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 {
		t.Fatalf("got %d angles", len(got))
	}
	for i, az := range []float64{250, 270, 290} {
		d := dist / math.Abs(math.Sin(az*math.Pi/180)) // ground distance along the ray to the wall
		want := math.Atan((500-1.7-d*d*0.87/(2*EarthRadiusM))/d) * 180 / math.Pi
		if math.Abs(got[i]-want) > 0.12 {
			t.Errorf("az %v: got %.3f want %.3f", az, got[i], want)
		}
	}
	// Facing east the terrain is flat: only the curvature drop pulls the angle below the eye level.
	east, err := Skyline(m, lat, lon, SkylineParams{AzFrom: 90, AzTo: 90, AzStep: 1, EyeM: 1.7, MaxDistM: 3000, StepM: 30, Refraction: 0.13})
	if err != nil || east[0] > 0 || east[0] < -2 {
		t.Fatalf("east %v %v", east, err)
	}
}

func TestSkylineEdges(t *testing.T) {
	m, lat, lon := ridgeWorld(5000)
	good := SkylineParams{AzFrom: 270, AzTo: 270, AzStep: 1, EyeM: 1.7, MaxDistM: 1000, StepM: 30}
	if _, err := Skyline(m, 10, 10, good); err == nil || !strings.Contains(err.Error(), "outside") {
		t.Fatalf("observer outside: %v", err)
	}
	for _, bad := range []SkylineParams{
		{AzFrom: 0, AzTo: 10, AzStep: 0, MaxDistM: 100, StepM: 10},
		{AzFrom: 10, AzTo: 0, AzStep: 1, MaxDistM: 100, StepM: 10},
		{AzFrom: 0, AzTo: 10, AzStep: 1, MaxDistM: 100, StepM: 0},
		{AzFrom: 0, AzTo: 10, AzStep: 1, MaxDistM: 5, StepM: 10},
	} {
		if _, err := Skyline(m, lat, lon, bad); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	// Every sample lies beyond the DEM edge: the result falls back to 0.
	far := SkylineParams{AzFrom: 90, AzTo: 90, AzStep: 1, MaxDistM: 100000, StepM: 100000}
	if got, err := Skyline(m, lat, lon, far); err != nil || got[0] != 0 {
		t.Fatalf("%v %v", got, err)
	}
}

func TestSimplify(t *testing.T) {
	line := []pt{{0, 0}, {1, 0.001}, {2, 0}, {3, -0.001}, {4, 0}}
	if got := simplify(line, 0.01); len(got) != 2 {
		t.Fatalf("collinear points kept: %v", got)
	}
	if got := simplify(line[:2], 0.01); len(got) != 2 {
		t.Fatalf("short input changed: %v", got)
	}
	peak := []pt{{0, 0}, {1, 5}, {2, 0}}
	if got := simplify(peak, 1); len(got) != 3 {
		t.Fatalf("peak lost: %v", got)
	}
	ring := []pt{{0, 0}, {5, 5}, {10, 0}, {5, -5}, {0, 0}} // zero length chord
	if got := simplify(ring, 1); len(got) < 4 {
		t.Fatalf("ring collapsed: %v", got)
	}
	rng := rand.New(rand.NewSource(1))
	walk := make([]pt, 900)
	for i := range walk {
		walk[i] = pt{float64(i), rng.Float64() * 20}
	}
	if got := simplifyMax(walk, 0.1, 100); len(got) > 100 || len(got) < 2 {
		t.Fatalf("simplifyMax gave %d points", len(got))
	}
	if d := segDist(pt{0, 1}, pt{-5, 0}, pt{-1, 0}); math.Abs(d-math.Hypot(1, 1)) > 1e-12 {
		t.Fatalf("segDist clamp: %v", d)
	}
	if num(-0.04) != "0" || num(12.0) != "12" || num(12.34) != "12.3" {
		t.Fatalf("num: %q %q %q", num(-0.04), num(12.0), num(12.34))
	}
}

func TestSkylineSVG(t *testing.T) {
	rng := rand.New(rand.NewSource(2))
	angles := make([]float64, 901)
	v := 2.0
	for i := range angles {
		v += rng.Float64() - 0.5
		angles[i] = round(v, 2)
	}
	b, err := SkylineSVG(angles, 225, 0.1, 4, 0.2, 600, 12*1024)
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	for _, want := range []string{`viewBox="0 0 1000 `, `vector-effect="non-scaling-stroke"`, `stroke="currentColor"`, `fill="none"`, `data-az-from="225"`, `data-az-to="315"`} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %s", want)
		}
	}
	if strings.Count(s, "<path") != 1 {
		t.Fatal("want a single path")
	}
	if n := strings.Count(s, "L") + 1; n > 600 {
		t.Fatalf("%d points", n)
	}
	if len(b) > 12*1024 {
		t.Fatalf("%d bytes", len(b))
	}
	if _, err := SkylineSVG(angles, 225, 0.1, 4, 0.2, 600, 100); err == nil {
		t.Fatal("size limit ignored")
	}
	if _, err := SkylineSVG(angles[:1], 225, 0.1, 4, 0.2, 600, 1000); err == nil {
		t.Fatal("one angle accepted")
	}
}
