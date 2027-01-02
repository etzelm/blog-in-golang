package weather

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/flow"
	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

// Living water: river discharge at the gauges on our river lines (OWRD and
// USGS) and the season's daily air temperature at the SNOTEL sites, from
// which the browser estimates lake ice. Terms and limits: DATA-SOURCES.md.

const (
	hostOWRD = "apps.wrd.state.or.us"
	hostUSGS = "api.waterdata.usgs.gov"
	// one station per call, whole days, station standard time
	urlOWRD = "https://" + hostOWRD + "/apps/sw/hydro_near_real_time/hydro_download.aspx?station_nbr=%s&start_date=%s&end_date=%s&dataset=Instantaneous_Flow&format=tsv&units="
	// every USGS gauge in one call, latest value only
	urlUSGS = "https://" + hostUSGS + "/ogcapi/v1/collections/latest-continuous/items?f=json&monitoring_location_id=%s&parameter_code=00060&skipGeometry=true&properties=monitoring_location_id,time,value,unit_of_measure,qualifier"
	// daily mean air temperature since 1 October, all sites in one call
	urlTemps = "https://" + hostAWDB + "/awdbRestApi/services/v1/data?stationTriplets=%s&elements=TAVG&duration=DAILY&beginDate=%s&endDate=%s"
)

var (
	// OWRD gauges send about hourly: one call per gauge per hour.
	srcOWRD = &upstream.Source{
		Name: "owrd-flow", Hosts: []string{hostOWRD},
		MinInterval: time.Hour,
		MaxStale:    12 * time.Hour,
		Timeout:     10 * time.Second, MaxBytes: 256 << 10,
		HourlyCeiling: 2,
		Decode:        decodeOWRD,
	}
	// The USGS API allows keyless use with an unpublished hourly limit;
	// one call for all its gauges, at most twice an hour.
	srcUSGS = &upstream.Source{
		Name: "usgs-flow", Hosts: []string{hostUSGS},
		MinInterval: 30 * time.Minute,
		MaxStale:    12 * time.Hour,
		Timeout:     10 * time.Second, MaxBytes: 256 << 10,
		HourlyCeiling: 2,
		Accept:        "application/geo+json",
		Decode:        decodeUSGS,
	}
	// A daily value changes once a day.
	srcTemps = &upstream.Source{
		Name: "snotel-temp", Hosts: []string{hostAWDB},
		MinInterval: 6 * time.Hour,
		MaxStale:    96 * time.Hour,
		Timeout:     20 * time.Second, MaxBytes: 2 << 20,
		HourlyCeiling: 1,
		Accept:        "application/json",
		Decode:        decodeTemps,
	}
)

func decodeOWRD(body []byte) ([]byte, error) {
	r, ok, err := flow.ParseOWRD(body)
	if err != nil {
		return nil, err
	}
	if !ok {
		r = flow.Reading{}
	}
	return json.Marshal(r)
}

func decodeUSGS(body []byte) ([]byte, error) {
	rs, err := flow.ParseUSGS(body)
	if err != nil {
		return nil, err
	}
	return json.Marshal(rs)
}

func decodeTemps(body []byte) ([]byte, error) {
	s, err := flow.ParseTemps(body)
	if err != nil {
		return nil, err
	}
	return json.Marshal(s)
}

func owrdURL(id string, now time.Time) string {
	d := now.In(flow.PST)
	return OWRDURL(id, d.AddDate(0, 0, -2), d.AddDate(0, 0, 1))
}

func usgsURL() string {
	return fmt.Sprintf(urlUSGS, "USGS-"+strings.Join(flow.IDs(flow.USGS), ",USGS-"))
}

// tempsURL asks for whole days only: the season up to yesterday.
func tempsURL(now time.Time) string {
	end := now.In(flow.PST).AddDate(0, 0, -1)
	return fmt.Sprintf(urlTemps, snow.Triplets(), flow.SeasonStart(end).Format("2006-01-02"), end.Format("2006-01-02"))
}

// GaugeReading is a gauge's latest value and whether the fetch layer served
// it past its refresh time.
type GaugeReading struct {
	flow.Reading
	Stale bool
}

// gatherWater does nothing for the parts that are off (WEATHER_FLOW,
// WEATHER_ICE, test providers).
func (p liveProvider) gatherWater(ctx context.Context, now time.Time, in *Inputs) {
	var mu sync.Mutex
	var wg sync.WaitGroup
	add := func(r flow.Reading, stale bool) {
		mu.Lock()
		defer mu.Unlock()
		in.Flow = append(in.Flow, GaugeReading{r, stale})
	}
	if p.flow {
		for _, id := range flow.IDs(flow.OWRD) {
			wg.Add(1)
			go func() {
				defer wg.Done()
				res, err := p.c.Get(ctx, srcOWRD, id, owrdURL(id, now))
				if err != nil {
					return
				}
				var r flow.Reading
				// the answer must be for the gauge that was asked
				if json.Unmarshal(res.Body, &r) == nil && r.ID == id {
					add(r, res.Stale)
				}
			}()
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := p.c.Get(ctx, srcUSGS, "box", usgsURL())
			if err != nil {
				return
			}
			var rs []flow.Reading
			if json.Unmarshal(res.Body, &rs) == nil {
				for _, r := range rs {
					add(r, res.Stale)
				}
			}
		}()
	}
	if p.ice {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := p.c.Get(ctx, srcTemps, "season", tempsURL(now))
			if err != nil {
				return
			}
			var s flow.Series
			if json.Unmarshal(res.Body, &s) == nil {
				mu.Lock()
				defer mu.Unlock()
				in.Temps, in.Stale["snotel-temp"] = &s, res.Stale
			}
		}()
	}
	wg.Wait()
}

// FlowOut is river discharge in the snapshot.
type FlowOut struct {
	Gauges []GaugeOut `json:"gauges"`
	Credit string     `json:"credit"`
}

// GaugeOut is one gauge: its value, the month's median and the value's
// percentile in the month's range of daily means.
type GaugeOut struct {
	ID     string    `json:"id"`
	Agency string    `json:"agency"`
	Name   string    `json:"name"`
	River  string    `json:"river"`
	Lat    float64   `json:"lat"`
	Lon    float64   `json:"lon"`
	CFS    float64   `json:"cfs"`
	Median float64   `json:"median"`
	Pct    int       `json:"pct"`
	Time   time.Time `json:"time"`
	Stale  bool      `json:"stale"`
}

// LakeTempOut is the temperature record the ice model runs on.
type LakeTempOut struct {
	flow.Series
	// mean depths of the lakes we know (flow.Depths)
	Depths map[string]float64 `json:"depths"`
	Stale  bool               `json:"stale"`
	Credit string             `json:"credit"`
}

const (
	creditFlow  = "River flow: Oregon Water Resources Department and U.S. Geological Survey gauges, provisional data."
	creditTemps = "Lake ice: a degree-day estimate from USDA NRCS SNOTEL daily air temperatures (provisional), not an observation of the ice."
	// an older gauge value is not "now"
	maxFlowAge = 12 * time.Hour
	// the record must reach this close to today
	maxTempsAge = 5 * 24 * time.Hour
)

func flowFrom(in Inputs, now time.Time) *FlowOut {
	by := map[string]GaugeReading{}
	for _, r := range in.Flow {
		by[r.ID] = r
	}
	out := &FlowOut{Gauges: []GaugeOut{}, Credit: creditFlow}
	for _, g := range flow.Gauges {
		r, ok := by[g.ID]
		n, known := flow.Norms[g.ID]
		if !ok || !known || now.Sub(r.Time) > maxFlowAge || r.Time.After(now.Add(maxFuture)) {
			continue
		}
		m := n.Months[r.Time.In(flow.PST).Month()-1]
		out.Gauges = append(out.Gauges, GaugeOut{ID: g.ID, Agency: g.Agency, Name: g.Name, River: g.River, Lat: g.Lat, Lon: g.Lon,
			CFS: r.CFS, Median: m[2], Pct: int(math.Round(flow.Rank(m, r.CFS))), Time: r.Time, Stale: r.Stale})
	}
	if len(out.Gauges) == 0 {
		return nil
	}
	return out
}

func lakeTempFrom(in Inputs, now time.Time) *LakeTempOut {
	s := in.Temps
	if s == nil {
		return nil
	}
	from, err := time.Parse("2006-01-02", s.From)
	if err != nil || len(s.C) == 0 {
		return nil
	}
	// the last day's date must be in this water year and recent
	last := from.AddDate(0, 0, len(s.C)-1)
	today := now.In(flow.PST)
	if !flow.SeasonStart(today.AddDate(0, 0, -1)).Equal(from) || today.Sub(last) > maxTempsAge || last.After(today) {
		return nil
	}
	return &LakeTempOut{Series: *s, Depths: flow.DepthsByLake(), Stale: in.Stale["snotel-temp"], Credit: creditTemps}
}
