package flow

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

// Series is one air temperature per day since 1 October, reduced to RefM.
type Series struct {
	From string     `json:"from"` // YYYY-MM-DD, always a 1 October
	RefM float64    `json:"refM"`
	C    []*float64 `json:"c"` // daily mean, degrees C; null = no data
	N    int        `json:"n"` // most stations in any one day
}

// Constants of the reduction, reasons next to each.
const (
	// reference elevation: the middle of the lakes that can freeze
	RefM = 1500
	// standard atmosphere lapse rate, K per km
	LapseKPerKm = 6.5
	// fewer stations than this do not make a day's value
	MinStations = 3
	// a water year
	maxDays = 366
)

type tempStation struct {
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

// SeasonStart is 1 October of the water year of t.
func SeasonStart(t time.Time) time.Time {
	y := t.Year()
	if t.Month() < time.October {
		y--
	}
	return time.Date(y, time.October, 1, 0, 0, 0, 0, time.UTC)
}

// ParseTemps reads an AWDB daily TAVG answer for the SNOTEL sites and
// returns the median over the stations of each day's mean, moved to RefM
// with the standard lapse rate.
func ParseTemps(body []byte) (*Series, error) {
	var sts []tempStation
	if err := json.Unmarshal(body, &sts); err != nil {
		return nil, fmt.Errorf("flow: temps: %w", err)
	}
	if len(sts) > 64 {
		return nil, errors.New("flow: temps: too many stations")
	}
	elev := map[string]float64{}
	for _, s := range snow.Sites {
		elev[s.Triplet] = s.ElevM
	}
	days := map[time.Time][]float64{}
	seen := map[string]bool{}
	var first, last time.Time
	for _, st := range sts {
		e, ok := elev[st.Triplet]
		if !ok || seen[st.Triplet] {
			continue
		}
		seen[st.Triplet] = true
		got := map[time.Time]bool{}
		for _, d := range st.Data {
			if d.Element.Code != "TAVG" || d.Element.Unit != "degF" {
				continue
			}
			for _, v := range d.Values {
				if v.Value == nil || !(*v.Value >= -60 && *v.Value <= 120) {
					continue
				}
				t, err := time.Parse("2006-01-02", v.Date)
				if err != nil || t.Year() < 2000 || t.Year() > 2100 || got[t] {
					continue
				}
				got[t] = true
				days[t] = append(days[t], (*v.Value-32)/1.8+LapseKPerKm*(e-RefM)/1000)
				if first.IsZero() || t.Before(first) {
					first = t
				}
				if t.After(last) {
					last = t
				}
			}
		}
	}
	if first.IsZero() {
		return nil, errors.New("flow: temps: no values")
	}
	from := SeasonStart(first)
	n := int(last.Sub(from).Hours()/24) + 1
	if n > maxDays {
		return nil, errors.New("flow: temps: more than one season")
	}
	out := &Series{From: from.Format("2006-01-02"), RefM: RefM, C: make([]*float64, n)}
	for i := range out.C {
		v := days[from.AddDate(0, 0, i)]
		out.N = max(out.N, len(v))
		if len(v) < MinStations {
			continue
		}
		sort.Float64s(v)
		m := v[len(v)/2]
		if len(v)%2 == 0 {
			m = (v[len(v)/2-1] + m) / 2
		}
		m = math.Round(m*10) / 10
		out.C[i] = &m
	}
	return out, nil
}
