package weather

import (
	"math"
	"slices"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

// Winter valley inversions: cold air trapped in the Deschutes basin under
// warmer air. Detected from the valley stations' observations and the hourly
// air temperature at high SNOTEL sites. WEATHER_INVERSION=off (service.go)
// turns it off; WEATHER_SNOW=off does too, as the high temperatures come with
// the SNOTEL call.

const (
	// Older readings do not describe "now". SNOTEL hourly values arrive
	// about an hour late.
	invValleyAge = 2 * time.Hour
	invHighAge   = 3 * time.Hour
	// The warmer-aloft margin. Above the error of the sensors and of
	// comparing a meadow with an airfield; on 2026-11-01 to 12-28 it holds in
	// about 2 % of hours.
	invMinC = 2.0
	// at least this many stations on each level
	invMinStations = 2
	// a high site must be this far above the valley floor
	invMinRiseM = 300
)

// InversionOut is an inversion in the snapshot; absent when there is none or
// the data to decide is missing or old.
type InversionOut struct {
	Kind      string   `json:"kind"`      // fog or haze
	Density   float64  `json:"density"`   // 0..1, how thick to draw it
	TopM      float64  `json:"topM"`      // estimated top of the cold layer, above sea level
	FloorM    float64  `json:"floorM"`    // median valley station elevation
	WarmM     float64  `json:"warmM"`     // lowest high site in the warm air: the top is below this
	StrengthC float64  `json:"strengthC"` // median warm site temperature minus valley temperature
	LapseCKm  float64  `json:"lapseCKm"`  // environmental lapse rate -dT/dz; negative in an inversion
	RH        *float64 `json:"rh,omitempty"`
	// visibility in the valley, km: the lowest in fog, else the median; the
	// automated stations report nothing above 10 miles (16.1 km)
	VisKm  *float64  `json:"visKm,omitempty"`
	Time   time.Time `json:"time"` // oldest reading used
	Valley []string  `json:"valley"`
	High   []string  `json:"high"` // the warm sites
	Credit string    `json:"credit"`
}

const creditInversion = "Inversion: NWS station and USDA NRCS SNOTEL (provisional) air temperatures; the layer top is estimated."

// relativeHumidity in percent from temperature and dew point (Magnus form,
// Alduchov and Eskridge 1996).
func relativeHumidity(t, td float64) float64 {
	es := func(x float64) float64 { return math.Exp(17.625 * x / (243.04 + x)) }
	return math.Min(100, 100*es(td)/es(t))
}

func median(v []float64) float64 {
	s := slices.Clone(v)
	slices.Sort(s)
	n := len(s)
	return (s[(n-1)/2] + s[n/2]) / 2
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }

func inversionFrom(in Inputs, now time.Time) *InversionOut {
	if in.Stale["snotel"] {
		return nil
	}
	recent := func(t time.Time, age time.Duration) bool {
		return now.Sub(t) <= age && !t.After(now.Add(maxFuture))
	}
	var temps, elevs, rhs, vis []float64
	var ids []string
	var oldest time.Time
	use := func(t time.Time) {
		if oldest.IsZero() || t.Before(oldest) {
			oldest = t
		}
	}
	seenFog := false
	for _, st := range Stations {
		o := in.Obs[st.ID]
		if o == nil || o.TempC == nil || in.ObsStale[st.ID] || !recent(o.Time, invValleyAge) {
			continue
		}
		temps, elevs, ids = append(temps, *o.TempC), append(elevs, st.ElevM), append(ids, st.ID)
		use(o.Time)
		if o.DewC != nil {
			rhs = append(rhs, relativeHumidity(*o.TempC, *o.DewC))
		}
		if o.VisM != nil {
			vis = append(vis, *o.VisM)
		}
		for _, p := range o.Present {
			if strings.HasPrefix(p.Weather, "fog") && p.Weather != "fog_mist" {
				seenFog = true
			}
		}
	}
	if len(temps) < invMinStations {
		return nil
	}
	floorC, floorM := median(temps), median(elevs)
	var warm []snow.Temp
	high := 0
	for _, h := range in.SnotelTemps {
		if h.ElevM < floorM+invMinRiseM || !recent(h.Time, invHighAge) {
			continue
		}
		high++
		if h.C-floorC >= invMinC {
			warm = append(warm, h)
		}
	}
	// at least two warm sites, and at least half of those reporting
	if len(warm) < invMinStations || 2*len(warm) < high {
		return nil
	}
	var diffs, lapses []float64
	var names []string
	warmM := math.Inf(1)
	for _, h := range warm {
		diffs = append(diffs, h.C-floorC)
		lapses = append(lapses, -(h.C-floorC)/(h.ElevM-floorM)*1000)
		names = append(names, h.Name)
		warmM = math.Min(warmM, h.ElevM)
		use(h.Time)
	}
	// The cold layer ends somewhere between the valley floor and the lowest
	// warm site; with no observation in between, the middle has the smallest
	// worst-case error.
	out := &InversionOut{Kind: "haze", Density: 0.3, TopM: math.Round((floorM + warmM) / 2),
		FloorM: math.Round(floorM), WarmM: math.Round(warmM), StrengthC: round1(median(diffs)),
		LapseCKm: round1(median(lapses)), Time: oldest.UTC(), Valley: ids, High: names, Credit: creditInversion}
	rh := -1.0
	if len(rhs) > 0 {
		rh = median(rhs)
		v := math.Round(rh)
		out.RH = &v
		out.Density = math.Round(math.Max(0.3, math.Min(1, (rh-50)/45))*100) / 100
	}
	lowVis := len(vis) > 0 && slices.Min(vis) < 1000
	// Fog: seen (a visibility under 1 km, or fog reported), or saturated air
	// that no station contradicts with good visibility.
	if lowVis || seenFog || (rh >= 95 && (len(vis) == 0 || slices.Min(vis) < 5000)) {
		out.Kind, out.Density = "fog", 1
	}
	if len(vis) > 0 {
		v := median(vis)
		if out.Kind == "fog" {
			v = slices.Min(vis)
		}
		v = math.Round(v/10) / 100
		out.VisKm = &v
	}
	return out
}
