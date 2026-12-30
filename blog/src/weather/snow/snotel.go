package snow

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

// Site is an NRCS SNOTEL station inside the terrain box that reports snow
// depth (SNWD). From the AWDB station list (2026-12-27); elevations are the
// listed feet converted to metres.
type Site struct {
	Triplet  string
	Name     string
	Lat, Lon float64
	ElevM    float64
}

const ftM = 0.3048

// Sites in the box, low to high.
var Sites = []Site{
	{"1167:OR:SNTL", "Smith Ridge", 44.30325, -122.04053, 3270 * ftM},
	{"552:OR:SNTL", "Jump Off Joe", 44.38605, -122.16683, 3530 * ftM},
	{"733:OR:SNTL", "Santiam Jct.", 44.43503, -121.94502, 3740 * ftM},
	{"1166:OR:SNTL", "Bear Grass", 44.3253, -122.0938, 4720 * ftM},
	{"619:OR:SNTL", "Mckenzie", 44.2103, -121.87292, 4770 * ftM},
	{"526:OR:SNTL", "Hogg Pass", 44.42042, -121.85655, 4800 * ftM},
	{"719:OR:SNTL", "Roaring River", 43.90098, -122.03063, 4960 * ftM},
	{"545:OR:SNTL", "Irish Taylor", 43.80368, -121.94793, 5540 * ftM},
	{"815:OR:SNTL", "Three Creeks Meadow", 44.14425, -121.64095, 5680 * ftM},
}

// Triplets is the station list for the AWDB data call.
func Triplets() string {
	t := make([]string, len(Sites))
	for i, s := range Sites {
		t[i] = s.Triplet
	}
	return strings.Join(t, ",")
}

// Reading is the latest snow depth at one station.
type Reading struct {
	Triplet string    `json:"triplet"`
	ElevM   float64   `json:"elevM"`
	MM      int       `json:"mm"`
	Time    time.Time `json:"time"`
}

// awdbZone: AWDB hourly times are station local standard time, all year.
var awdbZone = time.FixedZone("PST", -8*3600)

// Limits, reasons next to each.
const (
	// AWDB depth is whole inches; 400 in (10 m) is beyond any real depth
	// here, so more is a sensor fault.
	maxInches = 400
	// A reading older than this is not "now".
	MaxReadingAge = 6 * time.Hour
)

type awdbStation struct {
	Triplet string `json:"stationTriplet"`
	Data    []struct {
		Element struct {
			Code string `json:"elementCode"`
			Unit string `json:"storedUnitCode"`
		} `json:"stationElement"`
		Values []struct {
			Date  string   `json:"date"`
			Value *float64 `json:"value"`
		} `json:"values"`
	} `json:"data"`
}

// ParseSnotel reads an AWDB data answer and returns the latest valid depth
// per known station, no older than MaxReadingAge before now and not in the
// future (a zero now skips both checks: the stored form keeps the newest
// reading and ages are checked when the snapshot is built). Unknown stations, other elements, other units, null values and
// values out of range are skipped; a body that is not the AWDB shape is an
// error.
func ParseSnotel(body []byte, now time.Time) ([]Reading, error) {
	var sts []awdbStation
	if err := json.Unmarshal(body, &sts); err != nil {
		return nil, fmt.Errorf("snow: snotel: %w", err)
	}
	if len(sts) > 64 {
		return nil, errors.New("snow: snotel: too many stations")
	}
	elev := map[string]float64{}
	for _, s := range Sites {
		elev[s.Triplet] = s.ElevM
	}
	var out []Reading
	seen := map[string]bool{}
	for _, st := range sts {
		e, ok := elev[st.Triplet]
		if !ok || seen[st.Triplet] {
			continue
		}
		var best *Reading
		for _, d := range st.Data {
			if d.Element.Code != "SNWD" || d.Element.Unit != "in" {
				continue
			}
			for _, v := range d.Values {
				if v.Value == nil || math.IsNaN(*v.Value) || *v.Value < 0 || *v.Value > maxInches {
					continue
				}
				t, err := time.ParseInLocation("2006-01-02 15:04", v.Date, awdbZone)
				if err != nil || (!now.IsZero() && (t.After(now.Add(10*time.Minute)) || now.Sub(t) > MaxReadingAge)) {
					continue
				}
				if best == nil || t.After(best.Time) {
					best = &Reading{Triplet: st.Triplet, ElevM: e, MM: int(math.Round(*v.Value * 25.4)), Time: t.UTC()}
				}
			}
		}
		if best != nil {
			seen[st.Triplet] = true
			out = append(out, *best)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ElevM < out[j].ElevM })
	return out, nil
}

// Fit is snow depth against elevation from the stations: depth (mm) =
// (elevation - ZeroM) * MMPerM above ZeroM, none below. None says no
// station has snow.
type Fit struct {
	ZeroM  float64 `json:"zeroM"`
	MMPerM float64 `json:"mmPerM"`
	N      int     `json:"n"`
	None   bool    `json:"none,omitempty"`
	LowM   float64 `json:"lowM"`  // lowest station used
	HighM  float64 `json:"highM"` // highest station used
}

// MinFitStations: fewer stations than this do not make a fit.
const MinFitStations = 4

// FitDepth fits a least-squares line through the stations. It fails (ok
// false) with too few stations, or when depth does not grow with elevation
// (a line through such points would put the most snow at the bottom).
func FitDepth(rs []Reading) (Fit, bool) {
	n := len(rs)
	if n < MinFitStations {
		return Fit{}, false
	}
	lo, hi := math.Inf(1), math.Inf(-1)
	var sx, sy, sxx, sxy float64
	allZero := true
	for _, r := range rs {
		x, y := r.ElevM, float64(r.MM)
		sx, sy, sxx, sxy = sx+x, sy+y, sxx+x*x, sxy+x*y
		lo, hi = math.Min(lo, x), math.Max(hi, x)
		if r.MM > 0 {
			allZero = false
		}
	}
	f := Fit{N: n, LowM: lo, HighM: hi}
	if allZero {
		f.None = true
		return f, true
	}
	den := float64(n)*sxx - sx*sx
	if den <= 0 {
		return Fit{}, false
	}
	slope := (float64(n)*sxy - sx*sy) / den
	if !(slope > 0) {
		return Fit{}, false
	}
	icpt := (sy - slope*sx) / float64(n)
	f.MMPerM = slope
	f.ZeroM = -icpt / slope
	return f, true
}

// Check compares the model with the stations: the median of SNODAS minus
// SNOTEL depth (mm) at the station cells, and how many stations had both.
type Check struct {
	N        int `json:"n"`
	MedianMM int `json:"medianMM"`
}

// Compare builds the check of a SNODAS box against station readings.
func Compare(b *Box, rs []Reading) (Check, bool) {
	at := map[string]Site{}
	for _, s := range Sites {
		at[s.Triplet] = s
	}
	var d []int
	for _, r := range rs {
		s := at[r.Triplet]
		if v, ok := b.At(s.Lat, s.Lon); ok {
			d = append(d, int(v)-r.MM)
		}
	}
	if len(d) == 0 {
		return Check{}, false
	}
	sort.Ints(d)
	m := d[len(d)/2]
	if len(d)%2 == 0 {
		m = (d[len(d)/2-1] + d[len(d)/2]) / 2
	}
	return Check{N: len(d), MedianMM: m}, true
}
