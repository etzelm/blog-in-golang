package weather

import (
	"context"
	"encoding/json"
	"math"
	"slices"
	"sync"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/fires"
)

// Active fires: the public NASA FIRMS 24 hour CSV files (no key, no login;
// the FIRMS area API needs a MAP_KEY and is not used). Terms and limits:
// DATA-SOURCES.md. WEATHER_FIRES=off turns the source off.

const (
	hostFIRMS = "firms.modaps.eosdis.nasa.gov"
)

// one file per satellite (MODIS Terra and Aqua share one)
var firmsFiles = []struct{ key, url string }{
	{"noaa20", "https://" + hostFIRMS + "/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_USA_contiguous_and_Hawaii_24h.csv"},
	{"noaa21", "https://" + hostFIRMS + "/data/active_fire/noaa-21-viirs-c2/csv/J2_VIIRS_C2_USA_contiguous_and_Hawaii_24h.csv"},
	{"snpp", "https://" + hostFIRMS + "/data/active_fire/suomi-npp-viirs-c2/csv/SUOMI_VIIRS_C2_USA_contiguous_and_Hawaii_24h.csv"},
	{"modis", "https://" + hostFIRMS + "/data/active_fire/modis-c6.1/csv/MODIS_C6_1_USA_contiguous_and_Hawaii_24h.csv"},
}

// The satellites pass a few times a day and near real time data arrives up
// to 3 hours later: at most every 30 minutes per file, conditionally (the
// server sends ETag and Last-Modified).
var srcFIRMS = &upstream.Source{
	Name: "firms", Hosts: []string{hostFIRMS},
	MinInterval:   30 * time.Minute,
	MaxStale:      12 * time.Hour,
	Timeout:       20 * time.Second,
	MaxBytes:      32 << 20, // the national file is a few MB in fire season
	HourlyCeiling: 2,
	Accept:        "text/csv",
	Decode:        decodeFIRMS,
}

const (
	fireWindow = 24 * time.Hour // older detections are not "active"
	maxFires   = 4000           // newest first; bounds the snapshot
	fireStep   = 10 * time.Minute
)

func inFireBox(lat, lon float64) bool {
	return lat <= smokeBox.North && lat >= smokeBox.South && lon >= smokeBox.West && lon <= smokeBox.East
}

// decodeFIRMS keeps the detections over the terrain box.
func decodeFIRMS(body []byte) ([]byte, error) {
	ds, err := fires.Parse(body, inFireBox)
	if err != nil {
		return nil, err
	}
	return json.Marshal(ds)
}

// gatherFires reads the four files. With some missing the rest is used and
// marked stale; with all missing there is no fire data.
func (p liveProvider) gatherFires(ctx context.Context, in *Inputs) {
	if !p.fires {
		return
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	all, got, stale := []fires.Detection{}, 0, false
	for _, f := range firmsFiles {
		wg.Add(1)
		go func(key, url string) {
			defer wg.Done()
			r, err := p.c.Get(ctx, srcFIRMS, key, url)
			var ds []fires.Detection
			ok := err == nil && json.Unmarshal(r.Body, &ds) == nil
			mu.Lock()
			defer mu.Unlock()
			if !ok {
				stale = true
				return
			}
			all, got, stale = append(all, ds...), got+1, stale || r.Stale
		}(f.key, f.url)
	}
	wg.Wait()
	if got > 0 {
		in.Fires, in.Stale["firms"] = &all, stale
	}
}

// FiresOut is the fire detections over the terrain box in the 24 hours
// before AsOf. Each entry of D is [lat, lon, scan km, track km, age in
// minutes at AsOf, nominal pixel in metres (375 or 1000), fire radiative
// power in MW], newest first.
type FiresOut struct {
	Source string       `json:"source"` // firms
	AsOf   time.Time    `json:"asOf"`
	D      [][7]float64 `json:"d"`
	Stale  bool         `json:"stale"`
	Credit string       `json:"credit"`
}

const creditFIRMS = "Fires: NASA FIRMS active fire detections (VIIRS 375 m, MODIS 1 km), near real time satellite data."

func firesFrom(in Inputs, now time.Time) *FiresOut {
	if in.Fires == nil {
		return nil
	}
	recorded := !in.FiresAsOf.IsZero()
	if recorded { // recorded fixture data keeps its own moment
		now = in.FiresAsOf
	}
	keep := []fires.Detection{}
	for _, d := range *in.Fires {
		if age := now.Sub(d.Time); age <= fireWindow && age >= -maxFuture && inFireBox(d.Lat, d.Lon) {
			keep = append(keep, d)
		}
	}
	slices.SortStableFunc(keep, func(a, b fires.Detection) int { return b.Time.Compare(a.Time) })
	keep = keep[:min(len(keep), maxFires)]
	// live ages are written at a moment that moves in steps of fireStep, or to
	// a newer detection, not at every build: the same fires then give the same
	// bytes and the snapshot keeps its ETag. The page adds the minutes since asOf.
	asOf := now
	if !recorded {
		asOf = now.Truncate(fireStep)
		if len(keep) > 0 && keep[0].Time.After(asOf) {
			asOf = keep[0].Time
			if asOf.After(now) {
				asOf = now
			}
		}
	}
	out := &FiresOut{Source: "firms", AsOf: asOf.UTC(), D: make([][7]float64, len(keep)), Stale: in.Stale["firms"], Credit: creditFIRMS}
	for i, d := range keep {
		out.D[i] = [7]float64{d.Lat, d.Lon, d.Scan, d.Track, max(0, math.Round(asOf.Sub(d.Time).Minutes())), float64(d.Nominal), d.FRP}
	}
	return out
}
