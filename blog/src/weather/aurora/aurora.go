// Package aurora parses NOAA SWPC's planetary K index and OVATION aurora
// files and decides whether the aurora can be seen from Bend. Pure.
package aurora

import (
	"encoding/json"
	"errors"
	"math"
	"time"
)

// The rule (cited in DATA-SOURCES.md).
const (
	// MinKp: NOAA's G3 geomagnetic storm (Kp 7, which starts at 7- = 6.67):
	// "aurora has been seen as low as Illinois and Oregon (typically 50
	// deg geomagnetic lat.)". Bend is at about 50 deg.
	MinKp = 6.67
	// MaxLat: SWPC says bright aurora can be seen from up to 1000 km away;
	// 1000 km north of Bend (44.06 N) is about 53 N.
	MaxLat = 53
	// MinLat is Bend's own latitude on OVATION's 1 degree grid.
	MinLat = 44
	// MinProb: our floor for OVATION's probability in percent. Quiet nights
	// have 0 or 1 inside the view line.
	MinProb = 10
	// the longitudes (degrees east) of the northern view: Bend is 238.7 E
	lonWest, lonEast = 224, 253

	kpSpan   = 3 * time.Hour
	maxInput = 4 << 20
)

var errFormat = errors.New("aurora: unexpected format")

// KpRow is one three hour window of the planetary K index.
type KpRow struct {
	Start time.Time `json:"start"`
	Kp    float64   `json:"kp"`
	Kind  string    `json:"kind"` // observed, estimated, predicted
}

// ParseKp reads noaa-planetary-k-index-forecast.json.
func ParseKp(body []byte) ([]KpRow, error) {
	var raw []struct {
		TimeTag  string   `json:"time_tag"`
		Kp       *float64 `json:"kp"`
		Observed string   `json:"observed"`
	}
	if len(body) > maxInput || json.Unmarshal(body, &raw) != nil || len(raw) == 0 || len(raw) > 500 {
		return nil, errFormat
	}
	rows := make([]KpRow, 0, len(raw))
	for _, r := range raw {
		t, err := time.Parse("2006-01-02T15:04:05", r.TimeTag) // UTC, no zone
		if err != nil || r.Kp == nil || *r.Kp < 0 || *r.Kp > 9 || t.Year() < 2000 || t.Year() > 2099 {
			return nil, errFormat
		}
		switch r.Observed {
		case "observed", "estimated", "predicted":
		default:
			return nil, errFormat
		}
		rows = append(rows, KpRow{Start: t, Kp: *r.Kp, Kind: r.Observed})
	}
	return rows, nil
}

// At returns the window that covers now.
func At(rows []KpRow, now time.Time) (KpRow, bool) {
	for _, r := range rows {
		if !now.Before(r.Start) && now.Before(r.Start.Add(kpSpan)) {
			return r, true
		}
	}
	return KpRow{}, false
}

// Oval is the part of one OVATION forecast that matters from Bend: for each
// latitude MinLat..MaxLat the highest probability over the northern view.
type Oval struct {
	Observed time.Time `json:"observed"`
	Forecast time.Time `json:"forecast"`
	Prob     []int     `json:"prob"` // index 0 is MinLat
}

// ParseOvation reads ovation_aurora_latest.json: [longitude 0..359,
// latitude -90..90, probability] on a 1 degree grid. Every cell of the view
// must be there.
func ParseOvation(body []byte) (*Oval, error) {
	var raw struct {
		Observed    time.Time   `json:"Observation Time"`
		Forecast    time.Time   `json:"Forecast Time"`
		Coordinates [][]float64 `json:"coordinates"`
	}
	if len(body) > maxInput || json.Unmarshal(body, &raw) != nil {
		return nil, errFormat
	}
	for _, t := range []time.Time{raw.Observed, raw.Forecast} {
		if t.Year() < 2000 || t.Year() > 2099 {
			return nil, errFormat
		}
	}
	o := &Oval{Observed: raw.Observed.UTC(), Forecast: raw.Forecast.UTC(), Prob: make([]int, MaxLat-MinLat+1)}
	var seen [MaxLat - MinLat + 1][lonEast - lonWest + 1]bool
	n := 0
	for _, c := range raw.Coordinates {
		if len(c) != 3 || c[0] != math.Trunc(c[0]) || c[1] != math.Trunc(c[1]) || c[0] < 0 || c[0] > 360 || c[1] < -90 || c[1] > 90 || c[2] < 0 || c[2] > 100 {
			return nil, errFormat
		}
		lon, lat := int(c[0]), int(c[1])
		if lat < MinLat || lat > MaxLat || lon < lonWest || lon > lonEast {
			continue
		}
		y, x := lat-MinLat, lon-lonWest
		if !seen[y][x] {
			seen[y][x] = true
			n++
		}
		o.Prob[y] = max(o.Prob[y], int(c[2]))
	}
	if n != len(o.Prob)*len(seen[0]) {
		return nil, errFormat
	}
	return o, nil
}

// View is what can be seen: the highest probability inside the view line and
// the southernmost latitude that reaches MinProb (how high the glow stands).
// ok is false when no latitude reaches MinProb.
func (o *Oval) View() (prob, edgeLat int, ok bool) {
	for i, p := range o.Prob {
		if p < MinProb {
			continue
		}
		if !ok {
			edgeLat, ok = MinLat+i, true
		}
		prob = max(prob, p)
	}
	return prob, edgeLat, ok
}
