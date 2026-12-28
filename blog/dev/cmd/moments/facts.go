package main

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather"
	"github.com/etzelm/blog-in-golang/src/weather/fires"
	"github.com/etzelm/blog-in-golang/src/weather/flow"
	"github.com/etzelm/blog-in-golang/src/weather/smoke"
)

// fact says for one thing in the scene where it comes from. The texts are
// written from the records that are there, never by hand per day.
type fact struct {
	What   string `json:"what"`
	Kind   string `json:"kind"`
	Text   string `json:"text"`
	Source string `json:"source"`
	URL    string `json:"url"`
}

const (
	recorded = "recorded"
	modelled = "modelled"
	computed = "computed"
	drawn    = "drawn"
	unknown  = "unknown"
)

type source struct{ name, url string }

var (
	none      = source{}
	srcASOS   = source{"Iowa Environmental Mesonet", "https://mesonet.agron.iastate.edu/request/download.phtml"}
	srcNCEI   = source{"NOAA NCEI hourly archive", "https://www.ncei.noaa.gov/products/global-historical-climatology-network-hourly"}
	srcKp     = source{"GFZ Potsdam (CC BY 4.0)", "https://kp.gfz.de/en/"}
	srcSurvey = source{"Geoscience Communication, 2024", "https://gc.copernicus.org/articles/7/297/2024/"}
	srcWWeek  = source{"Willamette Week", "https://wweek.com/culture/2024/05/11/solar-storm-makes-northern-lights-visible-over-portlands-night-skies"}
	srcSWPC   = source{"NOAA SWPC", "https://www.spaceweather.gov/content/tips-viewing-aurora"}
	srcHMS    = source{"NOAA HMS", "https://www.ospo.noaa.gov/products/land/hms.html"}
	srcFIRMS  = source{"NASA FIRMS", "https://firms.modaps.eosdis.nasa.gov/"}
	srcSnodas = source{"NOAA SNODAS via NSIDC", "https://nsidc.org/data/g02158/versions/1"}
	srcSnotel = source{"USDA NRCS SNOTEL, provisional", "https://wcc.sc.egov.usda.gov/awdbRestApi/"}
	srcOWRD   = source{"Oregon Water Resources Department, provisional", "https://apps.wrd.state.or.us/apps/sw/hydro_near_real_time/"}
)

func say(what, kind string, s source, format string, a ...any) fact {
	return fact{what, kind, fmt.Sprintf(format, a...), s.name, s.url}
}

// facts lists everything that matters to the day, the unknown included.
func (r *records) facts(m *moment) ([]fact, error) {
	var out []fact
	if r.kp != nil {
		out = append(out, r.kpFacts()...)
	}
	if r.fires != nil {
		out = append(out, r.fireFacts()...)
	}
	if r.day.Inversion != "" {
		out = append(out, inversionFact(m))
	}
	out = append(out, r.stationFacts()...)
	out = append(out, r.smokeFact(m), r.snowFact(m))
	river, err := r.riverFact()
	if err != nil {
		return nil, err
	}
	return append(out, river, say("sunmoon", computed, none, "The sun, the moon and the stars are worked out for each minute.")), nil
}

func (r *records) kpFacts() []fact {
	lo, hi := 9.0, 0.0
	for _, w := range r.kp {
		if w.Start.Before(r.to) && w.Start.Add(3*time.Hour).After(r.from) {
			lo, hi = min(lo, w.Kp), max(hi, w.Kp)
		}
	}
	return []fact{
		say("kp", recorded, srcKp, "The planet's magnetic storm index Kp stood between %.1f and %.1f, on a scale that ends at 9.", lo, hi),
		say("aurora", computed, srcSWPC, "How far south the lights reach is computed from Kp with NOAA's rule of thumb."),
		say("colors", recorded, srcSurvey, "Watchers around the world reported red, pink and green light that night, many of them by eye."),
		say("rays", drawn, srcWWeek, "The rays, their colors and their movement are a drawing, as strong as a camera catches such lights. By eye they were paler, and some people in Oregon saw only faint streaks."),
	}
}

func (r *records) fireFacts() []fact {
	ds := slices.Clone(r.fires)
	slices.SortFunc(ds, func(a, b fires.Detection) int { return a.Time.Compare(b.Time) })
	// one satellite crosses in a minute or two
	passes := 1
	for i := 1; i < len(ds); i++ {
		if ds[i].Time.Sub(ds[i-1].Time) > 10*time.Minute {
			passes++
		}
	}
	first := local(ds[0].Time)
	return []fact{
		say("fires", recorded, srcFIRMS, "Satellites marked %d hot spots on this map in %d passes, the first at %s. Marks of low confidence are left out, and one fire can be marked in several passes.", len(ds), passes, first),
		say("flames", drawn, srcFIRMS, "The fire lines follow the edge of the pixels that satellites marked in the 12 hours before, and burn brighter where more heat was measured. Where in a pixel the fire stood is not known, so their gaps, the embers and the smoke columns are a drawing."),
		say("fires", unknown, none, "Fires before %s: no satellite pass in this record.", first),
	}
}

func inversionFact(m *moment) fact {
	pick := func(from time.Time) map[string]any {
		for _, f := range m.Frames {
			if v, ok := f["inversion"].(map[string]any); ok && !f["now"].(time.Time).Before(from) {
				return v
			}
		}
		return nil
	}
	v := pick(m.At)
	if v == nil {
		v = pick(m.From)
	}
	if v == nil {
		return say("inversion", unknown, none, "Trapped cold air: not enough records here to tell.")
	}
	return say("inversion", computed, source{"NRCS SNOTEL and the airports' own reports", srcSnotel.url},
		"Mountain stations read about %.0f degrees F warmer than the valley, and the top of the cold air is estimated from that.", v["strengthC"].(float64)*1.8)
}

// report finds the station report that speaks for the day: the one standing
// at the opening moment, else the first of the span, Bend first.
func (r *records) report(has func(*weather.Obs) bool) (weather.Station, *weather.Obs) {
	for _, opening := range []bool{true, false} {
		for _, st := range weather.Stations {
			var hit *weather.Obs
			for _, o := range r.obs[st.ID] {
				if !has(o) || o.Time.Before(r.from) || o.Time.After(r.to) {
					continue
				}
				if opening && holds(o.Time, r.day.At) {
					hit = o
				} else if !opening && hit == nil {
					hit = o
				}
			}
			if hit != nil {
				return st, hit
			}
		}
	}
	return weather.Station{}, nil
}

func (r *records) stationFacts() []fact {
	var out []fact
	one := func(what, missing string, has func(*weather.Obs) bool, text func(*weather.Obs) string) {
		st, o := r.report(has)
		if o == nil {
			out = append(out, say(what, unknown, none, "%s: no record here yet.", missing))
			return
		}
		src, ok := r.origin[o]
		if !ok {
			src = srcASOS
		}
		out = append(out, say(what, recorded, src, "At %s %s airport reported %s.", local(o.Time), st.Name, text(o)))
	}
	one("temperature", "Air temperature", func(o *weather.Obs) bool { return o.TempC != nil }, func(o *weather.Obs) string {
		return fmt.Sprintf("%.0f degrees F", *o.TempC*1.8+32)
	})
	one("sky", "Clouds", func(o *weather.Obs) bool { return o.CloudsRep }, skyText)
	if st, o := r.report(func(o *weather.Obs) bool { return o.CloudsRep }); o != nil {
		if slices.ContainsFunc(r.obs[st.ID], func(o *weather.Obs) bool { return !o.CloudsRep }) {
			out = append(out, say("skyrest", unknown, none, "Clouds at other times of this day: no record here yet."))
		}
	}
	one("visibility", "Visibility", func(o *weather.Obs) bool { return o.VisM != nil }, func(o *weather.Obs) string {
		mi := *o.VisM / 1609.344
		if mi >= 9.95 {
			return "sight for 10 miles or more"
		}
		return fmt.Sprintf("sight for %s miles", trim(mi))
	})
	one("wind", "Wind", func(o *weather.Obs) bool { return o.WindKmh != nil }, func(o *weather.Obs) string {
		mph := math.Round(*o.WindKmh / 1.609344)
		if mph == 0 {
			return "calm air"
		}
		if o.WindDir == nil {
			return fmt.Sprintf("a wind of %.0f mph from changing directions", mph)
		}
		return fmt.Sprintf("a wind of %.0f mph from the %s", mph, compass(*o.WindDir))
	})
	return out
}

func trim(v float64) string {
	return strings.TrimRight(strings.TrimRight(fmt.Sprintf("%.2f", v), "0"), ".")
}

func compass(deg float64) string {
	return []string{"north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"}[int(math.Mod(deg+22.5, 360)/45)]
}

func skyText(o *weather.Obs) string {
	words := map[string]string{"FEW": "a few clouds", "SCT": "scattered clouds", "BKN": "a broken cloud deck", "OVC": "an overcast sky", "VV": "a sky hidden from view"}
	most, low := "", math.Inf(1)
	for _, k := range []string{"FEW", "SCT", "BKN", "OVC", "VV"} {
		for _, c := range o.Clouds {
			if c.Amount == k {
				most = k
				if c.BaseM != nil {
					low = min(low, *c.BaseM)
				}
			}
		}
	}
	switch {
	case most == "":
		return "no cloud below 12,000 feet, which is as high as it can see"
	case math.IsInf(low, 1):
		return words[most]
	}
	return fmt.Sprintf("%s with the lowest cloud at %.0f feet above the ground", words[most], math.Round(low/0.3048/100)*100)
}

func (r *records) smokeFact(m *moment) fact {
	rank := 0
	for _, f := range m.Frames {
		if v, ok := f["smoke"].(map[string]any); ok {
			rank = max(rank, slices.Index(smoke.Names[:], v["density"].(string)))
		}
	}
	switch {
	case rank > 0:
		return say("smoke", recorded, srcHMS, "Analysts drew %s smoke above this map from daylight satellite images, which say nothing of the air at the ground or of the night.", smoke.Names[rank])
	case r.smokeDays > 0 && r.smokeDays == len(r.day.Smoke):
		return say("smoke", recorded, srcHMS, "Analysts drew no smoke over this map in these hours, though they cannot see it at night.")
	}
	return say("smoke", unknown, none, "Smoke in the air: no record here yet.")
}

func (r *records) snowFact(m *moment) fact {
	switch {
	case m.Snow == nil:
		return say("snow", unknown, none, "Snow on the ground: no record here yet.")
	case m.Snow["source"] == "snodas":
		return say("snow", modelled, srcSnodas, "Snow depth comes from NOAA's daily snow model, valid at %s on %s.", local(r.snodas.Valid), r.snodas.Valid.In(pacific).Format("January 2"))
	}
	n := m.Snow["fit"].(map[string]any)["n"].(float64)
	return say("snow", computed, srcSnotel, "Snow depth is fitted by height to the readings of %.0f mountain stations.", n)
}

func (r *records) riverFact() (fact, error) {
	// Benham Falls first, the gauge the scene's readout names
	ids := owrdGauges()
	slices.SortStableFunc(ids, func(a, b string) int {
		return boolInt(b == "14064500") - boolInt(a == "14064500")
	})
	for _, id := range ids {
		if r.flow[id] == nil {
			continue
		}
		// a value stands for an hour, so one from just before the span counts
		q, ok, err := flow.ParseOWRD(filterOWRD(r.flow[id], func(t time.Time) bool { return within(t, r.from.Add(-hold), r.day.At) }))
		if err != nil {
			return fact{}, err
		}
		i := slices.IndexFunc(flow.Gauges, func(g flow.Gauge) bool { return g.ID == id })
		if ok {
			return say("river", recorded, srcOWRD, "At %s the gauge %s read %.0f cubic feet of water a second.", local(q.Time), flow.Gauges[i].Name, q.CFS), nil
		}
	}
	return say("river", unknown, none, "River flow: no record here yet."), nil
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
