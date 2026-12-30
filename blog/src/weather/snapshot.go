package weather

import (
	"math"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/fires"
	"github.com/etzelm/blog-in-golang/src/weather/flow"
	"github.com/etzelm/blog-in-golang/src/weather/smoke"
	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

// maxFuture is how far ahead of our clock a provider timestamp may be
// before the record is rejected (clock skew allowance). Nothing from the
// future is ever shown.
const maxFuture = 10 * time.Minute

// maxFutureRadar is the same for radar products: a reference time is the
// moment the product describes, so it is never ahead of us by more than
// the clock skew of a minute or two.
const maxFutureRadar = 2 * time.Minute

// Inputs are the validated upstream data at one moment.
type Inputs struct {
	Obs      map[string]*Obs    // by station id
	ObsStale map[string]bool    // served stale by the fetch layer
	Grid     *Grid              //
	Radar    *RadarGrid         // ReflectivityAtLowestAltitude
	Flags    *RadarGrid         // PrecipFlag
	Stale    map[string]bool    // per source name
	Snodas   *snow.Box          // SNODAS depth over the box
	Snotel   []snow.Reading     // latest SNOTEL depth per station
	Smoke    *[]smoke.Polygon   // HMS polygons near the box; nil = no data
	Sat      *SatFrame          // GOES-18 infrared of the box
	Fires    *[]fires.Detection // FIRMS detections over the box; nil = no data
	// FiresAsOf is set by fixtures only: the recorded moment of their fires.
	FiresAsOf time.Time
	// latest SNOTEL air temperatures; nil with WEATHER_INVERSION=off
	SnotelTemps []snow.Temp
	Flow        []GaugeReading // latest river discharge per gauge
	Temps       *flow.Series   // daily air temperature since 1 October
	Aurora      *AuroraInput   // SWPC Kp and OVATION; nil = no data
}

// Snapshot is the JSON our endpoint serves. Every field says where it
// comes from; nothing is invented.
type Snapshot struct {
	V            int           `json:"v"`
	Status       string        `json:"status"` // live, partial, unavailable, fixture (recorded test data)
	Now          time.Time     `json:"now"`
	Bend         *Conditions   `json:"bend,omitempty"`
	Stations     []StationObs  `json:"stations"`
	Clouds       *Clouds       `json:"clouds,omitempty"`
	Wind         *Wind         `json:"wind,omitempty"`
	Fog          *Fog          `json:"fog,omitempty"`
	SnowLevel    *SnowLevel    `json:"snowLevel,omitempty"`
	Forecast     *Forecast     `json:"forecast,omitempty"`
	Radar        *RadarOut     `json:"radar,omitempty"`
	Snow         *SnowOut      `json:"snow,omitempty"`      // snow on the ground; see snow.go
	Smoke        *SmokeOut     `json:"smoke,omitempty"`     // smoke aloft; see smoke.go
	Satellite    *SatOut       `json:"satellite,omitempty"` // where the clouds are; see satellite.go
	Fires        *FiresOut     `json:"fires,omitempty"`     // active fires; see fires.go
	Flow         *FlowOut      `json:"flow,omitempty"`      // river discharge; see water.go
	LakeTemp     *LakeTempOut  `json:"lakeTemp,omitempty"`  // for the lake ice estimate
	Inversion    *InversionOut `json:"inversion,omitempty"` // valley inversion; see inversion.go
	Aurora       *AuroraOut    `json:"aurora,omitempty"`    // northern lights; see aurora.go
	PrecipSource string        `json:"precipSource"`        // radar, radar+station, station, none, unknown
	LocalPrecip  []LocalPrecip `json:"localPrecip"`
	Credit       string        `json:"credit"`
	Fixture      string        `json:"fixture,omitempty"` // set only in fixture mode
	Reason       string        `json:"reason,omitempty"`  // with status unavailable: "warming" = first snapshot not built yet
}

type Conditions struct {
	Station string    `json:"station"`
	Name    string    `json:"name"`
	Time    time.Time `json:"time"`
	Text    string    `json:"text"`
	TextSrc string    `json:"textSrc"` // provider or composed
	TempF   *int      `json:"tempF,omitempty"`
	WindMph *int      `json:"windMph,omitempty"`
	GustMph *int      `json:"gustMph,omitempty"`
	WindDir string    `json:"windDir,omitempty"` // compass point the wind blows from
	VisMi   *float64  `json:"visMi,omitempty"`
	Precip  *Precip   `json:"precip,omitempty"`
	Stale   bool      `json:"stale"`
}

type Precip struct {
	Kind      string `json:"kind"` // rain, snow, mix
	Intensity string `json:"intensity"`
}

type StationObs struct {
	ID     string       `json:"id"`
	Name   string       `json:"name"`
	Lat    float64      `json:"lat"`
	Lon    float64      `json:"lon"`
	ElevM  float64      `json:"elevM"`
	Time   time.Time    `json:"time"`
	TempC  *float64     `json:"tempC,omitempty"`
	Precip *Precip      `json:"precip,omitempty"`
	Clouds []CloudLayer `json:"clouds"`
	Stale  bool         `json:"stale"`
}

type Clouds struct {
	Source string   `json:"source"` // station id, or "forecast"
	Amount string   `json:"amount"` // FEW SCT BKN OVC VV, or "forecast"
	Cover  float64  `json:"cover"`  // 0..1
	BaseM  *float64 `json:"baseM"`  // above sea level; nil = unknown
	Note   string   `json:"note,omitempty"`
}

type Wind struct {
	Source  string  `json:"source"`
	FromDeg float64 `json:"fromDeg"`
	Kmh     float64 `json:"kmh"`
}

type Fog struct {
	Source  string  `json:"source"`
	Density float64 `json:"density"` // 0..1
}

type SnowLevel struct {
	M      float64 `json:"m"`
	Source string  `json:"source"` // forecast or estimate
}

type Forecast struct {
	Update   time.Time `json:"update"`
	SkyCover *float64  `json:"skyCover,omitempty"`
	PoP      *float64  `json:"pop,omitempty"`
	Weather  []string  `json:"weather"`
}

type RadarOut struct {
	Product  string    `json:"product"`
	Time     time.Time `json:"time"`
	Rows     int       `json:"rows"`
	Cols     int       `json:"cols"`
	North    float64   `json:"north"`
	West     float64   `json:"west"`
	Step     float64   `json:"step"`
	DBZ      []byte    `json:"dbz"`      // base64 in JSON; see encodeDBZ
	Kind     []byte    `json:"kind"`     // base64; Kind* codes; nil when PrecipFlag is unavailable
	Echo     int       `json:"echo"`     // cells with echo
	Coverage float64   `json:"coverage"` // share of cells the radar can see
	Stale    bool      `json:"stale"`
}

type LocalPrecip struct {
	Station string  `json:"station"`
	Lat     float64 `json:"lat"`
	Lon     float64 `json:"lon"`
	Precip
}

const credit = "Weather: NOAA/NWS observations and forecast grid, NOAA MRMS radar (public domain)."

// coverFor maps METAR sky cover to a fraction (oktas midpoints).
var coverFor = map[string]float64{"FEW": 1.5 / 8, "SCT": 3.5 / 8, "BKN": 6.0 / 8, "OVC": 1, "VV": 1}

// asosCeilometerM: automated stations report no clouds above 12,000 ft
// (3,658 m) above ground; CLR from them means "none below that".
const asosCeilometerM = 3658

func precipOf(o *Obs) *Precip {
	var best *Precip
	rank := map[string]int{"light": 1, "moderate": 2, "heavy": 3}
	for _, p := range o.Present {
		kind := ""
		w := p.Weather
		switch {
		case strings.Contains(w, "freezing") || w == "ice_pellets" || w == "hail" || w == "snow_pellets":
			kind = "mix"
		case strings.HasPrefix(w, "snow") || w == "ice_crystals":
			kind = "snow"
		case strings.HasPrefix(w, "rain") || w == "drizzle" || w == "thunderstorms":
			kind = "rain"
		case w == "unknown" || w == "precipitation":
			kind = "rain"
		}
		if kind == "" {
			continue
		}
		in := p.Intensity
		if in == "" {
			in = "moderate"
		}
		if best == nil || rank[in] > rank[best.Intensity] {
			best = &Precip{Kind: kind, Intensity: in}
		}
	}
	return best
}

var compass = []string{"N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"}

func compassPoint(deg float64) string {
	return compass[int(math.Mod(deg+11.25+360, 360)/22.5)%16]
}

func roundPtr(v float64) *int { r := int(math.Round(v)); return &r }

func composeText(o *Obs, p *Precip) string {
	parts := []string{}
	if p != nil {
		in := p.Intensity
		if in == "moderate" {
			in = ""
		}
		parts = append(parts, strings.TrimSpace(in+" "+p.Kind))
	}
	amt := ""
	for _, c := range o.Clouds {
		if coverFor[c.Amount] > coverFor[amt] {
			amt = c.Amount
		}
	}
	sky := map[string]string{"FEW": "few clouds", "SCT": "partly cloudy", "BKN": "mostly cloudy", "OVC": "overcast", "VV": "sky obscured"}[amt]
	if sky == "" && o.CloudsRep && len(o.Clouds) <= 1 {
		if o.Auto {
			sky = "no clouds below 12,000 ft"
		} else {
			sky = "clear"
		}
	}
	if sky != "" {
		parts = append(parts, sky)
	}
	if len(parts) == 0 {
		return ""
	}
	s := strings.Join(parts, ", ")
	return strings.ToUpper(s[:1]) + s[1:]
}

func stationByID(id string) Station {
	for _, s := range Stations {
		if s.ID == id {
			return s
		}
	}
	return Station{ID: id}
}

// Build composes the snapshot. Pure: no I/O, the clock is an argument.
func Build(in Inputs, now time.Time) Snapshot {
	s := Snapshot{V: 1, Now: now.UTC(), Stations: []StationObs{}, LocalPrecip: []LocalPrecip{}, Credit: credit, PrecipSource: "unknown"}
	var bend *Obs
	for _, st := range Stations {
		o := in.Obs[st.ID]
		if o == nil || now.Sub(o.Time) > 2*time.Hour || o.Time.After(now.Add(maxFuture)) {
			continue
		}
		so := StationObs{ID: st.ID, Name: st.Name, Lat: st.Lat, Lon: st.Lon, ElevM: st.ElevM, Time: o.Time, TempC: o.TempC, Precip: precipOf(o), Clouds: o.Clouds, Stale: in.ObsStale[st.ID]}
		s.Stations = append(s.Stations, so)
		if bend == nil {
			bend = o
		}
	}
	if bend != nil {
		st := stationByID(bend.Station)
		p := precipOf(bend)
		c := &Conditions{Station: st.ID, Name: st.Name, Time: bend.Time, Precip: p, Stale: in.ObsStale[st.ID]}
		if bend.Text != "" {
			c.Text, c.TextSrc = bend.Text, "provider"
		} else {
			c.Text, c.TextSrc = composeText(bend, p), "composed"
		}
		if bend.TempC != nil {
			c.TempF = roundPtr(*bend.TempC*9/5 + 32)
		}
		if bend.WindKmh != nil {
			c.WindMph = roundPtr(*bend.WindKmh / 1.609344)
			if bend.WindDir != nil && *bend.WindKmh > 0 {
				c.WindDir = compassPoint(*bend.WindDir)
			}
		}
		if bend.GustKmh != nil {
			c.GustMph = roundPtr(*bend.GustKmh / 1.609344)
		}
		if bend.VisM != nil {
			// fog is reported in quarters of a mile
			steps := 10.0
			if *bend.VisM < 1609 {
				steps = 20
			}
			v := math.Round(*bend.VisM/1609.344*steps) / steps
			c.VisMi = &v
		}
		s.Bend = c
		if bend.WindKmh != nil && bend.WindDir != nil {
			s.Wind = &Wind{Source: st.ID, FromDeg: *bend.WindDir, Kmh: *bend.WindKmh}
		}
		s.Clouds = cloudsFrom(bend, st, in.Grid, now)
		s.Fog = fogFrom(bend, st.ID)
	}
	if in.Grid != nil && now.Sub(in.Grid.Update) < 12*time.Hour && !in.Grid.Update.After(now.Add(maxFuture)) {
		f := &Forecast{Update: in.Grid.Update, Weather: in.Grid.WeatherAt(now)}
		if f.Weather == nil {
			f.Weather = []string{}
		}
		if v, ok := in.Grid.At("skyCover", now); ok {
			f.SkyCover = &v
		}
		if v, ok := in.Grid.At("probabilityOfPrecipitation", now); ok {
			f.PoP = &v
		}
		s.Forecast = f
		if v, ok := in.Grid.At("snowLevel", now); ok {
			s.SnowLevel = &SnowLevel{M: v, Source: "forecast"}
		}
		if s.Clouds == nil && f.SkyCover != nil && *f.SkyCover >= 10 {
			s.Clouds = &Clouds{Source: "forecast", Amount: "forecast", Cover: *f.SkyCover / 100, Note: "forecast sky cover; base not observed"}
		}
	}
	if s.SnowLevel == nil && bend != nil && bend.TempC != nil {
		// Freezing level from the station temperature and the standard
		// lapse rate (6.5 K/km); snow usually reaches about 300 m below it.
		st := stationByID(bend.Station)
		fl := st.ElevM + *bend.TempC/6.5*1000
		s.SnowLevel = &SnowLevel{M: math.Max(0, fl-300), Source: "estimate"}
	}
	if in.Radar != nil && now.Sub(in.Radar.Time) <= 30*time.Minute && !in.Radar.Time.After(now.Add(maxFutureRadar)) {
		r := &RadarOut{Product: "MRMS " + in.Radar.Product, Time: in.Radar.Time, Rows: in.Radar.Rows, Cols: in.Radar.Cols,
			North: in.Radar.North, West: in.Radar.West, Step: in.Radar.Step, DBZ: in.Radar.Cells, Stale: in.Stale["mrms-ral"]}
		seen := 0
		for _, c := range r.DBZ {
			if c != 0 && c < CellNoCoverage {
				r.Echo++
			}
			if c < CellNoCoverage {
				seen++
			}
		}
		if len(r.DBZ) > 0 {
			r.Coverage = math.Round(float64(seen)/float64(len(r.DBZ))*1000) / 1000
		}
		if in.Flags != nil && !in.Flags.Time.After(now.Add(maxFutureRadar)) && in.Flags.Rows == r.Rows && in.Flags.Cols == r.Cols && absDur(in.Flags.Time.Sub(r.Time)) <= 10*time.Minute {
			r.Kind = in.Flags.Cells
		}
		s.Radar = r
	}
	// Precipitation sources: radar where it has echo; a station that reports
	// precipitation the radar does not show near it wins locally.
	stationOnly := false
	for _, so := range s.Stations {
		if so.Precip == nil {
			continue
		}
		if s.Radar != nil && echoNear(s.Radar, so.Lat, so.Lon, 6) {
			continue
		}
		stationOnly = true
		s.LocalPrecip = append(s.LocalPrecip, LocalPrecip{Station: so.ID, Lat: so.Lat, Lon: so.Lon, Precip: *so.Precip})
	}
	switch {
	case s.Radar != nil && s.Radar.Echo > 0 && stationOnly:
		s.PrecipSource = "radar+station"
	case s.Radar != nil && s.Radar.Echo > 0:
		s.PrecipSource = "radar"
	case stationOnly:
		s.PrecipSource = "station"
	case s.Radar != nil || len(s.Stations) > 0:
		s.PrecipSource = "none"
	}
	switch {
	case s.Bend != nil && s.Radar != nil && !s.Bend.Stale && !s.Radar.Stale:
		s.Status = "live"
	case s.Bend != nil || s.Radar != nil:
		s.Status = "partial"
	default:
		s.Status = "unavailable"
	}
	s.Snow = snowFrom(in, now)
	s.Smoke = smokeFrom(in, now)
	s.Satellite = satelliteFrom(in, now)
	s.Fires = firesFrom(in, now)
	s.Inversion = inversionFrom(in, now)
	s.Flow = flowFrom(in, now)
	s.LakeTemp = lakeTempFrom(in, now)
	s.Aurora = auroraFrom(in, now)
	return s
}

func absDur(d time.Duration) time.Duration {
	if d < 0 {
		return -d
	}
	return d
}

// echoNear reports radar echo (>= 10 dBZ) within r cells of a point.
func echoNear(g *RadarOut, lat, lon float64, r int) bool {
	row := int(math.Floor((g.North - lat) / g.Step))
	col := int(math.Floor((lon - g.West) / g.Step))
	for y := row - r; y <= row+r; y++ {
		for x := col - r; x <= col+r; x++ {
			if y < 0 || x < 0 || y >= g.Rows || x >= g.Cols {
				continue
			}
			c := g.DBZ[y*g.Cols+x]
			if c >= 20 && c < CellNoCoverage {
				return true
			}
		}
	}
	return false
}

func cloudsFrom(o *Obs, st Station, g *Grid, now time.Time) *Clouds {
	var low *CloudLayer
	cover := 0.0
	for i := range o.Clouds {
		c := &o.Clouds[i]
		f := coverFor[c.Amount]
		if f > cover {
			cover = f
		}
		if c.BaseM != nil && f >= coverFor["SCT"] && (low == nil || *c.BaseM < *low.BaseM) {
			low = c
		}
	}
	if low == nil {
		for i := range o.Clouds {
			if o.Clouds[i].BaseM != nil && coverFor[o.Clouds[i].Amount] > 0 {
				low = &o.Clouds[i]
				break
			}
		}
	}
	if low != nil {
		base := st.ElevM + *low.BaseM
		return &Clouds{Source: o.Station, Amount: low.Amount, Cover: cover, BaseM: &base}
	}
	if o.CloudsRep && o.Auto && g != nil {
		if v, ok := g.At("skyCover", now); ok && v >= 10 {
			base := st.ElevM + asosCeilometerM
			return &Clouds{Source: "forecast", Amount: "forecast", Cover: v / 100, BaseM: &base,
				Note: "station sees no cloud below 12,000 ft; cover from the forecast grid, base at least that high"}
		}
	}
	if o.CloudsRep {
		return &Clouds{Source: o.Station, Amount: "CLR", Cover: 0}
	}
	return nil
}

func fogFrom(o *Obs, id string) *Fog {
	d := 0.0
	if o.VisM != nil {
		v := *o.VisM
		spread := 99.0
		if o.TempC != nil && o.DewC != nil {
			spread = *o.TempC - *o.DewC
		}
		switch {
		case v < 1000:
			d = 1
		case v < 5000 && spread < 3:
			d = (5000 - v) / 4000
		}
	}
	for _, p := range o.Present {
		if p.Weather == "fog_mist" || p.Weather == "fog" {
			d = math.Max(d, 0.5)
		}
	}
	return &Fog{Source: id, Density: math.Round(d*100) / 100}
}
