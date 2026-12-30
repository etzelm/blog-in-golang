package smoke

import (
	"os"
	"testing"
)

// FuzzParseHMS: Parse never panics, and what it accepts is well formed.
func FuzzParseHMS(f *testing.F) {
	if b, err := os.ReadFile("testdata/hms_smoke20261227.kml"); err == nil {
		f.Add(b)
	}
	f.Add(doc(placemark(okDesc(), "", poly(sqCoords))))
	f.Add(doc(placemark(okDesc(), "", "<MultiGeometry>"+poly(sqCoords, "-121.8,44.2 -121.6,44.2 -121.6,44.4")+poly("1,1 2,2 3,3")+"</MultiGeometry>")))
	f.Add(doc(placemark(desc("", "2026361 1300UTC", "2026361 2400UTC"), "#Smoke_Heavy", poly(sqCoords))))
	f.Add(doc(""))
	f.Add([]byte(`<kml/>`))
	f.Add([]byte(`<html/>`))
	f.Add(doc(placemark(desc("Light", "2026366 1300UTC", "2026361 1900UTC"), "", poly("181,91 NaN,0 1,1"))))
	f.Fuzz(func(t *testing.T, b []byte) {
		ps, err := Parse(b)
		if err != nil {
			if ps != nil {
				t.Fatalf("polygons with an error: %d", len(ps))
			}
			return
		}
		okRing := func(r [][2]float64) {
			if len(r) < 3 {
				t.Fatalf("ring of %d points", len(r))
			}
			for _, c := range r {
				if !(c[0] >= -180 && c[0] <= 180 && c[1] >= -90 && c[1] <= 90) {
					t.Fatalf("coordinate %v", c)
				}
			}
		}
		for _, p := range ps {
			okRing(p.Outer)
			for _, h := range p.Inner {
				okRing(h)
			}
			if p.Density < Light || p.Density > Heavy {
				t.Fatalf("density %d", p.Density)
			}
			if p.End.Before(p.Start) {
				t.Fatalf("end %v before start %v", p.End, p.Start)
			}
			p.Contains(44, -121) // must not panic either
		}
	})
}
