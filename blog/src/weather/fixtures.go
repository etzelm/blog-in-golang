package weather

import (
	"context"
	"embed"
	"encoding/binary"
	"encoding/json"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/fires"
	"github.com/etzelm/blog-in-golang/src/weather/goes"
	"github.com/etzelm/blog-in-golang/src/weather/smoke"
	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

// Recorded upstream responses (trimmed copies of real api.weather.gov
// answers from 2026-12-27 00:35Z), parsed by the same strict parsers as live
// data. Each fixture state starts from them and changes only what the
// state is about. Used by e2e (WEATHER=fixture:<name> or fixtures) and tests;
// never shown as real weather: the snapshot status is "fixture", the readout
// says so, and every timestamp is the recorded one (nothing is shifted to
// look current).
//
// Snow: the SNODAS depth box of 2026-12-26 05Z (cut from the depth member
// read with range requests on 2026-12-27, int16 big-endian) and the SNOTEL
// answer for 10:00 to 16:00 PST that day, both before the recorded moment.
// Smoke: the HMS smoke file of 2026-12-27 17:29 UTC (no smoke near Oregon
// that day; it is after the recorded moment, so its polygons are dropped as
// future and only show that a real file parses to "none").
//
//go:embed fixtures/*.json fixtures/*.bin fixtures/*.kml fixtures/*.tsv fixtures/*.csv fixtures/*.png
var fixtureFS embed.FS

// fixtureStates are the recorded states. The snow-* states are clear
// weather with one snow case each: snow-deep (deep winter: snow down to
// Bend), snow-thin (an early-season dusting),
// snow-none (bare ground), snow-snotel (SNODAS missing: the station fit),
// snow-missing (both missing: the fixed snow line). The weather states carry
// the recorded snow. The smoke-* states are clear weather with one smoke
// case each: smoke-none (the recorded HMS file), smoke-light (a light
// polygon over the whole box), smoke-heavy (heavy over Bend inside medium
// and light), smoke-missing (no HMS file); they carry the recorded snow.
// The weather and snow states carry no smoke data. The goes-* states carry a
// satellite image as well: goes-high (the recorded GIBS image of
// 2026-12-28 04:40Z, high cloud over stations reporting clear), goes-patchy
// (made up: cloud over the west half only, stations clear), goes-deck (made
// up: a station overcast that the image also shows) and goes-blind (the same
// overcast with an image that shows nothing, so it is not used).
// Fires: fires is clear weather on bare ground with the NASA FIRMS archive
// detections over the box for the 24 hours to 2024-09-10 22:00 UTC (a real
// Central Oregon fire day; the snapshot carries that moment as fires.asOf);
// fires-none is the NOAA-20 24 hour file of 2026-12-27, which has nothing
// over the box. No other state carries fire data.
var fixtureStates = []string{"clear", "rain", "overcast", "unavailable", "snow-deep", "snow-thin", "snow-none", "snow-snotel", "snow-missing", "smoke-none", "smoke-light", "smoke-heavy", "smoke-missing", "inversion", "inversion-haze", "water-open", "water-frozen", "fires", "fires-none", "goes-high", "goes-patchy", "goes-deck", "goes-blind"}

// auroraStates are the northern lights states (fixtureaurora.go). They are
// kept apart because their moment is a night in May 2024, without snow or
// smoke data.
var auroraStates = []string{"aurora-storm", "aurora-cloudy", "aurora-quiet"}

type fixture struct {
	name string
	obs  map[string]*Obs
	grid *Grid
	// recorded snow
	snodas *snow.Box
	snotel []snow.Reading
	// SNOTEL air temperatures, and for the inversion states the station
	// values of the recorded inversion
	temps []snow.Temp
	inv   map[string]*Obs
	// the moment the fixture describes: 12 minutes after the recorded KBDN
	// observation; snapshots of a fixture are built at this time
	at time.Time
}

func loadRecorded() (map[string]*Obs, *Grid, error) {
	obs := map[string]*Obs{}
	for _, st := range Stations {
		b, err := fixtureFS.ReadFile("fixtures/obs-" + st.ID + ".json")
		if err != nil {
			return nil, nil, err
		}
		o, err := parseObs(b)
		if err != nil {
			return nil, nil, err
		}
		obs[st.ID] = o
	}
	b, err := fixtureFS.ReadFile("fixtures/grid-PDT-35-41.json")
	if err != nil {
		return nil, nil, err
	}
	g, err := parseGrid(b)
	if err != nil {
		return nil, nil, err
	}
	return obs, g, nil
}

func loadRecordedSnow() (*snow.Box, []snow.Reading, error) {
	b, err := fixtureFS.ReadFile("fixtures/snodas-1036-box-20261226.bin")
	if err != nil {
		return nil, nil, err
	}
	if len(b) != snow.BoxRows*snow.BoxCols*2 {
		return nil, nil, errFixture
	}
	box := snow.NewBox(time.Date(2026, 12, 26, 5, 0, 0, 0, time.UTC))
	for i := range box.MM {
		box.MM[i] = int16(binary.BigEndian.Uint16(b[i*2:]))
	}
	j, err := fixtureFS.ReadFile("fixtures/snotel-20261226.json")
	if err != nil {
		return nil, nil, err
	}
	rs, err := snow.ParseSnotel(j, time.Time{})
	if err != nil {
		return nil, nil, err
	}
	return box, rs, nil
}

func fixtureProvider(name string) (provider, error) {
	if !slices.Contains(fixtureStates, name) && !slices.Contains(auroraStates, name) {
		return nil, errFixture
	}
	obs, g, err := loadRecorded()
	if err != nil {
		return nil, err
	}
	box, rs, err := loadRecordedSnow()
	if err != nil {
		return nil, err
	}
	file, ok := inversionFiles[name]
	if !ok {
		file = normalTemps
	}
	inv, temps, err := loadInversion(file)
	if err != nil {
		return nil, err
	}
	at := obs["KBDN"].Time.Add(12 * time.Minute)
	if inv != nil {
		for i := range temps {
			temps[i].Time = at.Add(-time.Hour)
		}
	}
	f := &fixture{name: name, obs: obs, grid: g, snodas: box, snotel: rs, temps: temps, inv: inv, at: at}
	if strings.HasPrefix(name, "aurora-") {
		f.at = stormAt
	}
	return f, nil
}

// fixtureSnow sets the snow inputs of a state.
func (f *fixture) fixtureSnow(in *Inputs) {
	in.SnotelTemps = append([]snow.Temp{}, f.temps...)
	box := *f.snodas
	box.MM = append([]int16{}, f.snodas.MM...)
	rs := append([]snow.Reading{}, f.snotel...)
	scale := func(k, add float64) {
		for i, v := range box.MM {
			if v >= 0 {
				box.MM[i] = int16(min(9000, float64(v)*k+add))
			}
		}
		for i := range rs {
			rs[i].MM = int(float64(rs[i].MM)*k + add)
		}
	}
	switch f.name {
	case "fires":
		scale(0, 0) // a September day
	case "snow-deep":
		// deep winter: the recorded pattern doubled, plus 20 cm everywhere
		scale(2, 200)
	case "snow-thin":
		// an early-season dusting: the recorded pattern at 6 %
		scale(0.06, 0)
	case "snow-none":
		scale(0, 0)
	case "snow-snotel":
		in.Snotel = rs
		return
	case "snow-missing", "unavailable":
		return
	}
	in.Snodas, in.Snotel = &box, rs
}

func f64(v float64) *float64 { return &v }

func (f *fixture) gather(_ context.Context, _ time.Time) Inputs {
	in := Inputs{Obs: map[string]*Obs{}, ObsStale: map[string]bool{}, Stale: map[string]bool{}}
	if strings.HasPrefix(f.name, "aurora-") {
		return f.gatherStorm()
	}
	f.fixtureSnow(&in)
	in.Smoke = f.fixtureSmoke()
	in.Sat = f.fixtureSatellite()
	in.Fires, in.FiresAsOf = f.fixtureFires()
	f.fixtureWater(&in)
	if f.name == "unavailable" {
		return in
	}
	now := f.at
	for id, o := range f.obs {
		c := *o
		c.Clouds = append([]CloudLayer{}, o.Clouds...)
		c.Present = append([]Present{}, o.Present...)
		in.Obs[id] = &c
	}
	g := *f.grid
	g.Layers = map[string][]GridVal{}
	for k, vs := range f.grid.Layers {
		g.Layers[k] = append([]GridVal{}, vs...)
	}
	g.Weather = nil
	in.Grid = &g
	radar := &RadarGrid{Product: productRAL, Time: now.Add(-4 * time.Minute), Rows: BoxRows, Cols: BoxCols, North: BoxNorth, West: BoxWest, Step: BoxStep, Cells: make([]byte, BoxRows*BoxCols)}
	flags := &RadarGrid{Product: productPF, Time: radar.Time, Rows: BoxRows, Cols: BoxCols, North: BoxNorth, West: BoxWest, Step: BoxStep, Cells: make([]byte, BoxRows*BoxCols)}
	bend := in.Obs["KBDN"]
	switch f.name {
	case "clear", "snow-deep", "snow-thin", "snow-none", "snow-snotel", "snow-missing", "smoke-none", "smoke-light", "smoke-heavy", "smoke-missing", "water-open", "water-frozen", "fires", "fires-none", "goes-high", "goes-patchy":
		bend.Text = "Clear"
		bend.Clouds = []CloudLayer{{Amount: "CLR"}}
		bend.CloudsRep = true
		setLayer(&g, "skyCover", 5)
	case "rain":
		// Rain in Bend, snow on the peaks: a band of echo across the scene,
		// 3 C at Bend, snow level 1,600 m.
		bend.Text = "Light Rain"
		bend.TempC, bend.DewC = f64(3), f64(2)
		bend.Clouds = []CloudLayer{{Amount: "BKN", BaseM: f64(900)}, {Amount: "OVC", BaseM: f64(1500)}}
		bend.Present = []Present{{Intensity: "light", Weather: "rain", Raw: "-RA"}}
		bend.VisM = f64(8000)
		setLayer(&g, "skyCover", 100)
		setLayer(&g, "snowLevel", 1600)
		for y := 0; y < BoxRows; y++ {
			for x := 0; x < BoxCols; x++ {
				lat := BoxNorth - (float64(y)+0.5)*BoxStep
				lon := BoxWest + (float64(x)+0.5)*BoxStep
				// Two cells, over Bend and over the Sisters/Broken Top.
				d := math.Max(blob(lat, lon, 44.06, -121.31, 0.10, 32), blob(lat, lon, 44.12, -121.72, 0.14, 38))
				radar.Cells[y*BoxCols+x] = encodeDBZ(float32(d))
				if radar.Cells[y*BoxCols+x] != 0 {
					flags.Cells[y*BoxCols+x] = KindRain
					if lon < -121.55 {
						flags.Cells[y*BoxCols+x] = KindSnow
					}
				}
			}
		}
	case "overcast", "goes-deck", "goes-blind":
		// A deck at 1,500 m above Bend (2,555 m above sea level): below the
		// Sisters (about 3,060 to 3,160 m) and Broken Top (2,790 m).
		bend.Text = "Overcast"
		bend.Clouds = []CloudLayer{{Amount: "OVC", BaseM: f64(1500)}}
		bend.Present = nil
		setLayer(&g, "skyCover", 100)
	}
	if f.name == "goes-high" || f.name == "goes-patchy" {
		// every station reports clear, not only Bend
		for _, o := range in.Obs {
			o.Clouds, o.CloudsRep = []CloudLayer{{Amount: "CLR"}}, true
		}
	}
	if f.inv != nil {
		f.invert(in.Obs)
		setLayer(&g, "skyCover", 5)
	}
	in.Radar, in.Flags = radar, flags
	return in
}

// blob is a smooth reflectivity cell: peak dBZ at the centre, falling to
// below 5 dBZ at radius r (degrees).
func blob(lat, lon, clat, clon, r, peak float64) float64 {
	d := math.Hypot((lat-clat)/r, (lon-clon)/(r*1.4))
	return peak * math.Exp(-d*d*2)
}

func setLayer(g *Grid, name string, v float64) {
	from := g.Update.Add(-6 * time.Hour)
	g.Layers[name] = []GridVal{{From: from, To: from.Add(48 * time.Hour), Value: v}}
}

// fixtureSmoke is the smoke input of a state: nil (no file) or the polygons.
func (f *fixture) fixtureSmoke() *[]smoke.Polygon {
	end := f.at.Add(-50 * time.Minute)
	rect := func(d int, s, n, w, e float64) smoke.Polygon {
		return smoke.Polygon{Density: d, Start: end.Add(-3 * time.Hour), End: end, Outer: [][2]float64{{w, s}, {e, s}, {e, n}, {w, n}}}
	}
	var ps []smoke.Polygon
	switch f.name {
	case "smoke-none":
		b, err := fixtureFS.ReadFile("fixtures/hms-smoke-20261227.kml")
		if err != nil {
			return nil
		}
		near, err := decodeHMS(b)
		if err != nil || json.Unmarshal(near, &ps) != nil {
			return nil
		}
	case "smoke-light":
		ps = []smoke.Polygon{rect(smoke.Light, 42.9, 45.6, -123.6, -119.8)}
	case "smoke-heavy":
		ps = []smoke.Polygon{
			rect(smoke.Light, 42.5, 46.0, -124.0, -119.0),
			rect(smoke.Medium, 43.6, 44.6, -122.6, -120.6),
			rect(smoke.Heavy, 43.85, 44.25, -121.6, -121.0),
		}
	default:
		return nil
	}
	return &ps
}

// fixtureSatellite is the image of a goes-* state, taken 25 minutes before
// the recorded moment; nil for every other state.
func (f *fixture) fixtureSatellite() *SatFrame {
	made := func(cold func(x, y int) bool) []byte {
		bt := make([]byte, goes.Cells)
		for i := range bt {
			bt[i] = goes.Offset + 5 // about the ground: clear
			if cold(i%goes.Cols, i/goes.Cols) {
				bt[i] = goes.Offset - 30
			}
		}
		return bt
	}
	var bt []byte
	switch f.name {
	case "goes-high":
		b, err := fixtureFS.ReadFile("fixtures/goes-band13-20261228.png")
		if err != nil {
			return nil
		}
		if bt, err = goes.DecodeImage(b); err != nil {
			return nil
		}
	case "goes-patchy":
		bt = made(func(x, y int) bool { return x+(y%9) < goes.Cols/2 })
	case "goes-deck":
		bt = made(func(x, y int) bool { return (x/9+y/7)%3 != 0 })
	case "goes-blind":
		bt = made(func(int, int) bool { return false })
	default:
		return nil
	}
	return &SatFrame{Time: f.at.Add(-25 * time.Minute), BT: bt}
}

// fixtureFires is the fire input of a state: nil, or recorded detections and
// the moment they are recorded for.
func (f *fixture) fixtureFires() (*[]fires.Detection, time.Time) {
	var files []string
	var asOf time.Time
	switch f.name {
	case "fires":
		files, asOf = []string{"firms-viirs-20240910.csv", "firms-modis-20240910.csv"}, time.Date(2024, 9, 10, 22, 0, 0, 0, time.UTC)
	case "fires-none":
		files = []string{"firms-noaa20-20261227.csv"}
	default:
		return nil, asOf
	}
	all := []fires.Detection{}
	for _, name := range files {
		b, err := fixtureFS.ReadFile("fixtures/" + name)
		if err != nil {
			return nil, asOf
		}
		ds, err := fires.Parse(b, inFireBox)
		if err != nil {
			return nil, asOf
		}
		all = append(all, ds...)
	}
	return &all, asOf
}

// Inversion states: clear weather with the station values and SNOTEL air
// temperatures of a recorded inversion (stations from the Iowa Environmental
// Mesonet ASOS archive, SNOTEL from AWDB, read 2026-12-27), moved to the
// fixture's moment like every other state's changes. "inversion" is basin fog
// on 2026-12-20 18:55Z, "inversion-haze" a dry inversion on 2026-11-09
// 15:56Z. Every other state carries the SNOTEL temperatures of its own
// recorded hour (2026-12-26 16:00 PST), a normal profile.
var inversionFiles = map[string]string{"inversion": "fixtures/inversion-20261220.json", "inversion-haze": "fixtures/inversion-20261109.json"}

const normalTemps = "fixtures/inversion-none-20261226.json"

// loadInversion reads a recorded file: station observations in our compact
// form (none in the normal file) and the AWDB answer as received.
func loadInversion(file string) (map[string]*Obs, []snow.Temp, error) {
	b, err := fixtureFS.ReadFile(file)
	if err != nil {
		return nil, nil, err
	}
	var doc struct {
		Obs    map[string]*Obs `json:"obs"`
		Snotel json.RawMessage `json:"snotel"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		return nil, nil, err
	}
	temps, err := snow.ParseSnotelTemps(doc.Snotel)
	return doc.Obs, temps, err
}

// invert gives the stations the recorded inversion's values; a station the
// record lacks is left out.
func (f *fixture) invert(obs map[string]*Obs) {
	for id, o := range obs {
		r := f.inv[id]
		if r == nil {
			delete(obs, id)
			continue
		}
		o.Text, o.TempC, o.DewC, o.VisM = "", r.TempC, r.DewC, r.VisM
		o.Clouds, o.Present, o.CloudsRep = r.Clouds, r.Present, true
		o.WindKmh, o.WindDir, o.GustKmh = f64(0), nil, nil
	}
}
