package weather

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Obs is the compact, validated form of one station observation.
type Obs struct {
	Station   string       `json:"station"`
	Time      time.Time    `json:"time"`
	Text      string       `json:"text,omitempty"`
	TempC     *float64     `json:"tempC,omitempty"`
	DewC      *float64     `json:"dewC,omitempty"`
	WindDir   *float64     `json:"windDir,omitempty"` // degrees, from
	WindKmh   *float64     `json:"windKmh,omitempty"`
	GustKmh   *float64     `json:"gustKmh,omitempty"`
	VisM      *float64     `json:"visM,omitempty"`
	Clouds    []CloudLayer `json:"clouds"`
	Present   []Present    `json:"present"`
	Auto      bool         `json:"auto"`      // automated report (ceilometer limit applies)
	CloudsRep bool         `json:"cloudsRep"` // the report has a sky condition group
}

type CloudLayer struct {
	Amount string   `json:"amount"`          // FEW SCT BKN OVC VV CLR SKC
	BaseM  *float64 `json:"baseM,omitempty"` // above ground
}

type Present struct {
	Intensity string `json:"intensity,omitempty"` // light, heavy or "" (moderate)
	Weather   string `json:"weather"`             // rain, snow, drizzle, fog_mist, ...
	Raw       string `json:"raw,omitempty"`
}

type qv struct {
	UnitCode       string   `json:"unitCode"`
	Value          *float64 `json:"value"`
	QualityControl string   `json:"qualityControl"`
}

type obsDoc struct {
	Properties struct {
		Station         string `json:"station"`
		Timestamp       string `json:"timestamp"`
		TextDescription string `json:"textDescription"`
		RawMessage      string `json:"rawMessage"`
		Temperature     qv     `json:"temperature"`
		Dewpoint        qv     `json:"dewpoint"`
		WindDirection   qv     `json:"windDirection"`
		WindSpeed       qv     `json:"windSpeed"`
		WindGust        qv     `json:"windGust"`
		Visibility      qv     `json:"visibility"`
		CloudLayers     []struct {
			Base   qv     `json:"base"`
			Amount string `json:"amount"`
		} `json:"cloudLayers"`
		PresentWeather []struct {
			Intensity *string `json:"intensity"`
			Modifier  *string `json:"modifier"`
			Weather   string  `json:"weather"`
			RawString string  `json:"rawString"`
		} `json:"presentWeather"`
	} `json:"properties"`
}

var (
	reStationURL = regexp.MustCompile(`^https://api\.weather\.gov/stations/([A-Z0-9]{3,5})$`)
	reWord       = regexp.MustCompile(`^[a-z_]{1,32}$`)
	reAmount     = regexp.MustCompile(`^(FEW|SCT|BKN|OVC|VV|CLR|SKC)$`)
	reText       = regexp.MustCompile(`^[A-Za-z ,/-]{0,64}$`)
)

// value returns a quality-checked value in the expected unit, or nil.
// QC flag X (rejected) and Q (questionable) are dropped.
func value(q qv, unit string, lo, hi float64) (*float64, error) {
	if q.Value == nil {
		return nil, nil
	}
	if q.UnitCode != unit {
		return nil, fmt.Errorf("unit %q, want %q", q.UnitCode, unit)
	}
	v := *q.Value
	if math.IsNaN(v) || v < lo || v > hi {
		return nil, fmt.Errorf("value %v out of range", v)
	}
	if q.QualityControl == "X" || q.QualityControl == "Q" {
		return nil, nil
	}
	return &v, nil
}

// decodeObs validates an NWS latest-observation body and returns the
// compact JSON form we store.
func decodeObs(body []byte) ([]byte, error) {
	o, err := parseObs(body)
	if err != nil {
		return nil, err
	}
	return json.Marshal(o)
}

func parseObs(body []byte) (*Obs, error) {
	var d obsDoc
	dec := json.NewDecoder(bytes.NewReader(body))
	if err := dec.Decode(&d); err != nil {
		return nil, fmt.Errorf("obs: %w", err)
	}
	p := d.Properties
	m := reStationURL.FindStringSubmatch(p.Station)
	if m == nil {
		return nil, errors.New("obs: station id")
	}
	t, err := time.Parse(time.RFC3339, p.Timestamp)
	if err != nil {
		return nil, fmt.Errorf("obs: timestamp: %w", err)
	}
	if !reText.MatchString(p.TextDescription) {
		return nil, errors.New("obs: text description")
	}
	o := &Obs{Station: m[1], Time: t.UTC(), Text: p.TextDescription, Clouds: []CloudLayer{}, Present: []Present{}}
	type field struct {
		dst    **float64
		q      qv
		unit   string
		lo, hi float64
	}
	for _, f := range []field{
		{&o.TempC, p.Temperature, "wmoUnit:degC", -60, 60},
		{&o.DewC, p.Dewpoint, "wmoUnit:degC", -80, 40},
		{&o.WindDir, p.WindDirection, "wmoUnit:degree_(angle)", 0, 360},
		{&o.WindKmh, p.WindSpeed, "wmoUnit:km_h-1", 0, 400},
		{&o.GustKmh, p.WindGust, "wmoUnit:km_h-1", 0, 400},
		{&o.VisM, p.Visibility, "wmoUnit:m", 0, 200000},
	} {
		v, err := value(f.q, f.unit, f.lo, f.hi)
		if err != nil {
			return nil, fmt.Errorf("obs: %w", err)
		}
		*f.dst = v
	}
	if len(p.CloudLayers) > 8 || len(p.PresentWeather) > 8 {
		return nil, errors.New("obs: too many layers")
	}
	for _, c := range p.CloudLayers {
		if !reAmount.MatchString(c.Amount) {
			return nil, fmt.Errorf("obs: cloud amount %q", c.Amount)
		}
		b, err := value(c.Base, "wmoUnit:m", 0, 30000)
		if err != nil {
			return nil, fmt.Errorf("obs: cloud base: %w", err)
		}
		o.Clouds = append(o.Clouds, CloudLayer{Amount: c.Amount, BaseM: b})
	}
	for _, w := range p.PresentWeather {
		if !reWord.MatchString(w.Weather) {
			return nil, fmt.Errorf("obs: weather %q", w.Weather)
		}
		pw := Present{Weather: w.Weather}
		if w.Intensity != nil {
			if *w.Intensity != "light" && *w.Intensity != "heavy" {
				return nil, fmt.Errorf("obs: intensity %q", *w.Intensity)
			}
			pw.Intensity = *w.Intensity
		}
		if len(w.RawString) <= 16 {
			pw.Raw = w.RawString
		}
		o.Present = append(o.Present, pw)
	}
	raw := p.RawMessage
	o.Auto = strings.Contains(raw, " AUTO ")
	o.CloudsRep = len(o.Clouds) > 0 || hasSkyGroup(raw)
	return o, nil
}

var reSky = regexp.MustCompile(`\s(CLR|SKC|NCD|(FEW|SCT|BKN|OVC|VV)\d{3})`)

func hasSkyGroup(raw string) bool { return reSky.MatchString(raw) }

// Grid is the compact form of the NWS forecast grid: hourly values for the
// next 12 hours from the grid's update time onward, per layer.
type Grid struct {
	Update    time.Time            `json:"update"`
	ElevM     float64              `json:"elevM"`
	Layers    map[string][]GridVal `json:"layers"`
	Weather   []GridWx             `json:"weather"`
	Generated time.Time            `json:"generated"`
}

type GridVal struct {
	From  time.Time `json:"from"`
	To    time.Time `json:"to"`
	Value float64   `json:"v"`
}

type GridWx struct {
	From  time.Time `json:"from"`
	To    time.Time `json:"to"`
	Items []string  `json:"items"` // "light snow likely"
}

// Layers we keep, with unit and range.
var gridLayers = map[string]struct {
	unit   string
	lo, hi float64
}{
	"skyCover":                   {"wmoUnit:percent", 0, 100},
	"snowLevel":                  {"wmoUnit:m", -500, 6000},
	"temperature":                {"wmoUnit:degC", -60, 60},
	"windSpeed":                  {"wmoUnit:km_h-1", 0, 400},
	"windDirection":              {"wmoUnit:degree_(angle)", 0, 360},
	"probabilityOfPrecipitation": {"wmoUnit:percent", 0, 100},
}

const gridKeep = 36 * time.Hour

type gridDoc struct {
	Properties map[string]json.RawMessage `json:"properties"`
}

type gridLayer struct {
	Uom    string `json:"uom"`
	Values []struct {
		ValidTime string   `json:"validTime"`
		Value     *float64 `json:"value"`
	} `json:"values"`
}

type gridWxLayer struct {
	Values []struct {
		ValidTime string `json:"validTime"`
		Value     []struct {
			Coverage  *string `json:"coverage"`
			Weather   *string `json:"weather"`
			Intensity *string `json:"intensity"`
		} `json:"value"`
	} `json:"values"`
}

func decodeGrid(body []byte) ([]byte, error) {
	g, err := parseGrid(body)
	if err != nil {
		return nil, err
	}
	return json.Marshal(g)
}

func parseGrid(body []byte) (*Grid, error) {
	var d gridDoc
	if err := json.Unmarshal(body, &d); err != nil {
		return nil, fmt.Errorf("grid: %w", err)
	}
	var upd string
	if err := json.Unmarshal(d.Properties["updateTime"], &upd); err != nil {
		return nil, errors.New("grid: updateTime")
	}
	ut, err := time.Parse(time.RFC3339, upd)
	if err != nil {
		return nil, fmt.Errorf("grid: updateTime: %w", err)
	}
	var elev qv
	if err := json.Unmarshal(d.Properties["elevation"], &elev); err != nil || elev.Value == nil || elev.UnitCode != "wmoUnit:m" {
		return nil, errors.New("grid: elevation")
	}
	g := &Grid{Update: ut.UTC(), ElevM: *elev.Value, Layers: map[string][]GridVal{}, Weather: []GridWx{}}
	limit := ut.Add(gridKeep)
	for name, spec := range gridLayers {
		raw, ok := d.Properties[name]
		if !ok {
			return nil, fmt.Errorf("grid: layer %s missing", name)
		}
		var l gridLayer
		if err := json.Unmarshal(raw, &l); err != nil {
			return nil, fmt.Errorf("grid: %s: %w", name, err)
		}
		if l.Uom != spec.unit {
			return nil, fmt.Errorf("grid: %s unit %q", name, l.Uom)
		}
		if len(l.Values) > 2000 {
			return nil, fmt.Errorf("grid: %s too long", name)
		}
		for _, v := range l.Values {
			from, to, err := parseValidTime(v.ValidTime)
			if err != nil {
				return nil, fmt.Errorf("grid: %s: %w", name, err)
			}
			if v.Value == nil || to.Before(ut.Add(-6*time.Hour)) || from.After(limit) {
				continue
			}
			if *v.Value < spec.lo || *v.Value > spec.hi {
				return nil, fmt.Errorf("grid: %s value %v", name, *v.Value)
			}
			g.Layers[name] = append(g.Layers[name], GridVal{from, to, *v.Value})
		}
	}
	if raw, ok := d.Properties["weather"]; ok {
		var w gridWxLayer
		if err := json.Unmarshal(raw, &w); err != nil {
			return nil, fmt.Errorf("grid: weather: %w", err)
		}
		for _, v := range w.Values {
			from, to, err := parseValidTime(v.ValidTime)
			if err != nil {
				return nil, fmt.Errorf("grid: weather: %w", err)
			}
			if to.Before(ut.Add(-6*time.Hour)) || from.After(limit) {
				continue
			}
			gw := GridWx{From: from, To: to, Items: []string{}}
			for _, it := range v.Value {
				if it.Weather == nil {
					continue
				}
				parts := []string{}
				for _, s := range []*string{it.Intensity, it.Weather, it.Coverage} {
					if s != nil && *s != "" {
						if !reWord.MatchString(*s) {
							return nil, fmt.Errorf("grid: weather word %q", *s)
						}
						parts = append(parts, strings.ReplaceAll(*s, "_", " "))
					}
				}
				gw.Items = append(gw.Items, strings.Join(parts, " "))
			}
			g.Weather = append(g.Weather, gw)
		}
	}
	return g, nil
}

var reDur = regexp.MustCompile(`^P(?:(\d{1,2})D)?(?:T(?:(\d{1,3})H)?(?:(\d{1,3})M)?)?$`)

// parseValidTime parses "2026-12-26T17:00:00+00:00/PT1H" (ISO 8601 start
// and duration, as used by the NWS grid).
func parseValidTime(s string) (time.Time, time.Time, error) {
	a, b, ok := strings.Cut(s, "/")
	if !ok {
		return time.Time{}, time.Time{}, fmt.Errorf("validTime %q", s)
	}
	from, err := time.Parse(time.RFC3339, a)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	m := reDur.FindStringSubmatch(b)
	if m == nil || b == "P" || b == "PT" {
		return time.Time{}, time.Time{}, fmt.Errorf("duration %q", b)
	}
	n := func(x string) time.Duration {
		if x == "" {
			return 0
		}
		v, _ := strconv.Atoi(x)
		return time.Duration(v)
	}
	d := n(m[1])*24*time.Hour + n(m[2])*time.Hour + n(m[3])*time.Minute
	return from.UTC(), from.Add(d).UTC(), nil
}

// At returns the value of a layer at t, if the grid covers t.
func (g *Grid) At(layer string, t time.Time) (float64, bool) {
	for _, v := range g.Layers[layer] {
		if !t.Before(v.From) && t.Before(v.To) {
			return v.Value, true
		}
	}
	return 0, false
}

// WeatherAt returns the forecast weather words at t.
func (g *Grid) WeatherAt(t time.Time) []string {
	for _, w := range g.Weather {
		if !t.Before(w.From) && t.Before(w.To) {
			return w.Items
		}
	}
	return nil
}
