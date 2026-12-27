package weather

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/smoke"
)

// Smoke aloft: NOAA Hazard Mapping System smoke polygons. They show smoke
// analysts see from above in satellite images, not air quality at the
// ground, and the readout says so. Terms and limits: DATA-SOURCES.md.
//
// The switch for the smoke source is WEATHER_SMOKE (service.go): "hms"
// (default) or "off". A ground air-quality source (AirNow) would plug in
// here as a second value; it is not built, because AirNow's data exchange
// guidelines need a form signed by the site owner first.

const (
	hostHMS = "satepsanone.nesdis.noaa.gov"
	// One KML file per UTC day, rewritten as analysts add passes.
	urlHMS = "https://" + hostHMS + "/pub/FIRE/web/HMS/Smoke_Polygons/KML/%04d/%02d/hms_smoke%04d%02d%02d.kml"
)

// The file changes a few times a day: at most every 30 minutes and twice an
// hour, conditionally (the server sends ETag and Last-Modified).
var srcHMS = &upstream.Source{
	Name: "hms-smoke", Hosts: []string{hostHMS},
	MinInterval:   30 * time.Minute,
	MaxStale:      12 * time.Hour,
	Timeout:       15 * time.Second,
	MaxBytes:      16 << 20, // a busy fire day is a few MB
	HourlyCeiling: 2,
	Accept:        "application/vnd.google-earth.kml+xml",
	Decode:        decodeHMS,
}

// The terrain box (same as the radar box) and the point called Bend.
var (
	smokeBox         = smoke.Box{North: BoxNorth, South: BoxNorth - BoxRows*BoxStep, West: BoxWest, East: BoxWest + BoxCols*BoxStep}
	bendLat, bendLon = 44.0582, -121.3153
	smokeKeep        = smoke.Box{North: smokeBox.North + 1, South: smokeBox.South - 1, West: smokeBox.West - 1, East: smokeBox.East + 1}
	maxSmokeAge      = 12 * time.Hour // newest analysis that still counts (smoke is not mapped at night)
	hmsDayLag        = 3 * time.Hour  // before 03:00 UTC the previous day's file holds the evening passes
)

// decodeHMS keeps the polygons near the box (the national file can be MBs).
func decodeHMS(body []byte) ([]byte, error) {
	ps, err := smoke.Parse(body)
	if err != nil {
		return nil, err
	}
	near := []smoke.Polygon{}
	for _, p := range ps {
		if p.Touches(smokeKeep) {
			near = append(near, p)
		}
	}
	return json.Marshal(near)
}

func hmsURL(now time.Time) string {
	d := now.UTC().Add(-hmsDayLag)
	y, m, day := d.Date()
	return fmt.Sprintf(urlHMS, y, int(m), y, int(m), day)
}

func (p liveProvider) gatherSmoke(ctx context.Context, now time.Time, in *Inputs) {
	if !p.smoke {
		return
	}
	r, err := p.c.Get(ctx, srcHMS, "near-box", hmsURL(now))
	if err != nil {
		return
	}
	var ps []smoke.Polygon
	if json.Unmarshal(r.Body, &ps) == nil {
		in.Smoke, in.Stale["hms-smoke"] = &ps, r.Stale
	}
}

// SmokeOut is smoke aloft in the snapshot. Density is the highest over the
// box; Bend at the Bend point; Coverage the share of the box under any
// smoke. With no polygon over the box Density is "none" (clear sky).
type SmokeOut struct {
	Source   string     `json:"source"` // hms
	Density  string     `json:"density"`
	Bend     string     `json:"bend"`
	Coverage float64    `json:"coverage"`
	Time     *time.Time `json:"time,omitempty"` // newest analysis that counts
	Stale    bool       `json:"stale"`
	Credit   string     `json:"credit"`
}

const creditHMS = "Smoke: NOAA NESDIS Hazard Mapping System smoke analysis (satellite, smoke aloft; not ground air quality)."

func smokeFrom(in Inputs, now time.Time) *SmokeOut {
	if in.Smoke == nil {
		return nil
	}
	a := smoke.Assess(*in.Smoke, smokeBox, bendLat, bendLon, now, maxSmokeAge)
	out := &SmokeOut{Source: "hms", Density: smoke.Names[a.Box], Bend: smoke.Names[a.Bend], Coverage: float64(int(a.Coverage*1000+0.5)) / 1000, Stale: in.Stale["hms-smoke"], Credit: creditHMS}
	if !a.Time.IsZero() {
		t := a.Time.UTC()
		out.Time = &t
	}
	return out
}
