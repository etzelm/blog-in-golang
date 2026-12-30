// Package flow reads river gauges (Oregon Water Resources Department and
// USGS) and the daily SNOTEL air temperatures the lake ice model runs on.
// Terms, limits and the model: ../DATA-SOURCES.md. Pure parsers, no I/O.
package flow

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Agencies: who operates the live feed we read.
const (
	OWRD = "owrd"
	USGS = "usgs"
)

// Gauge is one stream gauge that sits on a river line of water.bin. River is
// the name exactly as water.bin carries it. Coordinates from the USGS
// monitoring location list and the OWRD station page (2026-12-27).
type Gauge struct {
	ID       string
	Agency   string
	Name     string
	River    string
	Lat, Lon float64
}

// Gauges, by river.
var Gauges = []Gauge{
	{"14056500", OWRD, "Deschutes below Wickiup", "Deschutes River", 43.6859, -121.6881},
	{"14064500", OWRD, "Deschutes at Benham Falls", "Deschutes River", 43.9301, -121.4120},
	{"14070500", OWRD, "Deschutes below Bend", "Deschutes River", 44.0829, -121.3078},
	{"14063000", OWRD, "Little Deschutes near La Pine", "Little Deschutes River", 43.6890, -121.5028},
	{"14070980", OWRD, "Tumalo Creek at Skyliners Rd", "Tumalo Creek", 44.0319, -121.5209},
	{"14073520", OWRD, "Tumalo Creek below the feed canal", "Tumalo Creek", 44.0891, -121.3685},
	{"14075000", OWRD, "Whychus Creek near Sisters", "Whychus Creek", 44.2337, -121.5670},
	{"14076050", OWRD, "Whychus Creek at Sisters", "Whychus Creek", 44.2876, -121.5445},
	{"14091500", USGS, "Metolius near Grandview", "Metolius River", 44.6262, -121.4839},
	{"14158500", USGS, "McKenzie at Clear Lake", "McKenzie River", 44.3610, -121.9956},
	{"14158850", USGS, "McKenzie below Trail Bridge", "McKenzie River", 44.2679, -122.0498},
}

// IDs lists the gauge ids of one agency.
func IDs(agency string) []string {
	var out []string
	for _, g := range Gauges {
		if g.Agency == agency {
			out = append(out, g.ID)
		}
	}
	return out
}

// Reading is the latest discharge at one gauge.
type Reading struct {
	ID   string    `json:"id"`
	CFS  float64   `json:"cfs"`
	Time time.Time `json:"time"`
}

// PST is the zone of OWRD and AWDB times: station standard time all year
// (OWRD lists 02:00 to 03:00 on the spring-forward day).
var PST = time.FixedZone("PST", -8*3600)

// Limits, reasons next to each.
const (
	// the largest flow any gauge here has recorded is far below this; more
	// is a sensor or format fault
	maxCFS = 200000
	// two days of 15 minute rows is under 200
	maxRows = 2000
)

func goodCFS(v float64) bool { return v >= 0 && v <= maxCFS }

// ParseOWRD reads an OWRD near real time download (tab separated,
// Instantaneous_Flow) and returns the newest row with a value. ok is false
// when the answer is well formed but has no value (an idle gauge).
func ParseOWRD(body []byte) (r Reading, ok bool, err error) {
	lines := strings.Split(string(body), "\n")
	head := strings.Split(strings.TrimSpace(lines[0]), "\t")
	if len(head) < 3 || head[0] != "station_nbr" || head[1] != "record_date" || !strings.HasSuffix(head[2], "flow_cfs") {
		return r, false, errors.New("flow: owrd: not a discharge table")
	}
	if len(lines) > maxRows+2 {
		return r, false, errors.New("flow: owrd: too many rows")
	}
	for _, l := range lines[1:] {
		f := strings.Split(l, "\t")
		if len(f) < 3 {
			continue
		}
		v, e := strconv.ParseFloat(strings.TrimSpace(f[2]), 64)
		if e != nil || !goodCFS(v) {
			continue
		}
		t, e := time.ParseInLocation("01-02-2006 15:04", strings.TrimSpace(f[1]), PST)
		if e != nil || (ok && !t.After(r.Time)) {
			continue
		}
		r, ok = Reading{ID: strings.TrimSpace(f[0]), CFS: v, Time: t.UTC()}, true
	}
	return r, ok, nil
}

type usgsDoc struct {
	Type     string `json:"type"`
	Features []struct {
		Properties struct {
			Location  string          `json:"monitoring_location_id"`
			Time      string          `json:"time"`
			Value     string          `json:"value"`
			Unit      string          `json:"unit_of_measure"`
			Qualifier json.RawMessage `json:"qualifier"`
		} `json:"properties"`
	} `json:"features"`
}

// ParseUSGS reads a latest-continuous answer for parameter 00060 from the
// USGS Water Data OGC API. Unknown gauges, other units, ice affected values
// and values out of range are skipped.
func ParseUSGS(body []byte) ([]Reading, error) {
	var d usgsDoc
	if err := json.Unmarshal(body, &d); err != nil {
		return nil, fmt.Errorf("flow: usgs: %w", err)
	}
	if d.Type != "FeatureCollection" || len(d.Features) > 64 {
		return nil, errors.New("flow: usgs: not the expected collection")
	}
	known := map[string]bool{}
	for _, id := range IDs(USGS) {
		known["USGS-"+id] = true
	}
	best := map[string]Reading{}
	for _, f := range d.Features {
		p := f.Properties
		if !known[p.Location] || p.Unit != "ft^3/s" || strings.Contains(strings.ToUpper(string(p.Qualifier)), "ICE") {
			continue
		}
		v, e := strconv.ParseFloat(p.Value, 64)
		if e != nil || !goodCFS(v) {
			continue
		}
		t, e := time.Parse(time.RFC3339, p.Time)
		if e != nil {
			continue
		}
		id := strings.TrimPrefix(p.Location, "USGS-")
		if b, ok := best[id]; !ok || t.After(b.Time) {
			best[id] = Reading{ID: id, CFS: v, Time: t.UTC()}
		}
	}
	out := make([]Reading, 0, len(best))
	for _, r := range best {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}

// Percentiles of the daily mean flow kept per calendar month.
var Percentiles = [5]float64{10, 25, 50, 75, 90}

// Norm is one gauge's normal range: per month (January first) the daily
// mean flow in cfs at each of Percentiles. Built by dev/cmd/flownorm.
type Norm struct {
	Years  int            `json:"years"` // calendar years with data
	Months [12][5]float64 `json:"months"`
}

//go:embed norms.json
var normsJSON []byte

// Norms by gauge id.
var Norms = mustNorms(normsJSON)

func mustNorms(b []byte) map[string]Norm {
	var f struct {
		Gauges map[string]Norm `json:"gauges"`
	}
	if err := json.Unmarshal(b, &f); err != nil {
		panic("flow: norms.json: " + err.Error())
	}
	return f.Gauges
}

// Rank places q in a month's range: a percentile 0..100, linear between the
// stored percentiles; below the 10th it falls to 0 at no flow, above the
// 90th it reaches 100 at twice the 90th.
func Rank(m [5]float64, q float64) float64 {
	if q <= m[0] {
		if m[0] <= 0 {
			return Percentiles[0]
		}
		return Percentiles[0] * math.Max(0, q) / m[0]
	}
	for i := 1; i < len(m); i++ {
		if q <= m[i] {
			return Percentiles[i-1] + (Percentiles[i]-Percentiles[i-1])*(q-m[i-1])/(m[i]-m[i-1])
		}
	}
	top := Percentiles[len(Percentiles)-1]
	if m[4] <= 0 {
		return 100
	}
	return top + (100-top)*math.Min(1, (q-m[4])/m[4])
}
