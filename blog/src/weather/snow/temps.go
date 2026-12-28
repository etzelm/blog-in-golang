package snow

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
)

// Hourly air temperature (TOBS) at the high SNOTEL sites. They are the only
// keyless observations above the basin that the scene has (api.weather.gov
// lists airport stations only near Bend), and they are compared with the
// valley stations to find temperature inversions (weather/inversion.go).

// TempSites are sites at 1,450 m and higher near the basin, on or east of the
// Cascade crest where possible. Ochoco Meadows is outside the terrain box; it
// is the high ground east of Prineville. From the AWDB station list
// (2026-12-27), listed feet converted to metres.
var TempSites = []Site{
	{"619:OR:SNTL", "Mckenzie", 44.2103, -121.87292, 4770 * ftM},
	{"526:OR:SNTL", "Hogg Pass", 44.42042, -121.85655, 4800 * ftM},
	{"671:OR:SNTL", "Ochoco Meadows", 44.42917, -120.3311, 5430 * ftM},
	{"545:OR:SNTL", "Irish Taylor", 43.80368, -121.94793, 5540 * ftM},
	{"815:OR:SNTL", "Three Creeks Meadow", 44.14425, -121.64095, 5680 * ftM},
}

// Temp is the latest air temperature at one site.
type Temp struct {
	Triplet string    `json:"triplet"`
	Name    string    `json:"name"`
	ElevM   float64   `json:"elevM"`
	C       float64   `json:"c"`
	Time    time.Time `json:"time"`
}

// TempTriplets returns the station list for a call that asks for depth and
// temperature: the depth sites plus the temperature sites not among them.
func TempTriplets() string {
	t := strings.Split(Triplets(), ",")
	for _, s := range TempSites {
		if !slices.Contains(t, s.Triplet) {
			t = append(t, s.Triplet)
		}
	}
	return strings.Join(t, ",")
}

// Range of a believable air temperature in degrees Fahrenheit; anything else
// is a sensor fault.
const minTempF, maxTempF = -40, 110

// ParseSnotelTemps reads an AWDB data answer and returns the latest valid
// TOBS per temperature site. Ages are checked when the snapshot is built.
// Unknown stations, other elements, other units, nulls and values out of
// range are skipped.
func ParseSnotelTemps(body []byte) ([]Temp, error) {
	var sts []awdbStation
	if err := json.Unmarshal(body, &sts); err != nil {
		return nil, fmt.Errorf("snow: snotel temps: %w", err)
	}
	if len(sts) > 64 {
		return nil, errors.New("snow: snotel temps: too many stations")
	}
	var out []Temp
	for _, s := range TempSites {
		var best *Temp
		for _, st := range sts {
			if st.Triplet != s.Triplet {
				continue
			}
			for _, d := range st.Data {
				if d.Element.Code != "TOBS" || d.Element.Unit != "degF" {
					continue
				}
				for _, v := range d.Values {
					if v.Value == nil || math.IsNaN(*v.Value) || *v.Value < minTempF || *v.Value > maxTempF {
						continue
					}
					t, err := time.ParseInLocation("2006-01-02 15:04", v.Date, awdbZone)
					if err != nil || (best != nil && !t.After(best.Time)) {
						continue
					}
					best = &Temp{Triplet: s.Triplet, Name: s.Name, ElevM: s.ElevM, C: math.Round((*v.Value-32)*50/9) / 10, Time: t.UTC()}
				}
			}
		}
		if best != nil {
			out = append(out, *best)
		}
	}
	return out, nil
}
