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
