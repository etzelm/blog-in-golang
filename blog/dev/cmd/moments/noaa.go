package main

import (
	"bufio"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather"
)

// The same airport reports from NOAA itself, for when the Mesonet does not
// answer: the hourly climate network (GHCNh, one file per station and year)
// and, for a day not long ago, the Aviation Weather Center. The rows are saved
// as they are; build does not read them yet.

const (
	urlGHCNhList = "https://www.ncei.noaa.gov/oa/global-historical-climatology-network/hourly/doc/ghcnh-station-list.txt"
	urlGHCNh     = "https://www.ncei.noaa.gov/oa/global-historical-climatology-network/hourly/access/by-year/%d/psv/GHCNh_%s_%d.psv"
	urlAWC       = "https://aviationweather.gov/api/data/metar?ids=KBDN,KRDM,K6K5,KS39&format=json&hours=%d&date=%s"
	// a station that reports every five minutes fills some 50 MB a year
	maxYear = 200 << 20
	// km between the site's position of an airport and the list's
	nearKm  = 4
	awcFile = "awc-metar.json"
)

func ghcnFile(id string) string { return "ghcnh-" + id + ".psv" }

// skyless: a file saved before the sky columns were known by name.
func skyless(b []byte) bool {
	head, _, _ := strings.Cut(string(b), "\n")
	return !strings.Contains(strings.ToLower(head), "|sky_")
}

// lines reads a long answer line by line and keeps the wanted ones.
func (p puller) lines(url string, keep func(string) bool) ([]string, error) {
	resp, err := p.open(url, "")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	sc := bufio.NewScanner(http.MaxBytesReader(nil, resp.Body, maxYear))
	sc.Buffer(nil, 1<<20)
	var out []string
	for sc.Scan() {
		if l := strings.TrimRight(sc.Text(), "\r"); keep(l) {
			out = append(out, l)
		}
	}
	return out, sc.Err()
}

// ghcnID finds the network's id of an airport by where it stands.
func ghcnID(list []string, st weather.Station) string {
	best, least := "", float64(nearKm)
	for _, l := range list {
		f := strings.Fields(l)
		if len(f) < 3 {
			continue
		}
		lat, e1 := strconv.ParseFloat(f[1], 64)
		lon, e2 := strconv.ParseFloat(f[2], 64)
		if e1 != nil || e2 != nil {
			continue
		}
		km := 111.2 * math.Hypot(lat-st.Lat, (lon-st.Lon)*math.Cos(st.Lat*math.Pi/180))
		if slices.Contains(f[3:], st.ID) {
			km = 0
		}
		if km < least {
			best, least = f[0], km
		}
	}
	return best
}

// what is kept of a row: when, and the columns the site reads, with their
// quality and report type
var reGHCN = regexp.MustCompile(`(?i)^(station(_id|_name)?|date|year|month|day|hour|minute|(temperature|dew_point_temperature|wind_direction|wind_speed|wind_gust|visibility|pres_wx_\w+?\d)(_quality_code|_report_type)?|sky_\w+|ceiling\w*|remarks?)$`)

// ghcnTime reads a row's time, UTC, from its parts or its date.
func ghcnTime(col map[string]int, f []string) (time.Time, bool) {
	if i, ok := col["date"]; ok {
		for _, form := range []string{"2006-01-02T15:04:05", "2006-01-02T15:04", "2006-01-02 15:04:05", "2006-01-02 15:04"} {
			if t, err := time.Parse(form, strings.TrimSuffix(f[i], "Z")); err == nil {
				return t, true
			}
		}
	}
	var n [5]int
	for i, k := range []string{"year", "month", "day", "hour", "minute"} {
		j, ok := col[k]
		if !ok {
			return time.Time{}, false
		}
		v, err := strconv.Atoi(strings.TrimSpace(f[j]))
		if err != nil {
			return time.Time{}, false
		}
		n[i] = v
	}
	return time.Date(n[0], time.Month(n[1]), n[2], n[3], n[4], 0, 0, time.UTC), true
}

// getGHCNh saves an airport's rows of the day's hours.
func getGHCNh(p puller, d day, id string) ([]byte, error) {
	i := slices.IndexFunc(weather.Stations, func(s weather.Station) bool { return s.ID == "K"+id })
	list, err := p.once(urlGHCNhList, func(string) bool { return true })
	if err != nil {
		return nil, err
	}
	name := ghcnID(list, weather.Stations[i])
	if name == "" {
		return nil, errors.New("not in the station list")
	}
	// one file serves every day of its year
	var col map[string]int
	var keep []int
	n := 0
	year := d.From.Year()
	rows, err := p.once(fmt.Sprintf(urlGHCNh, year, name, year), func(l string) bool {
		f := strings.Split(l, "|")
		if col == nil {
			col, n = map[string]int{}, len(f)
			for i, h := range f {
				col[strings.ToLower(strings.TrimSpace(h))] = i
			}
			return true
		}
		if len(f) != n {
			return false
		}
		t, ok := ghcnTime(col, f)
		return ok && slices.ContainsFunc(days, func(d day) bool { return within(t, d.From.Add(-hold), d.To) })
	})
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, errNoRows
	}
	head := strings.Split(rows[0], "|")
	at := map[string]int{}
	for i, h := range head {
		h = strings.TrimSpace(h)
		at[strings.ToLower(h)] = i
		if reGHCN.MatchString(h) {
			keep = append(keep, i)
		}
	}
	cut := func(l string) string {
		f := strings.Split(l, "|")
		var out []string
		for _, i := range keep {
			out = append(out, f[i])
		}
		return strings.Join(out, "|")
	}
	kind, typed := at["temperature_report_type"]
	var full, all []string
	last := time.Time{}
	for _, l := range rows[1:] {
		f := strings.Split(l, "|")
		t, _ := ghcnTime(at, f)
		if !within(t, d.From.Add(-hold), d.To) {
			continue
		}
		// the reports themselves (FM15, FM16), not the values of every five minutes
		if typed && strings.Contains(strings.ReplaceAll(f[kind], "-", ""), "FM1") {
			full = append(full, cut(l))
		}
		if t.Sub(last) >= 15*time.Minute {
			all, last = append(all, cut(l)), t
		}
	}
	if len(full) == 0 {
		full = all
	}
	if len(full) == 0 {
		return nil, errNoRows
	}
	return []byte(strings.Join(append([]string{cut(rows[0])}, full...), "\n") + "\n"), nil
}

// getAWC saves the reports of all four airports of a day the Aviation Weather
// Center still holds.
func getAWC(p puller, d day) ([]byte, error) {
	b, err := p.get(fmt.Sprintf(urlAWC, int(d.To.Sub(d.From.Add(-hold)).Hours()), d.To.Format("20060102_150405Z")))
	if err != nil {
		return nil, err
	}
	if s := strings.TrimSpace(string(b)); s == "" || s == "[]" {
		return nil, errNoRows
	} else if !strings.HasPrefix(s, "[") {
		return nil, errors.New("awc: not a list of reports")
	}
	return b, nil
}

// ghcnhMax: rows of one saved file.
const ghcnhMax = 2000

var reSky = regexp.MustCompile(`^(CLR|SKC|NSC|NCD|FEW|SCT|BKN|OVC|VV)`)

// parseGHCNh reads the saved rows of one airport: degrees C, m/s, km and
// metres. A value that NOAA's checks call suspect or wrong (2, 3, 6, 7) is left
// out; a value that is no number rejects the whole file.
func parseGHCNh(body []byte, id string) ([]*weather.Obs, error) {
	lines := strings.Split(strings.TrimRight(string(body), "\n"), "\n")
	head := strings.Split(lines[0], "|")
	col := map[string]int{}
	var bases []string
	for i, h := range head {
		h = strings.ToLower(h)
		col[h] = i
		if strings.HasPrefix(h, "sky_") && strings.Contains(h, "baseht") && !strings.HasSuffix(h, "_code") && !strings.HasSuffix(h, "_type") {
			bases = append(bases, h)
		}
	}
	for _, need := range []string{"date", "temperature", "dew_point_temperature", "wind_direction", "wind_speed", "wind_gust", "visibility"} {
		if _, ok := col[need]; !ok {
			return nil, fmt.Errorf("ghcnh: no column %s", need)
		}
	}
	if len(lines) > ghcnhMax {
		return nil, errors.New("ghcnh: too many rows")
	}
	var out []*weather.Obs
	for n, l := range lines[1:] {
		f := strings.Split(l, "|")
		if len(f) != len(head) {
			return nil, fmt.Errorf("ghcnh: row %d is cut off", n+1)
		}
		t, ok := ghcnTime(col, f)
		if !ok {
			return nil, fmt.Errorf("ghcnh: row %d: no time", n+1)
		}
		var err error
		cell := func(name string) string {
			if i, ok := col[name+"_quality_code"]; ok && strings.ContainsAny(f[i], "2367") {
				return ""
			}
			if i, ok := col[name]; ok {
				return strings.TrimSpace(f[i])
			}
			return ""
		}
		num := func(name string, lo, hi, k, round float64) *float64 {
			s := cell(name)
			if s == "" || err != nil {
				return nil
			}
			v, e := strconv.ParseFloat(s, 64)
			if e != nil || !(v >= lo && v <= hi) {
				err = fmt.Errorf("ghcnh: row %d: %s %q", n+1, name, s)
				return nil
			}
			v = math.Round(v*k*round) / round
			return &v
		}
		o := &weather.Obs{Station: "K" + id, Time: t, Clouds: []weather.CloudLayer{}, Present: []weather.Present{}, Auto: true}
		o.TempC = num("temperature", -60, 60, 1, 10)
		o.DewC = num("dew_point_temperature", -80, 40, 1, 10)
		o.WindKmh = num("wind_speed", 0, 100, 3.6, 10)
		o.GustKmh = num("wind_gust", 0, 100, 3.6, 10)
		o.VisM = num("visibility", 0, 161, 1000, 1)
		// 999: from changing directions, or none that was reported
		if cell("wind_direction") != "999" {
			o.WindDir = num("wind_direction", 0, 360, 1, 1)
		}
		for _, b := range bases {
			amt := reSky.FindString(cell(strings.Replace(b, "_baseht", "", 1)))
			if amt == "" {
				continue
			}
			if amt == "NSC" || amt == "NCD" {
				amt = "CLR"
			}
			o.Clouds, o.CloudsRep = append(o.Clouds, weather.CloudLayer{Amount: amt, BaseM: num(b, 0, 20000, 1, 1)}), true
		}
		for _, k := range []string{"pres_wx_au1", "pres_wx_au2", "pres_wx_au3"} {
			code, _, _ := strings.Cut(cell(k), ":")
			if code == "" {
				continue
			}
			ps, e := present(code)
			if e != nil {
				return nil, fmt.Errorf("ghcnh: row %d: %w", n+1, e)
			}
			o.Present = append(o.Present, ps...)
		}
		if err != nil {
			return nil, err
		}
		// Fog means sight under a kilometre. The archive has 6.4 km for some
		// reports that say 1/4 mile, so a fog report with more is not believed.
		if o.VisM != nil && *o.VisM >= 1000 && slices.ContainsFunc(o.Present, func(p weather.Present) bool { return p.Raw == "FG" }) {
			o.VisM = nil
		}
		// No sight and no weather: the sensor was out, and fog would seem gone.
		// The report before stands instead.
		if o.VisM == nil && len(o.Present) == 0 {
			continue
		}
		if len(out) > 0 && !o.Time.After(out[len(out)-1].Time) {
			if o.Time.Before(out[len(out)-1].Time) {
				return nil, fmt.Errorf("ghcnh: row %d: out of order", n+1)
			}
			out = out[:len(out)-1] // a corrected report of the same minute
		}
		out = append(out, o)
	}
	return out, nil
}
