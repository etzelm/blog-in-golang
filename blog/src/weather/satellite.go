package weather

import (
	"context"
	"fmt"
	"math"
	"slices"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/goes"
)

// Where the clouds are: GOES-18 infrared imagery of the box from NASA GIBS
// (no key; terms in DATA-SOURCES.md). How high they are: the station
// ceilings we already fetch, else an estimate from the cloud top
// temperature. The switch is WEATHER_GOES (service.go).

const (
	hostGIBS  = "gibs.earthdata.nasa.gov"
	gibsLayer = "GOES-West_ABI_Band13_Clean_Infrared"
	// one image, cut to the box by the server
	urlGOESImage = "https://" + hostGIBS + "/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&CRS=EPSG:4326&STYLES=&FORMAT=image/png&LAYERS=" + gibsLayer + "&BBOX=43.70,-122.40,44.45,-120.95&WIDTH=73&HEIGHT=38&TIME=%s"
)

// GIBS adds an image every 10 minutes and finishes it about half an hour
// after the satellite saw it, so it is never asked for more often than that.
var srcGOES = &upstream.Source{
	Name: "goes-image", Hosts: []string{hostGIBS},
	MinInterval:   10 * time.Minute,
	MaxStale:      maxSatAge,
	Timeout:       15 * time.Second,
	MaxBytes:      64 << 10, // the box is about 5 KB
	HourlyCeiling: 7,        // 6 at the floor, plus one for timing
	Accept:        "image/png",
	Decode:        goes.DecodeImage,
}

const (
	// The image asked for is this old, rounded down to a 10-minute step. A
	// newer one is often listed but still served blank (seen 2026-12-27), and
	// a blank answer is refused (the stored image stays).
	satLag = 40 * time.Minute
	// an image older than this is not where the clouds are now
	maxSatAge = 75 * time.Minute
	// an automated ceilometer reports cloud below this height above ground
	// (asosCeilometerM); a station's cloud must show up in this share of its
	// reported cover in the pixels around it, or the infrared is missing it
	satBlindShare = 0.5
	satBlindCells = 5 // about 10 km each way
	satTopM       = 12000.0
)

// SatFrame is one image of the box: brightness temperature bytes and when
// the satellite saw them.
type SatFrame struct {
	Time time.Time
	BT   []byte
}

func (p liveProvider) gatherSatellite(ctx context.Context, now time.Time, in *Inputs) {
	if !p.goes {
		return
	}
	at := now.UTC().Add(-satLag).Truncate(10 * time.Minute).Format(time.RFC3339)
	r, err := p.c.GetVersion(ctx, srcGOES, "box", fmt.Sprintf(urlGOESImage, at), at)
	if err != nil {
		return
	}
	// rate limited or failing: the stored image, under its own time
	got, err := time.Parse(time.RFC3339, r.Version)
	if err != nil {
		return
	}
	in.Sat, in.Stale["goes"] = &SatFrame{Time: got, BT: r.Body}, r.Version != at
}

// SatOut is the satellite's view of the clouds in the snapshot. Cover is nil
// when the image must not be used (Used false), with the reason in Note.
type SatOut struct {
	Source string    `json:"source"` // goes-18
	Time   time.Time `json:"time"`
	Rows   int       `json:"rows"`
	Cols   int       `json:"cols"`
	North  float64   `json:"north"`
	West   float64   `json:"west"`
	South  float64   `json:"south"`
	East   float64   `json:"east"`
	Cover  []byte    `json:"cover,omitempty"` // base64 in JSON; 0..255, north row first
	Mean   float64   `json:"mean"`
	Used   bool      `json:"used"`
	BaseM  *float64  `json:"baseM,omitempty"`   // above sea level
	Base   string    `json:"baseSrc,omitempty"` // station id, or "estimate"
	Note   string    `json:"note,omitempty"`
	Stale  bool      `json:"stale"`
	Credit string    `json:"credit"`
}

const creditGOES = "Satellite: NOAA GOES-18 infrared imagery, from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS)."

// lowCloud reports the cover and lowest base (metres above sea level) of a
// station's layers of at least scattered cloud; few clouds are too small
// for the satellite's pixels to say anything.
func lowCloud(o *Obs, st Station) (cover float64, base *float64) {
	for _, c := range o.Clouds {
		f := coverFor[c.Amount]
		if f < coverFor["SCT"] || c.BaseM == nil || *c.BaseM >= asosCeilometerM {
			continue
		}
		cover = math.Max(cover, f)
		if b := st.ElevM + *c.BaseM; base == nil || b < *base {
			base = &b
		}
	}
	return cover, base
}

func satelliteFrom(in Inputs, now time.Time) *SatOut {
	f := in.Sat
	if f == nil || now.Sub(f.Time) > maxSatAge || f.Time.After(now.Add(maxFutureRadar)) {
		return nil
	}
	// the air at sea level from each current station, and what each reports
	var sea, highest []float64
	var stations []Station
	var obs []*Obs
	clearBelow := false
	for _, st := range Stations {
		o := in.Obs[st.ID]
		if o == nil || now.Sub(o.Time) > 2*time.Hour || o.Time.After(now.Add(maxFuture)) {
			continue
		}
		stations, obs = append(stations, st), append(obs, o)
		highest = append(highest, st.ElevM)
		if o.TempC != nil {
			sea = append(sea, *o.TempC+goes.Lapse*st.ElevM)
		}
		clearBelow = clearBelow || (o.CloudsRep && o.Auto)
	}
	if len(sea) == 0 {
		return nil // nothing to compare the image with
	}
	slices.Sort(sea)
	seaC := (sea[(len(sea)-1)/2] + sea[len(sea)/2]) / 2
	cl, err := goes.Classify(f.BT, seaC)
	if err != nil {
		return nil
	}
	out := &SatOut{Source: "goes-18", Time: f.Time.UTC(), Rows: goes.Rows, Cols: goes.Cols, North: goes.North, West: goes.West, South: goes.South, East: goes.East,
		Mean: math.Round(cl.Mean*1000) / 1000, Stale: in.Stale["goes"], Credit: creditGOES}
	var base *float64
	src := ""
	for i, st := range stations {
		cover, b := lowCloud(obs[i], st)
		if b == nil {
			continue
		}
		seen, ok := goes.Around(cl.Cover, st.Lat, st.Lon, satBlindCells)
		if ok && seen < satBlindShare*cover {
			out.Note = fmt.Sprintf("low cloud reported at %s does not show in infrared", st.ID)
			return out
		}
		if base == nil { // stations are in priority order, Bend first
			base, src = b, st.ID
		}
	}
	if base == nil && cl.TopM != nil {
		// No station sees a layer: put the sheet where the air is as cold as
		// the cloud. Thin high cloud reads warmer than it is, so this is low.
		h := *cl.TopM
		floor := slices.Max(append(highest, 0)) + 300
		if clearBelow {
			// automated stations saw nothing below 12,000 ft above ground
			floor = slices.Min(highest) + asosCeilometerM
		}
		h = math.Round(math.Min(satTopM, math.Max(floor, h)))
		base, src = &h, "estimate"
	}
	out.Used, out.Cover, out.BaseM, out.Base = true, cl.Cover, base, src
	return out
}
