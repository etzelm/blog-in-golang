package main

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	neturl "net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather"
	"github.com/etzelm/blog-in-golang/src/weather/flow"
	"github.com/etzelm/blog-in-golang/src/weather/smoke"
	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

const (
	agent = "terrain-moments/1.0 (one-time archive download)"
	// the national smoke file of a busy fire day is a few MB, a whole SNODAS
	// tar (a server that ignores Range) 16 to 22 MB
	maxBody = 32 << 20
	// what the raw files of all days together should stay under
	rawBudget = 200 << 10

	urlASOS = "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?station=%s&data=%s&year1=%d&month1=%d&day1=%d&year2=%d&month2=%d&day2=%d&tz=Etc%%2FUTC&format=onlycomma&latlon=no&elev=no&missing=M&trace=T&direct=no&report_type=3&report_type=4"
)

// puller asks one thing at a time, with a pause before each request.
type puller struct {
	c     *http.Client
	pause time.Duration
	// hosts that could not be reached, and answers that serve several files
	down map[string]int
	kept map[string][]string
}

// once keeps the wanted lines of an answer for the next file that needs them.
func (p puller) once(url string, keep func(string) bool) ([]string, error) {
	if l, ok := p.kept[url]; ok {
		return l, nil
	}
	l, err := p.lines(url, keep)
	if err == nil {
		p.kept[url] = l
	}
	return l, err
}

// open sends one request. A host that did not answer three times in a row is
// not asked again.
func (p puller) open(url, byteRange string) (*http.Response, error) {
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	host := req.URL.Host
	if p.down[host] >= 3 {
		return nil, fmt.Errorf("%s: does not answer, not asked again", host)
	}
	time.Sleep(p.pause)
	req.Header.Set("User-Agent", agent)
	if byteRange != "" {
		req.Header.Set("Range", byteRange)
	}
	resp, err := p.c.Do(req)
	if err != nil {
		p.down[host]++
		var ue *neturl.Error
		if errors.As(err, &ue) { // without the long address
			err = fmt.Errorf("%s: %w", host, ue.Err)
		}
		return nil, err
	}
	p.down[host] = 0
	return resp, nil
}

func (p puller) do(url, byteRange string) (*http.Response, []byte, error) {
	resp, err := p.open(url, byteRange)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	switch {
	case err != nil:
		return nil, nil, err
	case len(b) > maxBody:
		return nil, nil, errors.New("answer too large")
	case resp.StatusCode != http.StatusOK && (byteRange == "" || resp.StatusCode != http.StatusPartialContent):
		return nil, nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return resp, b, nil
}

func (p puller) get(url string) ([]byte, error) {
	_, b, err := p.do(url, "")
	return b, err
}

// job is one raw file: how to get it, checked and cut to what is needed.
type job struct {
	name string
	get  func(puller) ([]byte, error)
	// true for a saved file that has to be asked for again
	old func([]byte) bool
}

func jobs(d day) []job {
	var js []job
	for _, id := range asosStations {
		js = append(js, job{name: asosFile(id), get: func(p puller) ([]byte, error) { return getASOS(p, d, id) }})
	}
	for _, id := range asosStations {
		js = append(js, job{name: ghcnFile(id), get: func(p puller) ([]byte, error) { return getGHCNh(p, d, id) }, old: skyless})
	}
	if d.Recent {
		js = append(js, job{name: awcFile, get: func(p puller) ([]byte, error) { return getAWC(p, d) }})
	}
	for _, day := range d.Smoke {
		js = append(js, job{name: smokeFile(day), get: func(p puller) ([]byte, error) { return getSmoke(p, d, day) }})
	}
	if !d.Snodas.IsZero() {
		js = append(js, job{name: snotelFile, get: func(p puller) ([]byte, error) { return getSnotel(p, d) }},
			job{name: snodasFile(d.Snodas), get: func(p puller) ([]byte, error) { return getSnodas(p, d.Snodas) }})
	}
	for _, id := range owrdGauges() {
		js = append(js, job{name: owrdFile(id), get: func(p puller) ([]byte, error) { return getOWRD(p, d, id) }})
	}
	return js
}

// pull saves every raw file that is not there yet. One that cannot be had is
// named in one line and left out; a later run asks for it again.
func pull(c *http.Client, dir string, pause time.Duration, stdout, stderr io.Writer) {
	p := puller{c, pause, map[string]int{}, map[string][]string{}}
	saved, had, failed, total := 0, 0, 0, 0
	for _, d := range days {
		sub := filepath.Join(dir, d.ID)
		if err := os.MkdirAll(sub, 0o755); err != nil {
			fmt.Fprintln(stderr, err)
			return
		}
		for _, j := range jobs(d) {
			name := filepath.Join(sub, j.name)
			if b, err := os.ReadFile(name); err == nil && (j.old == nil || !j.old(b)) {
				had, total = had+1, total+len(b)
				continue
			}
			b, err := j.get(p)
			if err == nil {
				err = os.WriteFile(name, b, 0o644)
			}
			if err != nil {
				failed++
				fmt.Fprintf(stderr, "%s/%s: %s\n", d.ID, j.name, strings.Join(strings.Fields(err.Error()), " "))
				continue
			}
			saved, total = saved+1, total+len(b)
			fmt.Fprintf(stdout, "%s/%s: %d bytes\n", d.ID, j.name, len(b))
		}
	}
	fmt.Fprintf(stdout, "%d files saved, %d already there, %d not available, %d KB in all\n", saved, had, failed, total>>10)
	if total > rawBudget {
		fmt.Fprintf(stderr, "the raw files are over %d KB; look before committing them\n", rawBudget>>10)
	}
}

var errNoRows = errors.New("no records for these hours")

func getASOS(p puller, d day, id string) ([]byte, error) {
	a, b := d.From.Add(-hold), d.To.AddDate(0, 0, 1) // the last day is not included
	body, err := p.get(fmt.Sprintf(urlASOS, id, strings.Join(asosFields, "&data="), a.Year(), int(a.Month()), a.Day(), b.Year(), int(b.Month()), b.Day()))
	if err != nil {
		return nil, err
	}
	// cut to the hours of the day first; the header line has no time and stays
	lines := strings.Split(strings.TrimSpace(strings.ReplaceAll(string(body), "\r", "")), "\n")
	at := slices.Index(strings.Split(lines[0], ","), "valid")
	if at < 0 {
		return nil, errors.New("asos: not a table of reports")
	}
	out := lines[:1:1]
	for _, l := range lines[1:] {
		f := strings.Split(l, ",")
		if len(f) <= at {
			return nil, errors.New("asos: a row is cut off")
		}
		t, err := time.Parse(asosTime, f[at])
		if err != nil {
			return nil, err
		}
		if within(t, a, d.To) {
			out = append(out, l)
		}
	}
	if len(out) == 1 {
		return nil, errNoRows
	}
	body = []byte(strings.Join(out, "\n") + "\n")
	_, err = parseASOS(body, id)
	return body, err
}

func getSnotel(p puller, d day) ([]byte, error) {
	from, to := d.From.Add(-snow.MaxReadingAge), d.From
	if d.Temps {
		to = d.To
	}
	body, err := p.get(weather.SnotelURL(from, to, d.Temps))
	if err != nil {
		return nil, err
	}
	n := 0
	out, err := filterAWDB(body, func(site, element string, t time.Time) bool {
		ok := false
		switch element {
		case "SNWD": // read once, at the start of the day
			ok = within(t, from, d.From)
		case "TOBS":
			high := slices.ContainsFunc(snow.TempSites, func(s snow.Site) bool { return s.Triplet == site })
			ok = d.Temps && high && within(t, d.From.Add(-hold), d.To)
		}
		if ok {
			n++
		}
		return ok
	})
	if err != nil {
		return nil, err
	}
	if n == 0 {
		return nil, errNoRows
	}
	return append(out, '\n'), nil
}

func getOWRD(p puller, d day, id string) ([]byte, error) {
	body, err := p.get(weather.OWRDURL(id, d.From.Add(-hold).In(flow.PST), d.To.In(flow.PST).AddDate(0, 0, 1)))
	if err != nil {
		return nil, err
	}
	// the hourly rows are enough
	out := filterOWRD(body, func(t time.Time) bool {
		return t.Minute() == 0 && within(t, d.From.Add(-hold), d.To)
	})
	r, ok, err := flow.ParseOWRD(out)
	switch {
	case err != nil:
		return nil, err
	case !ok:
		return nil, errNoRows
	case r.ID != id:
		return nil, fmt.Errorf("the answer is for gauge %q", r.ID)
	}
	return out, nil
}

// getSmoke keeps the polygons near the box that count during the day, cut to
// the box with its margin. A file without any is kept too: it says that the
// analysts drew no smoke here.
func getSmoke(p puller, d day, utcDay time.Time) ([]byte, error) {
	body, err := p.get(weather.HMSURL(utcDay))
	if err != nil {
		return nil, err
	}
	ps, err := weather.NearSmoke(body)
	if err != nil {
		return nil, err
	}
	var out strings.Builder
	out.WriteString("<kml><Document>\n")
	for _, s := range ps {
		if s.Start.After(d.To) || !s.End.Add(hold).After(d.From) {
			continue
		}
		outer := clip(s.Outer, weather.SmokeKeep())
		if len(outer) < 3 {
			continue
		}
		stamp := func(t time.Time) string {
			return fmt.Sprintf("%04d%03d %02d%02d UTC", t.Year(), t.YearDay(), t.Hour(), t.Minute())
		}
		fmt.Fprintf(&out, "<Placemark><description>Start Time: %s End Time: %s Density: %s</description><Polygon><outerBoundaryIs>%s</outerBoundaryIs>", stamp(s.Start), stamp(s.End), smoke.Names[s.Density], kmlRing(outer))
		for _, h := range s.Inner {
			if h = clip(h, weather.SmokeKeep()); len(h) >= 3 {
				fmt.Fprintf(&out, "<innerBoundaryIs>%s</innerBoundaryIs>", kmlRing(h))
			}
		}
		out.WriteString("</Polygon></Placemark>\n")
	}
	out.WriteString("</Document></kml>\n")
	b := []byte(out.String())
	_, err = weather.NearSmoke(b)
	return b, err
}

func kmlRing(r [][2]float64) string {
	c := make([]string, len(r))
	for i, p := range r {
		c[i] = strconv.FormatFloat(round(p[0], 4), 'f', -1, 64) + "," + strconv.FormatFloat(round(p[1], 4), 'f', -1, 64)
	}
	return "<LinearRing><coordinates>" + strings.Join(c, " ") + "</coordinates></LinearRing>"
}

// clip cuts a ring (lon, lat) to a box, one side after the other (Sutherland
// and Hodgman). Inside the box nothing changes.
func clip(r [][2]float64, b smoke.Box) [][2]float64 {
	for _, side := range []struct {
		axis        int
		limit, sign float64
	}{{0, b.West, 1}, {0, b.East, -1}, {1, b.South, 1}, {1, b.North, -1}} {
		in := func(p [2]float64) bool { return (p[side.axis]-side.limit)*side.sign >= 0 }
		var out [][2]float64
		for i, q := range r {
			p := r[(i+len(r)-1)%len(r)]
			if in(p) != in(q) {
				f := (side.limit - p[side.axis]) / (q[side.axis] - p[side.axis])
				out = append(out, [2]float64{p[0] + f*(q[0]-p[0]), p[1] + f*(q[1]-p[1])})
			}
			if in(q) {
				out = append(out, q)
			}
		}
		r = out
	}
	return r
}

// ranged reads parts of a file, for snow.Find.
type ranged struct {
	p     puller
	url   string
	whole []byte // all of it, from a server that ignores Range
}

func (r *ranged) ReadAt(off, n int64) ([]byte, error) {
	if r.whole == nil {
		resp, b, err := r.p.do(r.url, fmt.Sprintf("bytes=%d-%d", off, off+n-1))
		if err != nil {
			return nil, err
		}
		if resp.StatusCode == http.StatusPartialContent {
			if !strings.HasPrefix(resp.Header.Get("Content-Range"), fmt.Sprintf("bytes %d-", off)) || int64(len(b)) > n {
				return nil, errors.New("the server sent another range")
			}
			return b, nil
		}
		r.whole = b
	}
	size := int64(len(r.whole))
	return r.whole[min(off, size):min(off+n, size)], nil
}

func getSnodas(p puller, utcDay time.Time) ([]byte, error) {
	h, data, err := snow.Find(&ranged{p: p, url: weather.SnodasURL(utcDay)}, snow.IsDepth)
	if err != nil {
		return nil, err
	}
	valid, err := snow.ValidTime(h.Name)
	if err != nil {
		return nil, err
	}
	if !valid.Equal(utcDay.Add(snodasHour)) {
		return nil, fmt.Errorf("the grid is for %s", valid.Format(asosTime))
	}
	box, err := snow.DecodeBox(data, valid)
	if err != nil {
		return nil, err
	}
	raw := make([]byte, 0, len(box.MM)*2)
	for _, v := range box.MM {
		raw = binary.BigEndian.AppendUint16(raw, uint16(v))
	}
	var out bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&out, gzip.BestCompression)
	if _, err := zw.Write(raw); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
