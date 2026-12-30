package main

import (
	"encoding/csv"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather"
)

// Station reports from the Iowa Environmental Mesonet's ASOS archive: one CSV
// row per report, UTC, in the units of the report, "M" where it has no value.

// asosStations are the archive's ids; the site's ids have a K in front.
var asosStations = []string{"BDN", "RDM", "6K5", "S39"}

var asosFields = []string{"tmpf", "dwpf", "drct", "sknt", "gust", "vsby", "skyc1", "skyc2", "skyc3", "skyc4", "skyl1", "skyl2", "skyl3", "skyl4", "wxcodes"}

const (
	asosTime = "2006-01-02 15:04"
	missing  = "M"
	// a report every 5 minutes for 4 days is below this
	maxASOS = 2000
)

// parseASOS reads one station's rows. The columns are found by name; a
// value that is neither a number in range nor M rejects the whole file.
func parseASOS(body []byte, id string) ([]*weather.Obs, error) {
	r := csv.NewReader(strings.NewReader(string(body)))
	rows, err := r.ReadAll()
	if err != nil || len(rows) == 0 || len(rows) > maxASOS {
		return nil, errors.New("asos: not a table of reports")
	}
	col := map[string]int{}
	for i, h := range rows[0] {
		col[h] = i
	}
	for _, need := range append([]string{"station", "valid"}, asosFields...) {
		if _, ok := col[need]; !ok {
			return nil, fmt.Errorf("asos: no column %s", need)
		}
	}
	var out []*weather.Obs
	for n, row := range rows[1:] {
		o, err := asosRow(id, func(name string) string { return strings.TrimSpace(row[col[name]]) })
		if err != nil {
			return nil, fmt.Errorf("asos: row %d: %w", n+1, err)
		}
		if len(out) > 0 && !o.Time.After(out[len(out)-1].Time) {
			if o.Time.Before(out[len(out)-1].Time) {
				return nil, fmt.Errorf("asos: row %d: out of order", n+1)
			}
			out = out[:len(out)-1] // a corrected report of the same minute
		}
		out = append(out, o)
	}
	return out, nil
}

func asosRow(id string, cell func(string) string) (*weather.Obs, error) {
	if cell("station") != id {
		return nil, fmt.Errorf("station %q", cell("station"))
	}
	t, err := time.Parse(asosTime, cell("valid"))
	if err != nil {
		return nil, fmt.Errorf("time %q", cell("valid"))
	}
	// every station here reports on its own, so no cloud means none below
	// 12,000 ft
	o := &weather.Obs{Station: "K" + id, Time: t, Clouds: []weather.CloudLayer{}, Present: []weather.Present{}, Auto: true}
	num := func(name string, lo, hi, k, off, round float64) *float64 {
		s := cell(name)
		if s == missing || err != nil {
			return nil
		}
		v, e := strconv.ParseFloat(s, 64)
		if e != nil || !(v >= lo && v <= hi) {
			err = fmt.Errorf("%s %q", name, s)
			return nil
		}
		v = math.Round((v-off)*k*round) / round
		return &v
	}
	o.TempC = num("tmpf", -76, 140, 1/1.8, 32, 10)
	o.DewC = num("dwpf", -112, 104, 1/1.8, 32, 10)
	o.WindDir = num("drct", 0, 360, 1, 0, 1)
	o.WindKmh = num("sknt", 0, 194, 1.852, 0, 10)
	o.GustKmh = num("gust", 0, 194, 1.852, 0, 10)
	o.VisM = num("vsby", 0, 100, 1609.344, 0, 1)
	for i := '1'; i <= '4'; i++ {
		amt := cell("skyc" + string(i))
		base := num("skyl"+string(i), 0, 60000, 0.3048, 0, 1)
		switch amt {
		case missing:
			continue
		case "NSC", "NCD":
			amt = "CLR"
		case "CLR", "SKC", "FEW", "SCT", "BKN", "OVC", "VV":
		default:
			return nil, fmt.Errorf("sky %q", amt)
		}
		o.Clouds, o.CloudsRep = append(o.Clouds, weather.CloudLayer{Amount: amt, BaseM: base}), true
	}
	if err != nil {
		return nil, err
	}
	if wx := cell("wxcodes"); wx != missing {
		for _, code := range strings.Fields(wx) {
			ps, err := present(code)
			if err != nil {
				return nil, err
			}
			o.Present = append(o.Present, ps...)
		}
	}
	return o, nil
}

// METAR present weather: intensity or vicinity, descriptor, phenomena.
var reWx = regexp.MustCompile(`^([-+]|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?((?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)*)$`)

// the words api.weather.gov uses for them
var wxWords = map[string]string{
	"DZ": "drizzle", "RA": "rain", "SN": "snow", "SG": "snow_grains", "IC": "ice_crystals", "PL": "ice_pellets", "GR": "hail", "GS": "snow_pellets", "UP": "unknown",
	"BR": "fog_mist", "FG": "fog", "FU": "smoke", "VA": "volcanic_ash", "DU": "dust", "SA": "sand", "HZ": "haze", "PY": "spray", "PO": "dust_whirls", "SQ": "squalls", "FC": "funnel_cloud", "SS": "sand_storm", "DS": "dust_storm",
}

// present turns one code into the site's form; weather in the vicinity is not
// weather at the station and gives nothing.
func present(code string) ([]weather.Present, error) {
	m := reWx.FindStringSubmatch(code)
	if m == nil || m[2]+m[3] == "" {
		return nil, fmt.Errorf("weather %q", code)
	}
	if m[1] == "VC" {
		return nil, nil
	}
	in := map[string]string{"-": "light", "+": "heavy"}[m[1]]
	var out []weather.Present
	if m[2] == "TS" {
		out = append(out, weather.Present{Intensity: in, Weather: "thunderstorms", Raw: code})
	}
	for p := m[3]; p != ""; p = p[2:] {
		w := wxWords[p[:2]]
		switch {
		case m[2] == "FZ" && (w == "rain" || w == "drizzle"):
			w = "freezing_" + w
		case m[2] == "BL" || m[2] == "DR":
			w = "blowing_" + w
		}
		out = append(out, weather.Present{Intensity: in, Weather: w, Raw: code})
	}
	return out, nil
}
