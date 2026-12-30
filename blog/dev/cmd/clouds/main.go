// Command clouds builds the cloud grid of one past moment from NOAA's public
// archives, or from saved GOES-18 files, and prints what is above each airport.
//
//	go run ./dev/cmd/clouds -time 2026-12-28T22:46:00Z -metar reports.txt -goes dir -cache dir -out grid.bin
//
// Without -goes the satellite files are read from the noaa-goes18 bucket by byte
// range, only the parts over the area. -metar is a file of raw METAR lines.
package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/clouds"
	"github.com/etzelm/blog-in-golang/src/weather/goes"
)

const (
	bucketGOES = "https://noaa-goes18.s3.amazonaws.com/"
	bucketGFS  = "https://noaa-gfs-bdp-pds.s3.amazonaws.com/"
)

type httpFile struct{ url, cache string }

func fetch(url, rng, cache string) ([]byte, error) {
	name := filepath.Join(cache, regexp.MustCompile(`[^A-Za-z0-9._-]+`).ReplaceAllString(strings.TrimPrefix(url, "https://")+"_"+rng, "_"))
	if cache != "" {
		if b, err := os.ReadFile(name); err == nil {
			return b, nil
		}
	}
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	if rng != "" {
		req.Header.Set("Range", rng)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		return nil, fmt.Errorf("%s: HTTP %d", url, resp.StatusCode)
	}
	b, err := io.ReadAll(resp.Body)
	if err == nil && cache != "" {
		err = os.WriteFile(name, b, 0o644)
	}
	return b, err
}

func (f httpFile) ReadAt(off, n int64) ([]byte, error) {
	return fetch(f.url, fmt.Sprintf("bytes=%d-%d", off, off+n-1), f.cache)
}

type localFile struct{ *os.File }

func (f localFile) ReadAt(off, n int64) ([]byte, error) {
	b := make([]byte, n)
	k, err := f.File.ReadAt(b, off)
	if err == io.EOF && k > 0 {
		err = nil
	}
	return b[:k], err
}

var reKey = regexp.MustCompile(`<Key>([^<]+)</Key>`)
var reScan = regexp.MustCompile(`_s(\d{13})`)

func scanStart(name string) time.Time {
	m := reScan.FindStringSubmatch(name)
	if m == nil {
		return time.Time{}
	}
	t, _ := time.Parse("2006002150405", m[1])
	return t
}

// nearest file of a product to t
func find(p clouds.Product, t time.Time, dir, cache string) (interface {
	ReadAt(off, n int64) ([]byte, error)
}, string, error) {
	want := p.Name + "-M"
	pick := func(names []string) string {
		best, d := "", time.Hour
		for _, n := range names {
			if !strings.Contains(n, want) || (p.Band != "" && !strings.Contains(n, p.Band+"_")) {
				continue
			}
			// a scan of this sector takes 2.6 minutes
			if e := scanStart(n).Add(78 * time.Second).Sub(t).Abs(); e < d {
				best, d = n, e
			}
		}
		return best
	}
	if dir != "" {
		files, _ := filepath.Glob(filepath.Join(dir, "*.nc"))
		n := pick(files)
		if n == "" {
			return nil, "", fmt.Errorf("no %s in %s", want, dir)
		}
		f, err := os.Open(n)
		return localFile{f}, n, err
	}
	var names []string
	for _, h := range []time.Duration{-30 * time.Minute, 0, 30 * time.Minute} {
		u := t.Add(h).UTC()
		prefix := fmt.Sprintf("%s/%04d/%03d/%02d/OR_%s-M6%s", p.Name, u.Year(), u.YearDay(), u.Hour(), p.Name, p.Band)
		b, err := fetch(bucketGOES+"?list-type=2&prefix="+prefix, "", "")
		if err != nil {
			return nil, "", err
		}
		for _, m := range reKey.FindAllSubmatch(b, -1) {
			names = append(names, string(m[1]))
		}
	}
	n := pick(names)
	if n == "" {
		return nil, "", fmt.Errorf("no %s near %s", p.Name, t)
	}
	return httpFile{bucketGOES + n, cache}, n, nil
}

var airports = []clouds.Station{{ID: "KBDN", Lat: 44.09, Lon: -121.20}, {ID: "KRDM", Lat: 44.25, Lon: -121.15}}
var elev = map[string]float64{"KBDN": 1055, "KRDM": 938}
var cover = map[string]float64{"FEW": 1.5 / 8, "SCT": 3.5 / 8, "BKN": 6.0 / 8, "OVC": 1, "VV": 1}
var reMetar = regexp.MustCompile(`(?:METAR|SPECI)\s+(K\w{3})\s+(\d{2})(\d{2})(\d{2})Z\s+(.*)`)
var reLayer = regexp.MustCompile(`\b(FEW|SCT|BKN|OVC|VV)(\d{3})\b`)

// stations reads the report nearest in time of each airport
func stations(file string, t time.Time) []clouds.Station {
	var out []clouds.Station
	b, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	for _, s := range airports {
		best := time.Hour
		var got *clouds.Station
		for _, m := range reMetar.FindAllStringSubmatch(string(b), -1) {
			if m[1] != s.ID {
				continue
			}
			d, _ := strconv.Atoi(m[2])
			hh, _ := strconv.Atoi(m[3])
			mm, _ := strconv.Atoi(m[4])
			at := time.Date(t.Year(), t.Month(), d, hh, mm, 0, 0, time.UTC)
			if e := at.Sub(t).Abs(); e < best {
				best = e
				x := s
				body, _, _ := strings.Cut(m[5], "RMK")
				for _, l := range reLayer.FindAllStringSubmatch(body, -1) {
					ft, _ := strconv.Atoi(l[2])
					x.Layers = append(x.Layers, clouds.Reported{Cover: cover[l[1]], BaseM: elev[s.ID] + float64(ft)*30.48})
				}
				if strings.Contains(body, "CLR") {
					x.ClearUpTo = elev[s.ID] + 3658
				}
				got = &x
			}
		}
		if got != nil {
			out = append(out, *got)
		}
	}
	return out
}

// sheet is what the flat sheet of cloud was drawn from before (the satellite
// part of /api/weather, src/weather/satellite.go), for the same moment: the
// infrared picture alone, on its 73 x 38 pixels, at the lowest reported base.
func sheet(s *clouds.Scan, file string, t time.Time, st []clouds.Station) ([]byte, error) {
	bt := make([]byte, goes.Cells)
	for i := range bt {
		row, col := i/goes.Cols, i%goes.Cols
		lat := goes.North - (float64(row)+0.5)/goes.Rows*(goes.North-goes.South)
		lon := goes.West + (float64(col)+0.5)/goes.Cols*(goes.East-goes.West)
		if k := s.IR.On(lat, lon); !math.IsNaN(k) {
			bt[i] = byte(math.Round(math.Max(1, math.Min(255, k-273.15+goes.Offset))))
		}
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	// the report of Bend before t: temperature and wind
	re := regexp.MustCompile(`KBDN \d{2}(\d{2})(\d{2})Z.*? (\d{3}|VRB)(\d{2})(?:G\d+)?KT.* (M?\d{2})/(M?\d{2})? `)
	var tempC, from, knots float64
	ok := false
	for _, m := range re.FindAllStringSubmatch(string(b), -1) {
		hh, _ := strconv.Atoi(m[1])
		mm, _ := strconv.Atoi(m[2])
		at := time.Date(t.Year(), t.Month(), t.Day(), hh, mm, 0, 0, time.UTC)
		if at.After(t.Add(10*time.Minute)) && ok {
			continue
		}
		tempC, _ = strconv.ParseFloat(strings.Replace(m[5], "M", "-", 1), 64)
		from, _ = strconv.ParseFloat(m[3], 64)
		knots, _ = strconv.ParseFloat(m[4], 64)
		ok = true
	}
	if !ok {
		return nil, fmt.Errorf("no report of KBDN with a temperature in %s", file)
	}
	c, err := goes.Classify(bt, tempC+goes.Lapse*elev["KBDN"])
	if err != nil {
		return nil, err
	}
	out := map[string]any{"rows": goes.Rows, "cols": goes.Cols, "north": goes.North, "south": goes.South, "west": goes.West, "east": goes.East, "cover": c.Cover, "mean": c.Mean, "time": s.Time, "fromDeg": from, "kmh": knots * 1.852}
	for _, x := range st {
		low, src := 0.0, ""
		for _, l := range x.Layers {
			if l.Cover >= cover["SCT"] && (src == "" || l.BaseM < low) {
				low, src = l.BaseM, x.ID
			}
		}
		if src != "" {
			out["baseM"], out["baseSrc"] = low, src
			break
		}
	}
	if out["baseM"] == nil && c.TopM != nil {
		out["baseM"], out["baseSrc"] = math.Round(math.Min(12000, math.Max(elev["KRDM"]+3658, *c.TopM))), "estimate"
	}
	return json.Marshal(out)
}

// table is one line a cell: where it is (km), what the satellite says on the line
// of sight to its highest cloud, and the two layers made of it.
func table(s *clouds.Scan, f *clouds.Field) []byte {
	var b bytes.Buffer
	b.WriteString("x,n,top,depth,phase,prob,ir,vis,utop,ubase,utau,ltop,lbase,ltau\n")
	for i := range clouds.N * clouds.N {
		x, n := clouds.MidX+clouds.Axis(i%clouds.N), clouds.MidN-clouds.Axis(i/clouds.N)
		u, l := f.Upper.Cells[i], f.Lower.Cells[i]
		lat, lon := clouds.LatLon(x, n)
		h := float64(max(u.TopM, l.TopM))
		if u.Tau == 0 {
			h = float64(l.TopM)
		}
		fmt.Fprintf(&b, "%.2f,%.2f", x, n)
		for _, r := range []*clouds.Raster{s.Top, s.Depth, s.Phase, s.Prob, s.IR, s.Vis} {
			fmt.Fprintf(&b, ",%.4g", r.Seen(lat, lon, h))
		}
		fmt.Fprintf(&b, ",%.0f,%.0f,%.3g,%.0f,%.0f,%.3g\n", u.TopM, u.BaseM, u.Tau, l.TopM, l.BaseM, l.Tau)
	}
	return b.Bytes()
}

func main() {
	at := flag.String("time", "", "moment, RFC 3339")
	metar := flag.String("metar", "", "file of raw METAR lines")
	dir := flag.String("goes", "", "folder of saved GOES-18 files")
	cache := flag.String("cache", "", "keep downloads here")
	old := flag.String("sheet", "", "also write what the flat sheet was drawn from")
	cells := flag.String("cells", "", "also write what each cell was made from, as CSV")
	out := flag.String("out", "clouds.bin", "result")
	flag.Parse()
	t, err := time.Parse(time.RFC3339, *at)
	if err != nil {
		log.Fatal(err)
	}
	if *cache != "" {
		_ = os.MkdirAll(*cache, 0o755)
	}
	s := &clouds.Scan{}
	alt := clouds.SunAlt(t, 44.06, -121.31)
	for k, p := range clouds.Products {
		if (k == "vis" || k == "depth") && alt < 5 {
			continue
		}
		f, name, err := find(p, t, *dir, *cache)
		if err != nil {
			log.Print(k, ": ", err)
			continue
		}
		r, when, err := clouds.ReadProduct(f, p)
		if err != nil {
			log.Fatal(name, ": ", err)
		}
		s.Set(k, r)
		s.Time = when
	}
	cycle, a, b := clouds.GFSAt(t)
	var prof [2][2]*clouds.Profile
	for i, step := range []int{a, b} {
		u := bucketGFS + clouds.GFSKey(cycle, step)
		idx, err := fetch(u+".idx", "", *cache)
		if err != nil {
			log.Fatal(err)
		}
		if prof[i][0], prof[i][1], err = clouds.ReadProfiles(idx, httpFile{u, *cache}.ReadAt); err != nil {
			log.Fatal(err)
		}
	}
	in := clouds.Input{Scan: s, SunAlt: alt, Air: clouds.Blend(prof[0][0], prof[1][0], t), Upwind: clouds.Blend(prof[0][1], prof[1][1], t)}
	if *metar != "" {
		in.Stations = stations(*metar, t)
	}
	if *old != "" {
		b, err := sheet(s, *metar, t, in.Stations)
		if err == nil {
			err = os.WriteFile(*old, b, 0o644)
		}
		if err != nil {
			log.Fatal(err)
		}
	}
	start := time.Now()
	f := clouds.Compose(in)
	took := time.Since(start)
	if *cells != "" {
		if err := os.WriteFile(*cells, table(s, f), 0o644); err != nil {
			log.Fatal(err)
		}
	}
	body, err := f.Encode(in.Air.Valid)
	if err != nil {
		log.Fatal(err)
	}
	if err := os.WriteFile(*out, body, 0o644); err != nil {
		log.Fatal(err)
	}
	var z bytes.Buffer
	w, _ := gzip.NewWriterLevel(&z, 9)
	_, _ = w.Write(body)
	_ = w.Close()
	fmt.Printf("%s scan %s sun %.1f cover %.2f composed in %s, %d bytes, %d gzipped\n", t.Format(time.RFC3339), f.Time.Format("15:04:05"), alt, f.Cover, took.Round(time.Millisecond), len(body), z.Len())
	fmt.Printf("waves %+v\nupper ice %.2f wind %.0f,%.0f; lower %s broken %.2f ice %.2f wind %.0f,%.0f\n", f.Waves, f.Upper.Ice, f.Upper.U, f.Upper.V, f.Lower.From, f.Lower.Broken, f.Lower.Ice, f.Lower.U, f.Lower.V)
	for _, l := range in.Upwind.Levels {
		b := in.Air.At(l.M)
		fmt.Printf("  %5.0f m west %5.1fC RH%3.0f wind %5.1f,%5.1f | bend %5.1fC RH%3.0f wind %5.1f,%5.1f\n", l.M, l.K-273.15, l.RH, l.U, l.V, b.K-273.15, b.RH, b.U, b.V)
	}
	for _, s := range append(airports, clouds.Station{ID: "SISTERS", Lat: 44.13, Lon: -121.77}, clouds.Station{ID: "WEST", Lat: 44.1, Lon: -122.3}, clouds.Station{ID: "GAP", Lat: 44.1, Lon: -121.5}) {
		fmt.Printf("%-8s upper %v lower %v\n", s.ID, f.Above(s.Lat, s.Lon, true), f.Above(s.Lat, s.Lon, false))
	}
}
