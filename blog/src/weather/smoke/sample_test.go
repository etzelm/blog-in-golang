package smoke

import (
	"os"
	"testing"
	"time"
)

// The recorded HMS file of 2026-12-27 (17:29 UTC): 17 placemarks, none near
// Oregon that day.
func TestParseRecordedFile(t *testing.T) {
	b, err := os.ReadFile("testdata/hms_smoke20261227.kml")
	if err != nil {
		t.Fatal(err)
	}
	ps, err := Parse(b)
	if err != nil {
		t.Fatal(err)
	}
	if len(ps) != 17 {
		t.Fatalf("%d polygons, want 17", len(ps))
	}
	light, medium := 0, 0
	for _, p := range ps {
		switch p.Density {
		case Light:
			light++
		case Medium:
			medium++
		}
		if p.Start.Year() != 2026 || p.Start.YearDay() != 361 {
			t.Fatalf("start %v", p.Start)
		}
	}
	if light != 16 || medium != 1 {
		t.Fatalf("light %d medium %d", light, medium)
	}
	now := time.Date(2026, 12, 27, 18, 0, 0, 0, time.UTC)
	a := Assess(ps, Box{44.45, 43.70, -122.40, -120.95}, 44.0582, -121.3153, now, 12*time.Hour)
	if a.Box != None || a.Bend != None || a.Coverage != 0 {
		t.Fatalf("%+v", a)
	}
}
