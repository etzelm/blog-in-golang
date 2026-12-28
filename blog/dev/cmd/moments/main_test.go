package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/aurora"
	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

const (
	fixtures  = "../../../src/weather/fixtures"
	committed = "../../../public/terrain/moments"
)

// seen records every file a build opens.
type seen struct {
	fs.FS
	names map[string]bool
}

func (s seen) Open(name string) (fs.File, error) {
	s.names[name] = true
	return s.FS.Open(name)
}

func buildAll(t *testing.T, raw fs.FS) map[string]*moment {
	t.Helper()
	rec := seen{os.DirFS(fixtures), map[string]bool{}}
	files, err := build(rec, raw)
	if err != nil {
		t.Fatal(err)
	}
	// only these fixtures are recordings of the days; ovation-storm.json is
	// constructed
	for n := range rec.names {
		if !slices.Contains([]string{"kp-20240511.json", "firms-viirs-20240910.csv", "firms-modis-20240910.csv", "inversion-20261220.json"}, n) {
			t.Errorf("read fixture %s", n)
		}
	}
	again, err := build(rec, raw)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]*moment{}
	for i, f := range files {
		if !bytes.Equal(f.body, again[i].body) {
			t.Errorf("%s: two builds differ", f.name)
		}
		var m moment
		if err := json.Unmarshal(f.body, &m); err != nil {
			t.Fatal(err)
		}
		if f.name != "index.json" {
			checkDay(t, &m, f.body)
			out[m.ID] = &m
		}
	}
	checkIndex(t, files)
	return out
}

// checkIndex: every day is listed under a name that changes with its content,
// because static files are cached for a year.
func checkIndex(t *testing.T, files []outFile) {
	t.Helper()
	last := files[len(files)-1]
	var index struct {
		Days []struct{ ID, File string }
	}
	if err := json.Unmarshal(last.body, &index); err != nil || last.name != "index.json" || len(index.Days) != len(files)-1 {
		t.Fatalf("%s: %d days, %v", last.name, len(index.Days), err)
	}
	for i, d := range index.Days {
		sum := sha256.Sum256(bytes.TrimSpace(files[i].body))
		if want := d.ID + ".json?v=" + hex.EncodeToString(sum[:])[:10]; d.File != want || files[i].name != d.ID+".json" {
			t.Errorf("%s: listed as %s, want %s", files[i].name, d.File, want)
		}
	}
}

var (
	kinds = []string{recorded, modelled, computed, unknown}
	whats = []string{"temperature", "sky", "skyrest", "visibility", "wind", "smoke", "aurora", "colors", "kp", "fires", "flames", "snow", "river", "inversion", "sunmoon"}
	reISO = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$`)
)

func when(t *testing.T, v any) time.Time {
	t.Helper()
	x, err := time.Parse(time.RFC3339, v.(string))
	if err != nil {
		t.Fatal(err)
	}
	return x
}

// checkDay holds what is true for every day, whatever is on record.
func checkDay(t *testing.T, m *moment, body []byte) {
	t.Helper()
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	zw.Write(body)
	zw.Close()
	if gz.Len() > 60<<10 {
		t.Errorf("%s: %d bytes gzipped", m.ID, gz.Len())
	}
	for _, bad := range []string{`"status"`, `"credit"`, `"snowLevel"`, `"radar"`, `"satellite"`, `"forecast"`, `"fixture"`, "null"} {
		if bytes.Contains(body, []byte(bad)) {
			t.Errorf("%s holds %s", m.ID, bad)
		}
	}
	if !within(m.At, m.From, m.To) || len(m.Frames) == 0 {
		t.Fatalf("%s: opens outside its span", m.ID)
	}
	for i, f := range m.Frames {
		if !reISO.MatchString(f["now"].(string)) {
			t.Errorf("%s: time %v", m.ID, f["now"])
		}
		now, end := when(t, f["now"]), m.To
		if i == 0 && !now.Equal(m.From) {
			t.Errorf("%s: starts at %s", m.ID, now)
		}
		if i+1 < len(m.Frames) {
			end = when(t, m.Frames[i+1]["now"])
		}
		if !end.After(now) || end.Sub(now) > time.Hour {
			t.Errorf("%s: frame %s stands until %s", m.ID, now, end)
		}
		// no record stands past its hour, a report past its two, up to the next frame
		var data, reports []any
		for _, k := range []string{"bend", "inversion", "smoke"} {
			if v, ok := f[k].(map[string]any); ok && v["time"] != nil {
				if k == "smoke" {
					data = append(data, v["time"])
				} else {
					reports = append(reports, v["time"])
				}
			}
		}
		ss, _ := f["stations"].([]any)
		for _, s := range ss {
			reports = append(reports, s.(map[string]any)["time"])
		}
		ss = nil
		if v, ok := f["flow"].(map[string]any); ok {
			ss = append(ss, v["gauges"].([]any)...)
		}
		for _, s := range ss {
			data = append(data, s.(map[string]any)["time"])
		}
		for _, d := range reports {
			if x := when(t, d); x.After(now) || end.Sub(x) > reportHold {
				t.Errorf("%s: frame %s to %s uses a report of %s", m.ID, now, end, x)
			}
		}
		for _, d := range data {
			if x := when(t, d); x.After(now) || end.Sub(x) > hold {
				t.Errorf("%s: frame %s to %s uses a record of %s", m.ID, now, end, x)
			}
		}
	}
	for _, f := range m.Facts {
		if !slices.Contains(whats, f.What) || !slices.Contains(kinds, f.Kind) {
			t.Errorf("%s: %+v", m.ID, f)
		}
		if strings.ContainsAny(f.Text, "-–—") || !strings.HasSuffix(f.Text, ".") || f.Text[:1] != strings.ToUpper(f.Text[:1]) {
			t.Errorf("%s: text %q", m.ID, f.Text)
		}
		if named := f.Source != "" && strings.HasPrefix(f.URL, "https://"); named == (f.Kind == unknown || f.What == "sunmoon") {
			t.Errorf("%s: source of %+v", m.ID, f)
		}
	}
	if !slices.ContainsFunc(m.Facts, func(f fact) bool { return f.What == "sunmoon" && f.Kind == computed }) {
		t.Errorf("%s: sun and moon", m.ID)
	}
	if m.Fires != nil {
		for _, r := range m.Fires.Rows {
			if at := m.From.Add(time.Duration(r[4]) * time.Minute); at.After(m.To) {
				t.Errorf("fire at %s", at)
			}
		}
	}
}

func kindsOf(m *moment) string {
	var out []string
	for _, f := range m.Facts {
		out = append(out, f.What+" "+f.Kind)
	}
	return strings.Join(out, ", ")
}

func checkKinds(t *testing.T, days map[string]*moment, want map[string]string) {
	t.Helper()
	for id, w := range want {
		if got := kindsOf(days[id]); got != w {
			t.Errorf("%s:\n got %s\nwant %s", id, got, w)
		}
	}
}

func TestBuildWithoutArchives(t *testing.T) {
	days := buildAll(t, fstest.MapFS{})
	checkKinds(t, days, map[string]string{
		"2024-05-10": "kp recorded, aurora computed, colors recorded, colors computed, temperature unknown, sky unknown, visibility unknown, wind unknown, smoke unknown, snow unknown, river unknown, sunmoon computed",
		"2024-09-10": "fires recorded, flames computed, fires unknown, temperature unknown, sky unknown, visibility unknown, wind unknown, smoke unknown, snow unknown, river unknown, sunmoon computed",
		"2026-12-20": "inversion computed, temperature recorded, sky recorded, visibility recorded, wind unknown, smoke unknown, snow unknown, river unknown, sunmoon computed",
	})
	// what is unknown is not in the frames either
	for _, f := range append(days["2024-05-10"].Frames, days["2024-09-10"].Frames...) {
		for k := range f {
			if k != "now" && k != "v" && k != "aurora" {
				t.Errorf("%v holds %s", f["now"], k)
			}
		}
	}
	fog := days["2026-12-20"]
	if fog.To.Sub(fog.From) >= 10*time.Minute || fog.Snow != nil {
		t.Errorf("one moment is known: %s to %s", fog.From, fog.To)
	}
	last := fog.Frames[len(fog.Frames)-1]
	if inv := last["inversion"].(map[string]any); inv["kind"] != "fog" || len(last["stations"].([]any)) != 3 {
		t.Errorf("%v", last)
	}
	// the oval's true edge, south of Bend for the whole night, not the edge of
	// the view from Bend that the live answer is held to
	for _, f := range days["2024-05-10"].Frames {
		a := f["aurora"].(map[string]any)
		if want := round(ovalEdge(a["kp"].(float64)), 1); a["edgeLat"] != want || want >= aurora.MinLat || a["visible"] != true {
			t.Errorf("%v: %v, want the edge at %v", f["now"], a, want)
		}
	}
	if len(days["2024-09-10"].Fires.Rows) != 619 {
		t.Errorf("%d fire rows", len(days["2024-09-10"].Fires.Rows))
	}
}

func TestCommittedFilesAreABuild(t *testing.T) {
	buildAll(t, os.DirFS("raw"))
	files, err := build(os.DirFS(fixtures), os.DirFS("raw"))
	if err != nil {
		t.Fatal(err)
	}
	have, err := os.ReadDir(committed)
	if err != nil || len(have) != len(files) {
		t.Errorf("%d committed files, want %d (%v)", len(have), len(files), err)
	}
	for _, f := range files {
		b, err := os.ReadFile(filepath.Join(committed, f.name))
		if err != nil || !bytes.Equal(b, f.body) {
			t.Errorf("%s is not what the tool builds; run go run ./dev/cmd/moments (%v)", f.name, err)
		}
	}
	total := int64(0)
	filepath.WalkDir("raw", func(_ string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			i, _ := d.Info()
			total += i.Size()
		}
		return nil
	})
	if total > rawBudget {
		t.Errorf("%d bytes of raw files", total)
	}
}

// snodasTar is a made up SNODAS tar: 300 mm of snow everywhere.
func snodasTar(t *testing.T, day string) []byte {
	t.Helper()
	var gz bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&gz, gzip.BestSpeed)
	row := bytes.Repeat([]byte{300 >> 8, 300 & 255}, snow.GridCols)
	for range snow.GridRows {
		zw.Write(row)
	}
	zw.Close()
	var out bytes.Buffer
	tw := tar.NewWriter(&out)
	for _, m := range []struct {
		name string
		body []byte
	}{{"us_ssmv11034tS__T0001TTNATS" + day + "05HP001.dat.gz", []byte("other")}, {"us_ssmv11036tS__T0001TTNATS" + day + "05HP001.dat.gz", gz.Bytes()}} {
		if err := tw.WriteHeader(&tar.Header{Name: m.name, Size: int64(len(m.body)), Mode: 0o644, Format: tar.FormatUSTAR}); err != nil {
			t.Fatal(err)
		}
		tw.Write(m.body)
	}
	tw.Close()
	return out.Bytes()
}

// archives answers for every host from testdata/synthetic; what it does not
// have is a 404.
type archives struct {
	t     *testing.T
	tar   []byte
	asked []string
}

func (a *archives) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.asked = append(a.asked, r.URL.String())
	if ua := r.UserAgent(); ua != agent {
		a.t.Errorf("user agent %q", ua)
	}
	q := r.URL.Query()
	name := ""
	switch {
	case strings.HasSuffix(r.URL.Path, "/asos.py"):
		name = "asos-" + q.Get("station") + ".csv"
	case strings.HasSuffix(r.URL.Path, "hms_smoke20240910.kml"):
		name = "hms-20240910.kml"
	case strings.HasSuffix(r.URL.Path, ".kml") && !strings.HasSuffix(r.URL.Path, "20261221.kml"):
		name = "hms-empty.kml"
	case strings.HasSuffix(r.URL.Path, "SNODAS_20240510.tar"):
		http.ServeContent(w, r, "x.tar", time.Time{}, bytes.NewReader(a.tar))
		return
	case strings.Contains(r.URL.Path, "/awdbRestApi/"):
		name = "snotel-" + q.Get("beginDate")[:4] + ".json"
	case strings.Contains(r.URL.Path, "/hydro_download"):
		name = "owrd-" + q.Get("station_nbr") + ".tsv"
	}
	b, err := os.ReadFile(path.Join("testdata/synthetic", name))
	if name == "" || err != nil {
		http.Error(w, "no such file", http.StatusNotFound)
		return
	}
	w.Write(b)
}

// rewrite sends every request to the test server instead of the archives
type rewrite struct{ base string }

func (r rewrite) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Scheme != "https" {
		return nil, http.ErrNotSupported
	}
	req2 := req.Clone(req.Context())
	req2.URL.Scheme, req2.URL.Host = "http", strings.TrimPrefix(r.base, "http://")
	return http.DefaultTransport.RoundTrip(req2)
}

func TestFetchThenBuild(t *testing.T) {
	a := &archives{t: t, tar: snodasTar(t, "20240510")}
	srv := httptest.NewServer(a)
	defer srv.Close()
	c := &http.Client{Transport: rewrite{srv.URL}}
	dir := t.TempDir()
	var out, errb bytes.Buffer
	if run([]string{"-fetch", dir}, &out, &errb, c, 0) != 0 {
		t.Fatal(errb.String())
	}
	// one line per file that was not available
	want := []string{"2024-05-10/asos-6K5.csv: no records", "2024-05-10/asos-S39.csv: HTTP 404", "2024-05-10/owrd-14056500.tsv: HTTP 404",
		"2024-09-10/asos-RDM.csv: no records", "2026-12-20/hms-smoke-20261221.kml: HTTP 404", "2026-12-20/snodas-20261220.bin.gz: HTTP 404"}
	lines := strings.Split(strings.TrimSpace(errb.String()), "\n")
	for _, w := range want {
		if !slices.ContainsFunc(lines, func(l string) bool { return strings.HasPrefix(l, w) }) {
			t.Errorf("no line %q in\n%s", w, errb.String())
		}
	}
	if !strings.Contains(out.String(), strconv.Itoa(len(lines))+" not available") {
		t.Errorf("%d lines, %s", len(lines), out.String())
	}

	// the snow model of the evening before each day
	for _, d := range []string{"20240510", "20240909", "20261220"} {
		if !slices.ContainsFunc(a.asked, func(u string) bool { return strings.Contains(u, "SNODAS_"+d) }) {
			t.Errorf("SNODAS not asked for %s", d)
		}
	}

	days := buildAll(t, os.DirFS(dir))
	checkKinds(t, days, map[string]string{
		"2024-05-10": "kp recorded, aurora computed, colors recorded, colors computed, temperature recorded, sky recorded, visibility recorded, wind recorded, smoke recorded, snow modelled, river recorded, sunmoon computed",
		"2024-09-10": "fires recorded, flames computed, fires unknown, temperature recorded, sky recorded, visibility recorded, wind recorded, smoke recorded, snow unknown, river recorded, sunmoon computed",
		// one smoke file and the snow model are missing
		"2026-12-20": "inversion computed, temperature recorded, sky recorded, visibility recorded, wind recorded, smoke unknown, snow computed, river recorded, sunmoon computed",
	})
	if fog := days["2026-12-20"]; fog.To.Sub(fog.From) != 24*time.Hour || len(fog.Frames) < 48 {
		t.Errorf("%s to %s, %d frames", fog.From, fog.To, len(fog.Frames))
	}
	for id, src := range map[string]string{"2024-05-10": "snodas", "2026-12-20": "snotel"} {
		if days[id].Snow["source"] != src {
			t.Errorf("%s: snow %v", id, days[id].Snow["source"])
		}
	}
	at := func(id, now string) map[string]any {
		for _, f := range days[id].Frames {
			if f["now"] == now {
				return f
			}
		}
		t.Fatalf("%s: no frame at %s", id, now)
		return nil
	}
	fire := at("2024-09-10", "2024-09-10T17:00:00Z")
	if s := fire["smoke"].(map[string]any); s["density"] != "heavy" || s["bend"] != "heavy" || s["coverage"] != 1.0 || s["time"] != "2024-09-10T17:00:00Z" {
		t.Errorf("smoke %v", s)
	}
	if at("2024-09-10", "2024-09-10T18:00:00Z")["smoke"] != nil || at("2024-09-10", "2024-09-10T14:00:00Z")["smoke"] != nil {
		t.Error("smoke outside the hours of its images")
	}
	// the station's gap from 05:55 to 08:55 is empty from 07:55 on
	if at("2024-09-10", "2024-09-10T06:00:00Z")["bend"] == nil || at("2024-09-10", "2024-09-10T07:55:00Z")["bend"] != nil {
		t.Error("the gap in the station's reports")
	}

	// a second run asks only for what is missing
	n := len(a.asked)
	out.Reset()
	run([]string{"-fetch", dir}, &out, &errb, c, 0)
	if again := len(a.asked) - n; again != len(lines) || !strings.HasPrefix(out.String(), "0 files saved") {
		t.Errorf("%d requests again, %s", again, out.String())
	}
}

func TestRun(t *testing.T) {
	var out, errb bytes.Buffer
	if run([]string{"-nope"}, &out, &errb, nil, 0) != 2 {
		t.Error("usage")
	}
	dir := t.TempDir()
	args := []string{"-fixtures", fixtures, "-raw", filepath.Join(dir, "none"), "-out", filepath.Join(dir, "out")}
	if run(args, &out, &errb, nil, 0) != 0 {
		t.Fatal(errb.String())
	}
	if run([]string{"-fixtures", dir, "-out", filepath.Join(dir, "out")}, &out, &errb, nil, 0) != 1 {
		t.Error("built without the recorded files")
	}
	// a damaged raw file stops the build
	bad := fstest.MapFS{"2024-05-10/asos-BDN.csv": {Data: []byte("<html>")}}
	if _, err := build(os.DirFS(fixtures), bad); err == nil {
		t.Error("accepted a page as station reports")
	}
}
