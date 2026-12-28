package weather

import (
	"context"
	"encoding/json"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/aurora"
)

// Northern lights from NOAA SWPC. Nearly always there are none to see from
// Bend, so only the small Kp file is asked for; the 0.9 MB OVATION grid is
// asked for only while Kp says a storm strong enough is under way. The rule,
// terms and limits: DATA-SOURCES.md. The switch is WEATHER_AURORA
// (service.go): "swpc" (default) or "off".

const (
	hostSWPC   = "services.swpc.noaa.gov"
	urlKp      = "https://" + hostSWPC + "/products/noaa-planetary-k-index-forecast.json"
	urlOvation = "https://" + hostSWPC + "/json/ovation_aurora_latest.json"
)

// Both files are rewritten every few minutes; we ask at most every 15.
var (
	srcKp = &upstream.Source{
		Name: "swpc-kp", Hosts: []string{hostSWPC},
		MinInterval:   15 * time.Minute,
		MaxStale:      3 * time.Hour, // one Kp window
		Timeout:       10 * time.Second,
		MaxBytes:      256 << 10, // about 7 KB
		HourlyCeiling: 5,
		Accept:        "application/json",
		Decode:        decodeKp,
	}
	srcOvation = &upstream.Source{
		Name: "swpc-ovation", Hosts: []string{hostSWPC},
		MinInterval:   15 * time.Minute,
		MaxStale:      time.Hour, // a 30 to 90 minute forecast
		Timeout:       15 * time.Second,
		MaxBytes:      4 << 20, // about 0.9 MB
		HourlyCeiling: 5,
		Accept:        "application/json",
		Decode:        decodeOvation,
	}
)

// maxOvationAge is how old the model run may be and still count.
const maxOvationAge = 90 * time.Minute

func decodeKp(body []byte) ([]byte, error) {
	rows, err := aurora.ParseKp(body)
	if err != nil {
		return nil, err
	}
	return json.Marshal(rows)
}

func decodeOvation(body []byte) ([]byte, error) {
	o, err := aurora.ParseOvation(body)
	if err != nil {
		return nil, err
	}
	return json.Marshal(o)
}

// AuroraInput is the SWPC data at one moment.
type AuroraInput struct {
	Kp   []aurora.KpRow
	Oval *aurora.Oval // only fetched while Kp reaches the threshold
}

func stormNow(rows []aurora.KpRow, now time.Time) bool {
	r, ok := aurora.At(rows, now)
	return ok && r.Kp >= aurora.MinKp
}

func (p liveProvider) gatherAurora(ctx context.Context, now time.Time, in *Inputs) {
	if !p.aurora {
		return
	}
	r, err := p.c.Get(ctx, srcKp, "forecast", urlKp)
	if err != nil {
		return
	}
	a := &AuroraInput{}
	if json.Unmarshal(r.Body, &a.Kp) != nil {
		return
	}
	in.Aurora, in.Stale["swpc-kp"] = a, r.Stale
	if !stormNow(a.Kp, now) {
		return
	}
	r, err = p.c.Get(ctx, srcOvation, "latest", urlOvation)
	if err != nil {
		return
	}
	var o aurora.Oval
	if json.Unmarshal(r.Body, &o) == nil {
		a.Oval, in.Stale["swpc-ovation"] = &o, r.Stale
	}
}

// AuroraOut is the northern lights in the snapshot. Visible is false unless
// both the Kp threshold and the OVATION view line say so.
type AuroraOut struct {
	Source      string     `json:"source"` // swpc
	Kp          float64    `json:"kp"`
	Visible     bool       `json:"visible"`
	Probability int        `json:"probability,omitempty"` // OVATION percent inside the view line
	EdgeLat     int        `json:"edgeLat,omitempty"`     // southernmost latitude with aurora
	Time        *time.Time `json:"time,omitempty"`        // OVATION forecast time
	Stale       bool       `json:"stale"`
	Credit      string     `json:"credit"`
}

const creditSWPC = "Northern lights: NOAA Space Weather Prediction Center planetary K index and OVATION aurora forecast (public domain)."

// auroraFrom: nil with no Kp for this moment (nothing is claimed either way).
func auroraFrom(in Inputs, now time.Time) *AuroraOut {
	if in.Aurora == nil {
		return nil
	}
	r, ok := aurora.At(in.Aurora.Kp, now)
	if !ok {
		return nil
	}
	out := &AuroraOut{Source: "swpc", Kp: r.Kp, Stale: in.Stale["swpc-kp"], Credit: creditSWPC}
	o := in.Aurora.Oval
	if r.Kp < aurora.MinKp || o == nil || now.Sub(o.Observed) > maxOvationAge || o.Observed.After(now.Add(maxFuture)) {
		return out
	}
	if p, edge, ok := o.View(); ok {
		t := o.Forecast
		out.Visible, out.Probability, out.EdgeLat, out.Time = true, p, edge, &t
		out.Stale = out.Stale || in.Stale["swpc-ovation"]
	}
	return out
}
