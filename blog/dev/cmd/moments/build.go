package main

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather"
	"github.com/etzelm/blog-in-golang/src/weather/aurora"
	"github.com/etzelm/blog-in-golang/src/weather/fires"
	"github.com/etzelm/blog-in-golang/src/weather/flow"
	"github.com/etzelm/blog-in-golang/src/weather/smoke"
	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

// moment is one day's file.
type moment struct {
	V      int              `json:"v"`
	ID     string           `json:"id"`
	Title  string           `json:"title"`
	Label  string           `json:"label"`
	From   time.Time        `json:"from"`
	To     time.Time        `json:"to"`
	At     time.Time        `json:"at"`
	Frames []map[string]any `json:"frames"`
	Fires  *fireRows        `json:"fires,omitempty"`
	Snow   map[string]any   `json:"snow,omitempty"`
	Facts  []fact           `json:"facts"`
}

// fireRows: [lat, lon, scan km, track km, minutes after from, nominal pixel m,
// radiative power MW], oldest first.
type fireRows struct {
	Rows [][7]float64 `json:"rows"`
}

// records is what is known about one day.
type records struct {
	day       day
	from, to  time.Time
	obs       map[string][]*weather.Obs // by station, oldest first
	origin    map[*weather.Obs]source   // of the reports that are not the Mesonet's
	kp        []aurora.KpRow
	fires     []fires.Detection
	awdb      []byte          // SNOTEL depth and temperature, hourly
	smoke     []smoke.Polygon // near the box
	smokeDays int             // files read
	snodas    *snow.Box
	flow      map[string][]byte // by gauge
}

// read gives a file's content, nil when it is not there.
func read(f fs.FS, name string) ([]byte, error) {
	b, err := fs.ReadFile(f, name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return b, err
}

func load(d day, rec, raw fs.FS) (*records, error) {
	r := &records{day: d, from: d.From, to: d.To, obs: map[string][]*weather.Obs{}, origin: map[*weather.Obs]source{}, flow: map[string][]byte{}}
	archive := false
	for _, id := range asosStations {
		b, err := read(raw, path.Join(d.ID, asosFile(id)))
		if err != nil {
			return nil, err
		}
		parse := parseASOS
		ncei := b == nil
		if b == nil {
			// NOAA's own files where the Mesonet's is not there
			if b, err = read(raw, path.Join(d.ID, ghcnFile(id))); err != nil {
				return nil, err
			}
			parse = parseGHCNh
		}
		if b == nil {
			continue
		}
		os, err := parse(b, id)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", id, err)
		}
		for _, o := range os {
			if ncei {
				r.origin[o] = srcNCEI
			}
		}
		r.obs["K"+id], archive = os, archive || len(os) > 0
	}
	if !archive && !d.HourFrom.IsZero() {
		r.from, r.to = d.HourFrom, d.HourTo
	}
	var err error
	if r.awdb, err = read(raw, path.Join(d.ID, snotelFile)); err != nil {
		return nil, err
	}
	if d.Kp != "" {
		b, err := fs.ReadFile(rec, d.Kp)
		if err != nil {
			return nil, err
		}
		if r.kp, err = aurora.ParseKp(b); err != nil {
			return nil, err
		}
	}
	for _, name := range d.Fires {
		b, err := fs.ReadFile(rec, name)
		if err != nil {
			return nil, err
		}
		ds, err := fires.Parse(b, weather.InBox)
		if err != nil {
			return nil, err
		}
		r.fires = append(r.fires, ds...)
	}
	if d.Inversion != "" {
		if err := r.loadInversion(rec); err != nil {
			return nil, err
		}
	}
	for _, day := range d.Smoke {
		b, err := read(raw, path.Join(d.ID, smokeFile(day)))
		if err != nil {
			return nil, err
		}
		if b == nil {
			continue
		}
		ps, err := weather.NearSmoke(b)
		if err != nil {
			return nil, err
		}
		r.smoke, r.smokeDays = append(r.smoke, ps...), r.smokeDays+1
	}
	if !d.Snodas.IsZero() {
		b, err := read(raw, path.Join(d.ID, snodasFile(d.Snodas)))
		if err != nil {
			return nil, err
		}
		if b != nil {
			if r.snodas, err = readBox(b, d.Snodas.Add(snodasHour)); err != nil {
				return nil, err
			}
		}
	}
	for _, id := range owrdGauges() {
		b, err := read(raw, path.Join(d.ID, owrdFile(id)))
		if err != nil {
			return nil, err
		}
		if b != nil {
			r.flow[id] = b
		}
	}
	return r, nil
}

// loadInversion adds the recorded moment the site already has: its stations
// where the Mesonet's file has no report of that minute (NOAA's rows are read
// from the same report and hold less of it), its SNOTEL temperatures where
// there is no SNOTEL file.
func (r *records) loadInversion(rec fs.FS) error {
	b, err := fs.ReadFile(rec, r.day.Inversion)
	if err != nil {
		return err
	}
	var doc struct {
		Obs    map[string]*weather.Obs `json:"obs"`
		Snotel json.RawMessage         `json:"snotel"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		return err
	}
	for id, o := range doc.Obs {
		same := func(x *weather.Obs) bool { return x.Time.Equal(o.Time) }
		r.obs[id] = slices.DeleteFunc(r.obs[id], func(x *weather.Obs) bool { return same(x) && r.origin[x] == srcNCEI })
		if !slices.ContainsFunc(r.obs[id], same) {
			r.obs[id] = append(r.obs[id], o)
			slices.SortFunc(r.obs[id], func(a, b *weather.Obs) int { return a.Time.Compare(b.Time) })
		}
	}
	if r.awdb == nil {
		r.awdb = doc.Snotel
	}
	return nil
}

// snodasHour: a SNODAS day is valid at 05 UTC.
const snodasHour = 5 * time.Hour

// readBox reads a cut depth grid: gzipped big-endian int16 mm, -1 = no data.
func readBox(gz []byte, valid time.Time) (*snow.Box, error) {
	zr, err := gzip.NewReader(bytes.NewReader(gz))
	if err != nil {
		return nil, err
	}
	b, err := io.ReadAll(io.LimitReader(zr, snow.BoxRows*snow.BoxCols*2+1))
	if err != nil {
		return nil, err
	}
	if len(b) != snow.BoxRows*snow.BoxCols*2 {
		return nil, errors.New("snodas: the cut grid has the wrong size")
	}
	box := snow.NewBox(valid)
	for i := range box.MM {
		box.MM[i] = int16(binary.BigEndian.Uint16(b[i*2:]))
	}
	return box, nil
}

func buildDay(d day, rec, raw fs.FS) (*moment, error) {
	r, err := load(d, rec, raw)
	if err != nil {
		return nil, err
	}
	m := &moment{V: 1, ID: d.ID, Title: d.Title, Label: d.Label, From: r.from, To: r.to, At: d.At}
	times, err := r.times()
	if err != nil {
		return nil, err
	}
	last := ""
	for _, t := range times {
		in, err := r.inputs(t)
		if err != nil {
			return nil, err
		}
		f, err := frame(weather.Build(in, t))
		if err != nil {
			return nil, err
		}
		if a, ok := f["aurora"].(map[string]any); ok {
			if w, ok := aurora.At(r.kp, t); ok && a["edgeLat"] != nil {
				a["edgeLat"] = round(min(aurora.MaxLat, max(36, ovalEdge(w.Kp))), 1)
			}
		}
		// one frame an hour, and one more at each change
		b, err := json.Marshal(f)
		if err != nil {
			return nil, err
		}
		if string(b) == last && !t.Equal(t.Truncate(time.Hour)) {
			continue
		}
		last = string(b)
		f["now"] = t
		m.Frames = append(m.Frames, f)
	}
	if len(r.fires) > 0 {
		m.Fires = &fireRows{}
		for _, x := range r.fires {
			if x.Time.After(r.to) {
				continue
			}
			m.Fires.Rows = append(m.Fires.Rows, [7]float64{round(x.Lat, 4), round(x.Lon, 4), x.Scan, x.Track, math.Round(x.Time.Sub(r.from).Minutes()), float64(x.Nominal), round(x.FRP, 1)})
		}
		slices.SortFunc(m.Fires.Rows, func(a, b [7]float64) int {
			return slices.Compare([]float64{a[4], a[0], a[1], a[6]}, []float64{b[4], b[0], b[1], b[6]})
		})
	}
	if m.Snow, err = r.snow(); err != nil {
		return nil, err
	}
	m.Facts, err = r.facts(m)
	return m, err
}

func round(v, k float64) float64 { p := math.Pow(10, k); return math.Round(v*p) / p }

// times are the moments something changes: every full hour, every new record
// and every record's end.
func (r *records) times() ([]time.Time, error) {
	ts := []time.Time{r.from}
	for t := r.from.Truncate(time.Hour); t.Before(r.to); t = t.Add(time.Hour) {
		ts = append(ts, t)
	}
	for _, os := range r.obs {
		for _, o := range os {
			ts = append(ts, o.Time, o.Time.Add(reportHold))
		}
	}
	for _, p := range r.smoke {
		ts = append(ts, p.Start, p.End.Add(hold))
	}
	_, err := filterAWDB(r.awdb, func(_, _ string, t time.Time) bool {
		ts = append(ts, t, t.Add(hold))
		return true
	})
	if err != nil {
		return nil, err
	}
	for _, b := range r.flow {
		filterOWRD(b, func(t time.Time) bool {
			ts = append(ts, t, t.Add(hold))
			return true
		})
	}
	ts = slices.DeleteFunc(ts, func(t time.Time) bool { return t.Before(r.from) || !t.Before(r.to) })
	slices.SortFunc(ts, time.Time.Compare)
	return slices.CompactFunc(ts, time.Time.Equal), nil
}

// inputs are the records that stand at t, for weather.Build.
func (r *records) inputs(t time.Time) (weather.Inputs, error) {
	in := weather.Inputs{Obs: map[string]*weather.Obs{}, ObsStale: map[string]bool{}, Stale: map[string]bool{}}
	for id, os := range r.obs {
		for _, o := range os {
			if !o.Time.After(t) && t.Sub(o.Time) < reportHold {
				in.Obs[id] = o
			}
		}
	}
	if r.day.Temps {
		b, err := filterAWDB(r.awdb, func(_, _ string, at time.Time) bool { return holds(at, t) })
		if err != nil {
			return in, err
		}
		if in.SnotelTemps, err = snow.ParseSnotelTemps(b); err != nil {
			return in, err
		}
	}
	in.Smoke = r.smokeAt(t)
	if len(r.kp) > 0 {
		in.Aurora = &weather.AuroraInput{Kp: r.kp}
		if w, ok := aurora.At(r.kp, t); ok {
			in.Aurora.Oval = ovalFromKp(w.Kp, t.Truncate(time.Hour))
		}
	}
	for _, id := range owrdGauges() {
		if r.flow[id] == nil {
			continue
		}
		q, ok, err := flow.ParseOWRD(filterOWRD(r.flow[id], func(at time.Time) bool { return holds(at, t) }))
		if err != nil {
			return in, fmt.Errorf("%s: %w", id, err)
		}
		if ok && q.ID == id {
			in.Flow = append(in.Flow, weather.GaugeReading{Reading: q})
		}
	}
	return in, nil
}

// smokeAt gives the polygons whose satellite images cover t, or ended less
// than an hour before; nil (nothing known) when there are none, as at night.
// A polygon still being drawn at t counts as analysed up to that hour.
func (r *records) smokeAt(t time.Time) *[]smoke.Polygon {
	var ps []smoke.Polygon
	for _, p := range r.smoke {
		if p.Start.After(t) || t.Sub(p.End) >= hold {
			continue
		}
		if p.End.After(t) {
			p.End = t.Truncate(time.Hour)
			if p.End.Before(p.Start) {
				p.End = p.Start
			}
		}
		ps = append(ps, p)
	}
	if ps == nil {
		return nil
	}
	return &ps
}

// snow is the depth field for the whole day, from the model or the stations
// as the day began.
func (r *records) snow() (map[string]any, error) {
	in := weather.Inputs{Snodas: r.snodas}
	if !r.day.Snodas.IsZero() && r.awdb != nil {
		b, err := filterAWDB(r.awdb, func(_, _ string, t time.Time) bool { return !t.After(r.day.From) })
		if err != nil {
			return nil, err
		}
		if in.Snotel, err = snow.ParseSnotel(b, r.day.From); err != nil {
			return nil, err
		}
	}
	s := weather.Build(in, r.day.From).Snow
	if s == nil {
		return nil, nil
	}
	s.Check = nil // the browser does not read it
	return prune(s)
}

// frame cuts a snapshot down to what a recorded day may say.
func frame(s weather.Snapshot) (map[string]any, error) {
	m, err := prune(s)
	if err != nil {
		return nil, err
	}
	// Status is the server's; the snow level would be an estimate; fires and
	// snow stand once per file.
	for _, k := range []string{"status", "now", "snowLevel", "fires", "snow"} {
		delete(m, k)
	}
	for _, k := range []string{"stations", "localPrecip"} {
		if v, ok := m[k].([]any); ok && len(v) == 0 {
			delete(m, k)
		}
	}
	if m["precipSource"] == "unknown" {
		delete(m, "precipSource")
	}
	return m, nil
}

// prune turns a value into plain JSON without credit lines, nulls and
// "stale": false.
func prune(v any) (map[string]any, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	clean(m)
	return m, nil
}

func clean(v any) {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			if k == "credit" || e == nil || (k == "stale" && e == false) {
				delete(x, k)
				continue
			}
			clean(e)
		}
	case []any:
		for _, e := range x {
			clean(e)
		}
	}
}

// AWDB answer, only the parts the site's parsers read.
type awdbStation struct {
	Triplet string     `json:"stationTriplet"`
	Data    []awdbData `json:"data"`
}

type awdbData struct {
	Element struct {
		Code string `json:"elementCode"`
		Unit string `json:"storedUnitCode"`
	} `json:"stationElement"`
	Values []awdbValue `json:"values"`
}

type awdbValue struct {
	Date  string   `json:"date"`
	Value *float64 `json:"value"`
}

// filterAWDB cuts an AWDB hourly answer to the values keep wants.
func filterAWDB(body []byte, keep func(site, element string, t time.Time) bool) ([]byte, error) {
	if body == nil {
		return []byte("[]"), nil
	}
	var sts []awdbStation
	if err := json.Unmarshal(body, &sts); err != nil {
		return nil, fmt.Errorf("snotel: %w", err)
	}
	out := []awdbStation{}
	for _, st := range sts {
		var data []awdbData
		for _, d := range st.Data {
			d.Values = slices.DeleteFunc(d.Values, func(v awdbValue) bool {
				t, err := time.ParseInLocation("2006-01-02 15:04", v.Date, flow.PST)
				return err != nil || v.Value == nil || !keep(st.Triplet, d.Element.Code, t.UTC())
			})
			if len(d.Values) > 0 {
				data = append(data, d)
			}
		}
		if len(data) > 0 {
			out = append(out, awdbStation{st.Triplet, data})
		}
	}
	return json.Marshal(out)
}

// filterOWRD cuts an OWRD table to the rows keep wants; the header stays.
func filterOWRD(body []byte, keep func(time.Time) bool) []byte {
	lines := strings.Split(strings.ReplaceAll(string(body), "\r", ""), "\n")
	out := lines[:1:1]
	for _, l := range lines[1:] {
		f := strings.Split(l, "\t")
		if len(f) < 3 {
			continue
		}
		t, err := time.ParseInLocation("01-02-2006 15:04", strings.TrimSpace(f[1]), flow.PST)
		if err == nil && keep(t.UTC()) {
			out = append(out, l)
		}
	}
	return []byte(strings.Join(out, "\n") + "\n")
}
