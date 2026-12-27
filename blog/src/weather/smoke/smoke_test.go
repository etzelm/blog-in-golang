package smoke

import (
	"fmt"
	"math"
	"strings"
	"testing"
	"time"
)

// Test files are built in code: small KML documents with the same shape as
// the HMS files.

const sqCoords = "-122,44,0 -121,44,0 -121,45,0 -122,45,0 -122,44,0"

func desc(dens, start, end string) string {
	s := ""
	if start != "" {
		s += "Start Time: " + start + "<br>"
	}
	if end != "" {
		s += "End Time: " + end + "<br>"
	}
	if dens != "" {
		s += "Density: " + dens
	}
	return s
}

func poly(outer string, holes ...string) string {
	s := "<Polygon><outerBoundaryIs><LinearRing><coordinates>" + outer + "</coordinates></LinearRing></outerBoundaryIs>"
	for _, h := range holes {
		s += "<innerBoundaryIs><LinearRing><coordinates>" + h + "</coordinates></LinearRing></innerBoundaryIs>"
	}
	return s + "</Polygon>"
}

func placemark(description, style, geom string) string {
	s := "<Placemark><description><![CDATA[" + description + "]]></description>"
	if style != "" {
		s += "<styleUrl>" + style + "</styleUrl>"
	}
	return s + geom + "</Placemark>"
}

func doc(body string) []byte {
	return []byte(`<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>` + body + `</Document></kml>`)
}

func okDesc() string { return desc("Light", "2026361 1300UTC", "2026361 1900UTC") }

func TestParseMinimal(t *testing.T) {
	ps, err := Parse(doc(placemark(desc("Heavy", "2026361 1300UTC", "2026361 1930UTC"), "", poly(sqCoords))))
	if err != nil {
		t.Fatal(err)
	}
	if len(ps) != 1 {
		t.Fatalf("%d polygons", len(ps))
	}
	p := ps[0]
	if p.Density != Heavy {
		t.Fatalf("density %d", p.Density)
	}
	if want := time.Date(2026, 12, 27, 13, 0, 0, 0, time.UTC); !p.Start.Equal(want) {
		t.Fatalf("start %v", p.Start)
	}
	if want := time.Date(2026, 12, 27, 19, 30, 0, 0, time.UTC); !p.End.Equal(want) {
		t.Fatalf("end %v", p.End)
	}
	// the closing point is dropped, the altitude is ignored
	if len(p.Outer) != 4 || p.Outer[0] != [2]float64{-122, 44} || p.Outer[2] != [2]float64{-121, 45} {
		t.Fatalf("outer %v", p.Outer)
	}
	if len(p.Inner) != 0 {
		t.Fatalf("inner %v", p.Inner)
	}
}

func TestParseOpenRingAndNoAltitude(t *testing.T) {
	ps, err := Parse(doc(placemark(okDesc(), "", poly("-122,44 -121,44 -121,45"))))
	if err != nil {
		t.Fatal(err)
	}
	if len(ps[0].Outer) != 3 {
		t.Fatalf("outer %v", ps[0].Outer)
	}
}

func TestParseDensityNames(t *testing.T) {
	for name, want := range map[string]int{"Light": Light, "Medium": Medium, "Heavy": Heavy, "heavy": Heavy} {
		ps, err := Parse(doc(placemark(desc(name, "2026361 1300UTC", "2026361 1900UTC"), "", poly(sqCoords))))
		if err != nil || ps[0].Density != want {
			t.Fatalf("%s: %v %v", name, ps, err)
		}
	}
}

func TestParseMultiGeometryAndSeveralPolygons(t *testing.T) {
	geom := "<MultiGeometry>" + poly(sqCoords) + poly("-110,40 -109,40 -109,41") + "</MultiGeometry>"
	ps, err := Parse(doc(placemark(okDesc(), "", geom) + placemark(desc("Medium", "2026361 1300UTC", "2026361 1900UTC"), "", poly(sqCoords))))
	if err != nil {
		t.Fatal(err)
	}
	if len(ps) != 3 {
		t.Fatalf("%d polygons, want 3", len(ps))
	}
	if ps[0].Density != Light || ps[1].Density != Light || ps[2].Density != Medium {
		t.Fatalf("densities %d %d %d", ps[0].Density, ps[1].Density, ps[2].Density)
	}
	if ps[1].Outer[0] != [2]float64{-110, 40} {
		t.Fatalf("second polygon %v", ps[1].Outer)
	}
}

func TestParseHoles(t *testing.T) {
	hole1 := "-121.8,44.2 -121.6,44.2 -121.6,44.4 -121.8,44.4 -121.8,44.2"
	hole2 := "-121.4,44.6 -121.2,44.6 -121.2,44.8"
	ps, err := Parse(doc(placemark(okDesc(), "", poly(sqCoords, hole1, hole2))))
	if err != nil {
		t.Fatal(err)
	}
	if len(ps[0].Inner) != 2 || len(ps[0].Inner[0]) != 4 || len(ps[0].Inner[1]) != 3 {
		t.Fatalf("inner %v", ps[0].Inner)
	}
	if ps[0].Contains(44.3, -121.7) {
		t.Fatal("point in hole is inside")
	}
	if !ps[0].Contains(44.5, -121.5) {
		t.Fatal("point outside the holes is not inside")
	}
}

func TestParseDensityFromStyle(t *testing.T) {
	for style, want := range map[string]int{"#Smoke_Light": Light, "#Smoke_Medium_hl": Medium, " #Smoke_Heavy ": Heavy} {
		d := desc("", "2026361 1300UTC", "2026361 1900UTC")
		ps, err := Parse(doc(placemark(d, style, poly(sqCoords))))
		if err != nil || ps[0].Density != want {
			t.Fatalf("%q: %v %v", style, ps, err)
		}
	}
	// the description wins over the style
	ps, err := Parse(doc(placemark(okDesc(), "#Smoke_Heavy", poly(sqCoords))))
	if err != nil || ps[0].Density != Light {
		t.Fatalf("description should win: %v %v", ps, err)
	}
}

func TestParseEmptyDocument(t *testing.T) {
	for _, b := range []string{
		`<kml xmlns="http://www.opengis.net/kml/2.2"/>`,
		`<kml></kml>`,
		string(doc("")),
		string(doc("<name>HMS Smoke Mapping</name>")),
	} {
		ps, err := Parse([]byte(b))
		if err != nil {
			t.Fatalf("%q: %v", b, err)
		}
		if len(ps) != 0 {
			t.Fatalf("%q: %d polygons", b, len(ps))
		}
	}
}

func TestParseRejects(t *testing.T) {
	good := poly(sqCoords)
	long := func(n int) string { return strings.Repeat("1,1 2,2 3,3 ", n/3) }
	rows := []struct{ name, body string }{
		{"not kml root", `<html><body/></html>`},
		{"geojson", `{"type":"FeatureCollection"}`},
		{"empty body", ``},
		{"whitespace only", " \n "},
		{"malformed xml", `<kml><Document><Placemark></kml>`},
		{"unclosed", string(doc(placemark(okDesc(), "", good)))[:100]},
		{"bad entity", `<kml><name>&bogus;</name></kml>`},
		{"missing density", string(doc(placemark(desc("", "2026361 1300UTC", "2026361 1900UTC"), "", good)))},
		{"unknown density", string(doc(placemark(desc("Extreme", "2026361 1300UTC", "2026361 1900UTC"), "", good)))},
		{"style without density", string(doc(placemark(desc("", "2026361 1300UTC", "2026361 1900UTC"), "#Other_Light", good)))},
		{"missing start", string(doc(placemark(desc("Light", "", "2026361 1900UTC"), "", good)))},
		{"missing end", string(doc(placemark(desc("Light", "2026361 1300UTC", ""), "", good)))},
		{"day 366 in a non-leap year", string(doc(placemark(desc("Light", "2026366 1300UTC", "2026366 1900UTC"), "", good)))},
		{"day 0", string(doc(placemark(desc("Light", "2026000 1300UTC", "2026001 1900UTC"), "", good)))},
		{"day 367", string(doc(placemark(desc("Light", "2026367 1300UTC", "2026367 1900UTC"), "", good)))},
		{"hour 25", string(doc(placemark(desc("Light", "2026361 2500UTC", "2026362 1900UTC"), "", good)))},
		{"minute 60", string(doc(placemark(desc("Light", "2026361 1360UTC", "2026361 1900UTC"), "", good)))},
		{"year 1999", string(doc(placemark(desc("Light", "1999361 1300UTC", "1999361 1900UTC"), "", good)))},
		{"year 2100", string(doc(placemark(desc("Light", "2100100 1300UTC", "2100100 1900UTC"), "", good)))},
		{"end before start", string(doc(placemark(desc("Light", "2026361 1900UTC", "2026361 1300UTC"), "", good)))},
		{"end day before start", string(doc(placemark(desc("Light", "2026361 1300UTC", "2026360 1900UTC"), "", good)))},
		{"no polygon", string(doc(placemark(okDesc(), "", "")))},
		{"ring of 2 points", string(doc(placemark(okDesc(), "", poly("-122,44 -121,44"))))},
		{"ring of 3 points closed", string(doc(placemark(okDesc(), "", poly("-122,44 -121,44 -122,44"))))},
		{"empty ring", string(doc(placemark(okDesc(), "", poly(""))))},
		{"hole too small", string(doc(placemark(okDesc(), "", poly(sqCoords, "-121.5,44.5 -121.4,44.5"))))},
		{"missing latitude", string(doc(placemark(okDesc(), "", poly("-122 -121,44 -121,45"))))},
		{"too many parts", string(doc(placemark(okDesc(), "", poly("-122,44,0,9 -121,44 -121,45"))))},
		{"text coordinate", string(doc(placemark(okDesc(), "", poly("a,b -121,44 -121,45"))))},
		{"nan coordinate", string(doc(placemark(okDesc(), "", poly("NaN,44 -121,44 -121,45"))))},
		{"inf coordinate", string(doc(placemark(okDesc(), "", poly("-122,Inf -121,44 -121,45"))))},
		{"latitude 91", string(doc(placemark(okDesc(), "", poly("-122,91 -121,44 -121,45"))))},
		{"latitude -91", string(doc(placemark(okDesc(), "", poly("-122,-91 -121,44 -121,45"))))},
		{"longitude 181", string(doc(placemark(okDesc(), "", poly("181,44 -121,44 -121,45"))))},
		{"longitude -181", string(doc(placemark(okDesc(), "", poly("-181,44 -121,44 -121,45"))))},
		{"bad coordinate in hole", string(doc(placemark(okDesc(), "", poly(sqCoords, "-121.5,44.5 -121.4,44.5 -121.4,95"))))},
		{"ring longer than maxRing", string(doc(placemark(okDesc(), "", poly(long(maxRing+3)))))},
		{"good then bad placemark", string(doc(placemark(okDesc(), "", good) + placemark(desc("", "2026361 1300UTC", "2026361 1900UTC"), "", good)))},
	}
	for _, r := range rows {
		t.Run(r.name, func(t *testing.T) {
			ps, err := Parse([]byte(r.body))
			if err == nil {
				t.Fatalf("accepted: %d polygons", len(ps))
			}
			if ps != nil {
				t.Fatalf("polygons returned with an error: %v", ps)
			}
		})
	}
}

func TestParseRingAtMaxRingIsAccepted(t *testing.T) {
	ps, err := Parse(doc(placemark(okDesc(), "", poly(strings.Repeat("1,1 2,2 3,3 ", maxRing/3)))))
	if err != nil {
		t.Fatal(err)
	}
	if len(ps[0].Outer) != maxRing/3*3 {
		t.Fatalf("%d points", len(ps[0].Outer))
	}
}

func TestParseTooManyPlacemarks(t *testing.T) {
	one := placemark(okDesc(), "", poly("1,1 2,2 3,3"))
	if _, err := Parse(doc(strings.Repeat(one, maxPlacemarks))); err != nil {
		t.Fatalf("exactly the limit: %v", err)
	}
	_, err := Parse(doc(strings.Repeat(one, maxPlacemarks+1)))
	if err == nil || !strings.Contains(err.Error(), "too many placemarks") {
		t.Fatalf("err %v", err)
	}
}

func TestParseTooManyPoints(t *testing.T) {
	ringText := strings.Repeat("1,1 2,2 3,3 ", maxRing/3)
	per := maxRing / 3 * 3
	n := maxPoints/per + 1
	var g strings.Builder
	g.WriteString("<MultiGeometry>")
	for i := 0; i < n; i++ {
		g.WriteString(poly(ringText))
	}
	g.WriteString("</MultiGeometry>")
	_, err := Parse(doc(placemark(okDesc(), "", g.String())))
	if err == nil || !strings.Contains(err.Error(), "too many points") {
		t.Fatalf("err %v", err)
	}
	// one polygon fewer is within the limit
	g.Reset()
	g.WriteString("<MultiGeometry>")
	for i := 0; i < n-1; i++ {
		g.WriteString(poly(ringText))
	}
	g.WriteString("</MultiGeometry>")
	ps, err := Parse(doc(placemark(okDesc(), "", g.String())))
	if err != nil || len(ps) != n-1 {
		t.Fatalf("below the limit: %d %v", len(ps), err)
	}
}

func TestHmsTimeEdges(t *testing.T) {
	cases := []struct {
		in   string
		want time.Time
		ok   bool
	}{
		{"2026361 1300UTC", time.Date(2026, 12, 27, 13, 0, 0, 0, time.UTC), true},
		{"2026361 0000UTC", time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC), true},
		{"2026361 2359UTC", time.Date(2026, 12, 27, 23, 59, 0, 0, time.UTC), true},
		{"2026361 2400UTC", time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC), true},
		{"2026365 2400UTC", time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC), true},
		{"2026001 0000UTC", time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), true},
		{"2026365 2359UTC", time.Date(2026, 12, 31, 23, 59, 0, 0, time.UTC), true},
		{"2028366 1200UTC", time.Date(2028, 12, 31, 12, 0, 0, 0, time.UTC), true},
		{"2026366 1200UTC", time.Time{}, false},
		{"2026361 2500UTC", time.Time{}, false},
		{"2026361 1260UTC", time.Time{}, false},
	}
	for _, c := range cases {
		got, err := hmsTime(reStart, "Start Time: "+c.in)
		if (err == nil) != c.ok || (c.ok && !got.Equal(c.want)) {
			t.Errorf("%s: got %v err %v, want %v ok=%v", c.in, got, err, c.want, c.ok)
		}
	}
	// the end 2400UTC of a day is the start of the next one
	ps, err := Parse(doc(placemark(desc("Light", "2026361 2300UTC", "2026361 2400UTC"), "", poly(sqCoords))))
	if err != nil || !ps[0].End.Equal(time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("%v %v", ps, err)
	}
	// start equal to end is fine
	if _, err := Parse(doc(placemark(desc("Light", "2026361 1300UTC", "2026361 1300UTC"), "", poly(sqCoords)))); err != nil {
		t.Fatal(err)
	}
}

func sq(w, s, e, n float64) [][2]float64 { return [][2]float64{{w, s}, {e, s}, {e, n}, {w, n}} }

func TestContainsHoles(t *testing.T) {
	p := Polygon{Outer: sq(0, 0, 10, 10), Inner: [][][2]float64{sq(2, 2, 4, 4), sq(6, 6, 8, 8)}}
	for _, c := range []struct {
		lat, lon float64
		want     bool
	}{
		{1, 1, true}, {5, 5, true}, {3, 3, false}, {7, 7, false}, {3, 7, true},
		{11, 5, false}, {5, 11, false}, {-1, -1, false},
	} {
		if got := p.Contains(c.lat, c.lon); got != c.want {
			t.Errorf("(%v,%v) = %v, want %v", c.lat, c.lon, got, c.want)
		}
	}
}

func TestContainsConcave(t *testing.T) {
	// a U with the notch open at the top (x = lon, y = lat)
	u := Polygon{Outer: [][2]float64{{0, 0}, {10, 0}, {10, 10}, {7, 10}, {7, 3}, {3, 3}, {3, 10}, {0, 10}}}
	for _, c := range []struct {
		lat, lon float64
		want     bool
	}{
		{1, 5, true}, {8, 1, true}, {8, 9, true}, {8, 5, false}, {5, 5, false}, {2, 5, true}, {11, 1, false},
	} {
		if got := u.Contains(c.lat, c.lon); got != c.want {
			t.Errorf("(%v,%v) = %v, want %v", c.lat, c.lon, got, c.want)
		}
	}
	// a triangle, both winding directions
	tri := Polygon{Outer: [][2]float64{{0, 0}, {10, 0}, {5, 10}}}
	rev := Polygon{Outer: [][2]float64{{5, 10}, {10, 0}, {0, 0}}}
	for _, p := range []Polygon{tri, rev} {
		if !p.Contains(2, 5) || p.Contains(9, 1) || p.Contains(5, 11) {
			t.Fatalf("triangle %v", p.Outer)
		}
	}
}

func TestContainsDegenerate(t *testing.T) {
	var p Polygon
	if p.Contains(0, 0) {
		t.Fatal("empty polygon contains a point")
	}
	if (&Polygon{Outer: [][2]float64{{0, 0}, {1, 1}}}).Contains(0.5, 0.5) {
		t.Fatal("two-point polygon contains a point")
	}
}

func TestTouches(t *testing.T) {
	b := Box{North: 45, South: 44, West: -122, East: -121}
	p := func(w, s, e, n float64) *Polygon { return &Polygon{Outer: sq(w, s, e, n)} }
	for _, c := range []struct {
		name string
		p    *Polygon
		want bool
	}{
		{"inside", p(-121.8, 44.2, -121.2, 44.8), true},
		{"covering", p(-130, 30, -100, 60), true},
		{"overlap corner", p(-121.5, 44.5, -120, 46), true},
		{"touching edge", p(-121, 44, -120, 45), true},
		{"north of it", p(-122, 45.1, -121, 46), false},
		{"south of it", p(-122, 42, -121, 43.9), false},
		{"west of it", p(-124, 44, -122.1, 45), false},
		{"east of it", p(-120.9, 44, -119, 45), false},
	} {
		if got := c.p.Touches(b); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

var (
	abox = Box{North: 45, South: 44, West: -122, East: -121}
	now  = time.Date(2026, 12, 27, 20, 0, 0, 0, time.UTC)
)

func rect(d int, w, s, e, n float64, ago time.Duration) Polygon {
	end := now.Add(-ago)
	return Polygon{Density: d, Start: end.Add(-3 * time.Hour), End: end, Outer: sq(w, s, e, n)}
}

func assess(ps ...Polygon) Assessment {
	return Assess(ps, abox, 44.5, -121.5, now, 12*time.Hour)
}

func TestAssessNothing(t *testing.T) {
	a := assess()
	if a != (Assessment{}) {
		t.Fatalf("%+v", a)
	}
	a = assess(rect(Heavy, -110, 40, -109, 41, time.Hour))
	if a != (Assessment{}) {
		t.Fatalf("far polygon: %+v", a)
	}
}

func TestAssessHighestDensityWins(t *testing.T) {
	a := assess(
		rect(Light, -123, 43, -120, 46, time.Hour),
		rect(Heavy, -121.9, 44.1, -121.7, 44.3, time.Hour),
		rect(Medium, -123, 43, -120, 46, time.Hour),
	)
	if a.Box != Heavy {
		t.Fatalf("box %d", a.Box)
	}
	if a.Bend != Medium {
		t.Fatalf("bend %d, want medium (heavy is elsewhere)", a.Bend)
	}
	if a.Coverage != 1 {
		t.Fatalf("coverage %v", a.Coverage)
	}
}

func TestAssessBendInsideHeavy(t *testing.T) {
	a := assess(
		rect(Light, -123, 43, -120, 46, time.Hour),
		rect(Heavy, -121.6, 44.4, -121.4, 44.6, time.Hour),
	)
	if a.Bend != Heavy || a.Box != Heavy {
		t.Fatalf("%+v", a)
	}
}

func TestAssessBendOnlyRaisesBox(t *testing.T) {
	// a tiny heavy polygon around Bend that no sample point falls in
	a := assess(rect(Heavy, -121.501, 44.499, -121.499, 44.501, time.Hour))
	if a.Bend != Heavy {
		t.Fatalf("bend %d", a.Bend)
	}
	if a.Box != Heavy {
		t.Fatalf("box %d, want it raised to the Bend density", a.Box)
	}
	if a.Coverage != 0 {
		t.Fatalf("coverage %v", a.Coverage)
	}
}

func TestAssessCoverage(t *testing.T) {
	total := float64(SampleCols * SampleRows)
	if total != 120 {
		t.Fatalf("grid %v", total)
	}
	// the western 7 of 15 columns, every row
	a := assess(rect(Light, -123, 43, -121.52, 46, time.Hour))
	if want := 7.0 / 15; math.Abs(a.Coverage-want) > 1e-9 {
		t.Fatalf("coverage %v, want %v", a.Coverage, want)
	}
	if a.Box != Light {
		t.Fatalf("box %d", a.Box)
	}
	// the northern 3 of 8 rows
	a = assess(rect(Medium, -123, 44.62, -120, 46, time.Hour))
	if want := 3.0 / 8; math.Abs(a.Coverage-want) > 1e-9 {
		t.Fatalf("coverage %v, want %v", a.Coverage, want)
	}
	// overlapping polygons count each sample point once
	a = assess(rect(Light, -123, 44.62, -120, 46, time.Hour), rect(Heavy, -123, 44.62, -120, 46, time.Hour))
	if want := 3.0 / 8; math.Abs(a.Coverage-want) > 1e-9 {
		t.Fatalf("overlap coverage %v, want %v", a.Coverage, want)
	}
	// the whole box
	if a = assess(rect(Light, -123, 43, -120, 46, time.Hour)); a.Coverage != 1 {
		t.Fatalf("coverage %v", a.Coverage)
	}
	// a hole takes samples out
	p := rect(Light, -123, 43, -120, 46, time.Hour)
	p.Inner = [][][2]float64{sq(-121.52, 43.5, -120.5, 45.5)} // the eastern 8 columns
	a = assess(p)
	if want := 7.0 / 15; math.Abs(a.Coverage-want) > 1e-9 {
		t.Fatalf("hole coverage %v, want %v", a.Coverage, want)
	}
}

func TestAssessAgeAndFutureFilters(t *testing.T) {
	big := func(ago time.Duration) Polygon { return rect(Heavy, -123, 43, -120, 46, ago) }
	for _, c := range []struct {
		name string
		ago  time.Duration
		want int
	}{
		{"just ended", 0, Heavy},
		{"ended an hour ago", time.Hour, Heavy},
		{"exactly maxAge", 12 * time.Hour, Heavy},
		{"older than maxAge", 12*time.Hour + time.Minute, None},
		{"two days old", 48 * time.Hour, None},
		{"ends in 5 minutes", -5 * time.Minute, Heavy},
		{"ends in exactly 10 minutes", -10 * time.Minute, Heavy},
		{"ends in 11 minutes", -11 * time.Minute, None},
		{"ends tomorrow", -24 * time.Hour, None},
	} {
		a := assess(big(c.ago))
		if a.Box != c.want || a.Bend != c.want {
			t.Errorf("%s: %+v, want density %d", c.name, a, c.want)
		}
		if c.want == None && (a.Coverage != 0 || !a.Time.IsZero()) {
			t.Errorf("%s: ignored polygon left a trace: %+v", c.name, a)
		}
	}
	// an ignored heavy polygon does not hide a live light one
	a := assess(big(48*time.Hour), rect(Light, -123, 43, -120, 46, time.Hour))
	if a.Box != Light {
		t.Fatalf("%+v", a)
	}
}

func TestAssessTimeIsNewestEnd(t *testing.T) {
	old := rect(Light, -123, 43, -120, 46, 5*time.Hour)
	mid := rect(Medium, -123, 43, -120, 46, 3*time.Hour)
	// the newest polygon is not over any sample point or Bend: it does not count
	away := rect(Heavy, -121.99, 44.99, -121.98, 44.995, time.Minute)
	a := assess(old, mid, away)
	if !a.Time.Equal(now.Add(-3 * time.Hour)) {
		t.Fatalf("time %v", a.Time)
	}
	// a covering newer one moves it
	newest := rect(Light, -123, 43, -120, 46, 30*time.Minute)
	a = assess(old, mid, newest, away)
	if !a.Time.Equal(now.Add(-30 * time.Minute)) {
		t.Fatalf("time %v", a.Time)
	}
	if a = assess(); !a.Time.IsZero() {
		t.Fatalf("time %v", a.Time)
	}
}

func TestNames(t *testing.T) {
	want := []string{"none", "light", "medium", "heavy"}
	for i, w := range want {
		if Names[i] != w {
			t.Errorf("Names[%d] = %q", i, Names[i])
		}
	}
	if fmt.Sprint(None, Light, Medium, Heavy) != "0 1 2 3" {
		t.Fatal("level values changed")
	}
}

// 24:00 is the end of a day only with zero minutes, and day 366 exists only
// in a leap year, at any hour.
func TestHmsTimeRejectsPast2400AndDay366(t *testing.T) {
	for _, s := range []string{"Start Time: 2026361 2401UTC", "Start Time: 2026366 2400UTC", "Start Time: 2026366 0000UTC"} {
		if _, err := hmsTime(reStart, s); err == nil {
			t.Errorf("%q accepted", s)
		}
	}
	if got, err := hmsTime(reStart, "Start Time: 2028366 2400UTC"); err != nil || !got.Equal(time.Date(2029, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("leap day 366 at 24:00: %v %v", got, err)
	}
}
