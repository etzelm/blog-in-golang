package weather

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	gz "github.com/gin-contrib/gzip"
	"github.com/gin-gonic/gin"
)

func read(t *testing.T, p string) []byte {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestParseRecordedObservations(t *testing.T) {
	o, err := parseObs(read(t, "fixtures/obs-KBDN.json"))
	if err != nil {
		t.Fatal(err)
	}
	if o.Station != "KBDN" || *o.TempC != 3 || *o.WindDir != 210 || *o.WindKmh != 18.36 || !o.Auto || !o.CloudsRep || len(o.Clouds) != 0 {
		t.Fatalf("KBDN: %+v", o)
	}
	r, err := parseObs(read(t, "fixtures/obs-KRDM.json"))
	if err != nil || r.Text != "Mostly Cloudy" || len(r.Clouds) != 1 || r.Clouds[0].Amount != "BKN" || *r.Clouds[0].BaseM != 3350 {
		t.Fatalf("KRDM: %v %+v", err, r)
	}
	for _, id := range []string{"K6K5", "KS39"} {
		if _, err := parseObs(read(t, "fixtures/obs-"+id+".json")); err != nil {
			t.Fatalf("%s: %v", id, err)
		}
	}
	if b, err := decodeObs(read(t, "fixtures/obs-KBDN.json")); err != nil || !bytes.Contains(b, []byte(`"station":"KBDN"`)) {
		t.Fatalf("decodeObs: %v %s", err, b)
	}
}

func TestParseObservationRejects(t *testing.T) {
	good := string(read(t, "fixtures/obs-KBDN.json"))
	cases := map[string]string{
		"json":      `{"properties":`,
		"station":   strings.Replace(good, "stations/KBDN", "stations/../x", 1),
		"time":      strings.Replace(good, "2026-12-27T00:35:00+00:00", "yesterday", 1),
		"unit":      strings.Replace(good, `"wmoUnit:degC"`, `"wmoUnit:degF"`, 1),
		"text":      strings.Replace(good, `"textDescription": ""`, `"textDescription": "<script>"`, 1),
		"layers":    strings.Replace(good, `"cloudLayers": []`, `"cloudLayers": [{"base":{"unitCode":"wmoUnit:m","value":1},"amount":"LOTS"}]`, 1),
		"weather":   strings.Replace(good, `"presentWeather": []`, `"presentWeather": [{"weather":"Rain!"}]`, 1),
		"intensity": strings.Replace(good, `"presentWeather": []`, `"presentWeather": [{"intensity":"extreme","weather":"rain"}]`, 1),
		"range":     strings.Replace(good, `"value": 3,`, `"value": 300,`, 1),
		"many":      strings.Replace(good, `"cloudLayers": []`, `"cloudLayers": [`+strings.Repeat(`{"base":{"unitCode":"wmoUnit:m","value":1},"amount":"FEW"},`, 8)+`{"base":{"unitCode":"wmoUnit:m","value":1},"amount":"FEW"}]`, 1),
		"base":      strings.Replace(good, `"cloudLayers": []`, `"cloudLayers": [{"base":{"unitCode":"wmoUnit:ft","value":1},"amount":"FEW"}]`, 1),
	}
	for name, body := range cases {
		if body == good {
			t.Fatalf("%s: replacement did not apply", name)
		}
		if _, err := parseObs([]byte(body)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	q := strings.Replace(good, `"qualityControl": "V"`, `"qualityControl": "X"`, 1)
	if o, err := parseObs([]byte(q)); err != nil || o.TempC != nil {
		t.Fatalf("QC X must drop the value: %v %+v", err, o)
	}
	pw := strings.Replace(good, `"presentWeather": []`, `"presentWeather": [{"intensity":"light","modifier":null,"weather":"snow","rawString":"-SN"}]`, 1)
	if o, err := parseObs([]byte(pw)); err != nil || precipOf(o).Kind != "snow" || precipOf(o).Intensity != "light" {
		t.Fatalf("present weather: %v", err)
	}
}

func TestParseRecordedGrid(t *testing.T) {
	g, err := parseGrid(read(t, "fixtures/grid-PDT-35-41.json"))
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 12, 26, 17, 30, 0, 0, time.UTC)
	if v, ok := g.At("skyCover", at); !ok || v != 86 {
		t.Fatalf("skyCover = %v %v", v, ok)
	}
	if v, ok := g.At("snowLevel", at); !ok || v < 1375 || v > 1376 {
		t.Fatalf("snowLevel = %v", v)
	}
	if w := g.WeatherAt(at); len(w) == 0 || w[0] != "light rain definite" {
		t.Fatalf("weather = %v", w)
	}
	if _, ok := g.At("skyCover", at.Add(-48*time.Hour)); ok {
		t.Fatal("value outside the grid")
	}
	if g.WeatherAt(at.Add(-48*time.Hour)) != nil {
		t.Fatal("weather outside the grid")
	}
	if _, err := decodeGrid(read(t, "fixtures/grid-PDT-35-41.json")); err != nil {
		t.Fatal(err)
	}
	good := string(read(t, "fixtures/grid-PDT-35-41.json"))
	for name, body := range map[string]string{
		"json":   "[",
		"update": strings.Replace(good, `"updateTime": "`, `"updateTime": "x`, 1),
		"unit":   strings.Replace(good, `"uom": "wmoUnit:percent"`, `"uom": "wmoUnit:m"`, 1),
		"time":   strings.Replace(good, `/PT1H"`, `/P1Y"`, 1),
		"elev":   strings.Replace(good, `"elevation"`, `"elevationX"`, 1),
	} {
		if body == good {
			t.Fatalf("%s: replacement did not apply", name)
		}
		if _, err := parseGrid([]byte(body)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	for _, s := range []string{"2026-12-26T17:00:00+00:00/P1DT8H", "2026-12-26T17:00:00+00:00/PT30M"} {
		if _, _, err := parseValidTime(s); err != nil {
			t.Errorf("%s: %v", s, err)
		}
	}
	for _, s := range []string{"2026-12-26T17:00:00+00:00", "x/PT1H", "2026-12-26T17:00:00+00:00/P", "2026-12-26T17:00:00+00:00/PT"} {
		if _, _, err := parseValidTime(s); err == nil {
			t.Errorf("%s accepted", s)
		}
	}
}

func TestS3ListAndKeys(t *testing.T) {
	b, err := decodeS3List(read(t, "testdata/s3-list-ral.xml"))
	if err != nil {
		t.Fatal(err)
	}
	var le ListEntry
	json.Unmarshal(b, &le)
	if !strings.HasSuffix(le.Key, "20261227-010438.grib2.gz") || le.Time != time.Date(2026, 12, 27, 1, 4, 38, 0, time.UTC) {
		t.Fatalf("newest = %+v", le)
	}
	for _, body := range []string{"<x", `<ListBucketResult><Contents><Key>CONUS/Other/20261227/MRMS_Other_20261227-010438.grib2.gz</Key></Contents></ListBucketResult>`,
		`<ListBucketResult><Contents><Key>CONUS/PrecipFlag_00.00/20261226/MRMS_PrecipFlag_00.00_20261227-010400.grib2.gz</Key></Contents></ListBucketResult>`} {
		if _, err := decodeS3List([]byte(body)); err == nil {
			t.Errorf("accepted %q", body)
		}
	}
	if _, err := objectURL("../../etc/passwd"); err == nil {
		t.Fatal("bad key accepted")
	}
	if u, err := objectURL(le.Key); err != nil || !strings.HasPrefix(u, "https://noaa-mrms-pds.s3.amazonaws.com/CONUS/") {
		t.Fatalf("objectURL: %v %s", err, u)
	}
	u := listURL(productRAL, time.Date(2026, 12, 27, 1, 10, 0, 0, time.UTC))
	if !strings.Contains(u, "prefix=CONUS%2FReflectivityAtLowestAltitude_00.50%2F20261227%2F&start-after=CONUS%2FReflectivityAtLowestAltitude_00.50%2F20261227%2FMRMS_ReflectivityAtLowestAltitude_00.50_20261227-004000") {
		t.Fatalf("listURL = %s", u)
	}
	u = listURL(productPF, time.Date(2026, 12, 27, 0, 20, 0, 0, time.UTC))
	if !strings.Contains(u, "20261227%2F&start-after=CONUS%2FPrecipFlag_00.00%2F20261227%2F") || strings.Contains(u, "MRMS_") {
		t.Fatalf("listURL after midnight = %s", u)
	}
}

func TestEncodeDBZ(t *testing.T) {
	for in, want := range map[float32]byte{-999: CellNoCoverage, -99: 0, -10: 0, 4.9: 0, 5: 10, 32.25: 65, 99: 198, 140: 200} {
		if got := encodeDBZ(in); got != want {
			t.Errorf("encodeDBZ(%v) = %d, want %d", in, got, want)
		}
	}
}

func fixtureInputs(t *testing.T, name string, now time.Time) Inputs {
	t.Helper()
	p, err := fixtureProvider(name)
	if err != nil {
		t.Fatal(err)
	}
	return p.gather(context.Background(), now)
}

var t0 = time.Date(2026, 12, 27, 1, 0, 0, 0, time.UTC)

func TestBuildFixtures(t *testing.T) {
	s := Build(fixtureInputs(t, "clear", t0), t0)
	if s.Status != "live" || s.PrecipSource != "none" || s.Bend.Text != "Clear" || s.Bend.Station != "KBDN" || *s.Bend.TempF != 37 || s.Bend.WindDir != "SSW" || *s.Bend.WindMph != 11 {
		t.Fatalf("clear: %+v %+v", s, s.Bend)
	}
	if s.Clouds == nil || s.Clouds.Cover != 0 || s.Radar == nil || s.Radar.Echo != 0 || s.Radar.Coverage != 1 {
		t.Fatalf("clear clouds/radar: %+v %+v", s.Clouds, s.Radar)
	}
	r := Build(fixtureInputs(t, "rain", t0), t0)
	if r.PrecipSource != "radar" || r.Radar.Echo < 300 || r.Bend.Precip == nil || r.Bend.Precip.Kind != "rain" || r.SnowLevel.M != 1600 || r.SnowLevel.Source != "forecast" {
		t.Fatalf("rain: %s echo=%d %+v %+v", r.PrecipSource, r.Radar.Echo, r.Bend.Precip, r.SnowLevel)
	}
	if r.Radar.Kind == nil || *r.Clouds.BaseM != 1055+900 || r.Clouds.Cover != 1 {
		t.Fatalf("rain clouds: %+v", r.Clouds)
	}
	o := Build(fixtureInputs(t, "overcast", t0), t0)
	if *o.Clouds.BaseM != 2555 || o.Clouds.Amount != "OVC" || o.PrecipSource != "none" {
		t.Fatalf("overcast: %+v", o.Clouds)
	}
	u := Build(fixtureInputs(t, "unavailable", t0), t0)
	if u.Status != "unavailable" || u.Bend != nil || u.Radar != nil || u.PrecipSource != "unknown" {
		t.Fatalf("unavailable: %+v", u)
	}
	if _, err := fixtureProvider("hurricane"); err == nil {
		t.Fatal("unknown fixture accepted")
	}
}

func TestStationWinsWhereRadarShowsNothing(t *testing.T) {
	in := fixtureInputs(t, "clear", t0)
	in.Obs["KBDN"].Present = []Present{{Intensity: "light", Weather: "snow"}}
	s := Build(in, t0)
	if s.PrecipSource != "station" || len(s.LocalPrecip) != 1 || s.LocalPrecip[0].Station != "KBDN" || s.LocalPrecip[0].Kind != "snow" {
		t.Fatalf("station wins: %s %+v", s.PrecipSource, s.LocalPrecip)
	}
	if s.Bend.Text != "Clear" {
		t.Fatalf("provider text must be kept: %q", s.Bend.Text)
	}
	// Echo near the station: radar covers it, no local entry.
	in = fixtureInputs(t, "rain", t0)
	s = Build(in, t0)
	if len(s.LocalPrecip) != 0 {
		t.Fatalf("radar echo at the station, but local entries: %+v", s.LocalPrecip)
	}
	// Echo elsewhere and a station far from it reporting rain.
	in.Obs["KS39"].Present = []Present{{Weather: "rain"}}
	s = Build(in, t0)
	if s.PrecipSource != "radar+station" || s.LocalPrecip[0].Intensity != "moderate" {
		t.Fatalf("radar+station: %s %+v", s.PrecipSource, s.LocalPrecip)
	}
	// No coverage is reported, not hidden.
	in = fixtureInputs(t, "clear", t0)
	for i := range in.Radar.Cells[:BoxCols*10] {
		in.Radar.Cells[i] = CellNoCoverage
	}
	if s = Build(in, t0); s.Radar.Coverage >= 0.9 || s.Radar.Echo != 0 {
		t.Fatalf("coverage: %v", s.Radar.Coverage)
	}
	// Old radar is not shown as current; old observations are dropped.
	in = fixtureInputs(t, "rain", t0)
	if s = Build(in, t0.Add(40*time.Minute)); s.Radar != nil {
		t.Fatal("radar older than 30 min shown")
	}
	if s = Build(in, t0.Add(3*time.Hour)); s.Bend != nil || s.Status != "unavailable" {
		t.Fatalf("observations older than 2 h shown: %+v", s.Bend)
	}
}

func TestComposeAndHelpers(t *testing.T) {
	o := &Obs{Clouds: []CloudLayer{{Amount: "SCT"}, {Amount: "OVC"}}}
	if got := composeText(o, &Precip{Kind: "snow", Intensity: "moderate"}); got != "Snow, overcast" {
		t.Fatalf("compose = %q", got)
	}
	if got := composeText(&Obs{CloudsRep: true, Auto: true}, nil); got != "No clouds below 12,000 ft" {
		t.Fatalf("compose auto clr = %q", got)
	}
	if got := composeText(&Obs{CloudsRep: true}, nil); got != "Clear" {
		t.Fatalf("compose clr = %q", got)
	}
	if composeText(&Obs{}, nil) != "" {
		t.Fatal("compose with nothing measured must be empty")
	}
	for deg, want := range map[float64]string{0: "N", 359: "N", 210: "SSW", 225: "SW", 90: "E"} {
		if compassPoint(deg) != want {
			t.Errorf("compass(%v) = %s", deg, compassPoint(deg))
		}
	}
	for w, kind := range map[string]string{"freezing_rain": "mix", "snow_showers": "snow", "drizzle": "rain", "thunderstorms": "rain", "fog_mist": ""} {
		p := precipOf(&Obs{Present: []Present{{Weather: w}}})
		if (p == nil) != (kind == "") || (p != nil && p.Kind != kind) {
			t.Errorf("precipOf(%s) = %+v", w, p)
		}
	}
	p := precipOf(&Obs{Present: []Present{{Intensity: "light", Weather: "rain"}, {Intensity: "heavy", Weather: "snow"}}})
	if p.Kind != "snow" || p.Intensity != "heavy" {
		t.Fatalf("heaviest wins: %+v", p)
	}
	f := fogFrom(&Obs{VisM: f64(400)}, "KBDN")
	if f.Density != 1 {
		t.Fatalf("fog = %+v", f)
	}
	if f = fogFrom(&Obs{VisM: f64(3000), TempC: f64(1), DewC: f64(0)}, "KBDN"); f.Density != 0.5 {
		t.Fatalf("mist = %+v", f)
	}
	if f = fogFrom(&Obs{Present: []Present{{Weather: "fog_mist"}}}, "KBDN"); f.Density != 0.5 {
		t.Fatalf("reported fog = %+v", f)
	}
	// Estimated snow level when the grid is missing.
	in := fixtureInputs(t, "clear", t0)
	in.Grid = nil
	if s := Build(in, t0); s.SnowLevel.Source != "estimate" || s.SnowLevel.M < 1200 || s.SnowLevel.M > 1300 || s.Forecast != nil {
		t.Fatalf("estimate: %+v", s.SnowLevel)
	}
	// Automated CLR: deck from the forecast grid at the ceilometer limit.
	in = fixtureInputs(t, "clear", t0)
	in.Obs["KBDN"].Clouds = nil
	setLayer(in.Grid, "skyCover", 70)
	if s := Build(in, t0); s.Clouds.Source != "forecast" || *s.Clouds.BaseM != 1055+asosCeilometerM || s.Clouds.Cover != 0.7 {
		t.Fatalf("forecast deck: %+v", s.Clouds)
	}
}

// --- endpoint -------------------------------------------------------------

type countingProvider struct {
	provider
	n atomic.Int32
}

func (c *countingProvider) gather(ctx context.Context, now time.Time) Inputs {
	c.n.Add(1)
	time.Sleep(20 * time.Millisecond) // widen the race window
	return c.provider.gather(ctx, now)
}

// recorded forwards the wrapped provider's recorded moment, so a fixture
// behind the counter is still built at its recorded time.
func (c *countingProvider) recorded() (string, time.Time) {
	return c.provider.(recordedProvider).recorded()
}

func router(s *Service) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(gz.Gzip(gz.BestCompression))
	r.GET("/api/weather", s.Handler)
	return r
}

func get(r http.Handler, hdr ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", "/api/weather", nil)
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestEndpointWithAndWithoutGzip(t *testing.T) {
	p, _ := fixtureProvider("rain")
	s := newService(p, "fixture:rain")
	r := router(s)
	plain := get(r)
	if plain.Code != 200 || plain.Header().Get("Content-Encoding") != "" || plain.Body.Len() < 1000 {
		t.Fatalf("plain: %d %q %d bytes", plain.Code, plain.Header().Get("Content-Encoding"), plain.Body.Len())
	}
	var snap Snapshot
	if err := json.Unmarshal(plain.Body.Bytes(), &snap); err != nil || snap.Fixture != "rain" || snap.Radar == nil {
		t.Fatalf("plain body: %v", err)
	}
	if cc := plain.Header().Get("Cache-Control"); !strings.Contains(cc, "s-maxage=240") || !strings.Contains(cc, "public") {
		t.Fatalf("Cache-Control = %q", cc)
	}
	zipped := get(r, "Accept-Encoding", "gzip")
	if zipped.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("gzip not applied")
	}
	zr, err := gzip.NewReader(zipped.Body)
	if err != nil {
		t.Fatal(err)
	}
	unz, _ := io.ReadAll(zr)
	if !bytes.Equal(unz, plain.Body.Bytes()) {
		t.Fatal("gzip body differs from plain body")
	}
	etag := plain.Header().Get("ETag")
	if nm := get(r, "If-None-Match", etag); nm.Code != http.StatusNotModified || nm.Body.Len() != 0 {
		t.Fatalf("If-None-Match: %d", nm.Code)
	}
	u, _ := fixtureProvider("unavailable")
	uw := get(router(newService(u, "fixture:unavailable")))
	if uw.Code != 200 || !strings.Contains(uw.Header().Get("Cache-Control"), "max-age=30") || !strings.Contains(uw.Body.String(), `"status":"unavailable"`) {
		t.Fatalf("unavailable: %d %s", uw.Code, uw.Header().Get("Cache-Control"))
	}
}

func TestEndpointParallelFirstHits(t *testing.T) {
	p, _ := fixtureProvider("rain")
	cp := &countingProvider{provider: p}
	s := newService(cp, "fixture:rain")
	r := router(s)
	var wg sync.WaitGroup
	bodies := make([][]byte, 64)
	for i := range bodies {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			enc := []string{}
			if i%2 == 0 {
				enc = []string{"Accept-Encoding", "gzip"}
			}
			w := get(r, enc...)
			b := w.Body.Bytes()
			if w.Header().Get("Content-Encoding") == "gzip" {
				zr, err := gzip.NewReader(bytes.NewReader(b))
				if err != nil {
					t.Error(err)
					return
				}
				b, _ = io.ReadAll(zr)
			}
			bodies[i] = b
		}(i)
	}
	wg.Wait()
	for i, b := range bodies {
		if !bytes.Equal(b, bodies[0]) || !json.Valid(b) || len(b) < 1000 {
			t.Fatalf("body %d differs or is invalid (%d bytes)", i, len(b))
		}
	}
	if n := cp.n.Load(); n != 1 {
		t.Fatalf("snapshot built %d times for parallel first hits", n)
	}
	// Later hits within the TTL reuse it; after the TTL one rebuild.
	clock := t0
	var mu sync.Mutex
	s.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	s.built = t0
	get(r)
	mu.Lock()
	clock = t0.Add(snapshotTTL + time.Second)
	mu.Unlock()
	get(r) // answers from memory and starts the one detached rebuild
	waitIdle(t, s)
	if n := cp.n.Load(); n != 2 {
		t.Fatalf("rebuilds = %d, want 2", n)
	}
}

// --- live provider against recorded upstream responses (no network) -------

type stubRT struct {
	mu    sync.Mutex
	calls map[string]int
	fail  bool
	files map[string][]byte
}

func (s *stubRT) RoundTrip(r *http.Request) (*http.Response, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := r.URL.Host + r.URL.Path
	if p := r.URL.Query().Get("prefix"); p != "" {
		key += "?" + strings.Split(p, "/")[1] // one key per product listing
	}
	s.calls[key]++
	resp := &http.Response{StatusCode: 200, Header: http.Header{}, Request: r}
	if s.fail {
		resp.StatusCode = 503
		resp.Body = io.NopCloser(strings.NewReader("down"))
		return resp, nil
	}
	var body []byte
	switch {
	case strings.HasPrefix(r.URL.Path, "/stations/"):
		id := strings.Split(r.URL.Path, "/")[2]
		body = s.files["obs-"+id]
		resp.Header.Set("Cache-Control", "public, max-age=206, s-maxage=300")
	case r.URL.Path == "/gridpoints/PDT/35,41":
		body = s.files["grid"]
		resp.Header.Set("Cache-Control", "public, max-age=1605, s-maxage=3600")
	case r.URL.Host == hostMRMS && r.URL.Path == "/":
		body = s.files["list"]
	default:
		body = s.files["object"]
	}
	resp.Body = io.NopCloser(bytes.NewReader(body))
	resp.ContentLength = int64(len(body))
	return resp, nil
}

func (s *stubRT) total() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, v := range s.calls {
		n += v
	}
	return n
}

func liveService(t *testing.T, dir string) (*Service, *stubRT, func(time.Duration)) {
	files := map[string][]byte{"grid": read(t, "fixtures/grid-PDT-35-41.json"), "list": read(t, "testdata/s3-list-ral.xml"), "object": []byte("not grib")}
	for _, st := range Stations {
		files["obs-"+st.ID] = read(t, "fixtures/obs-"+st.ID+".json")
	}
	rt := &stubRT{calls: map[string]int{}, files: files}
	var mu sync.Mutex
	clock := time.Date(2026, 12, 27, 1, 0, 0, 0, time.UTC)
	now := func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	c := upstream.NewClientWith("(test.example, contact@test.example)", dir, rt, now)
	s := newService(liveProvider{c: c}, "live")
	s.now = now
	// A detached build may still be writing the disk cache when the test ends.
	t.Cleanup(func() { waitIdle(t, s) })
	return s, rt, func(d time.Duration) { mu.Lock(); clock = clock.Add(d); mu.Unlock() }
}

func TestLiveZeroCallsWithoutDemand(t *testing.T) {
	_, rt, advance := liveService(t, t.TempDir())
	advance(24 * time.Hour)
	if rt.total() != 0 {
		t.Fatalf("calls without visitors: %d", rt.total())
	}
}

func TestLiveCallsAreBoundedByRefreshIntervals(t *testing.T) {
	s, rt, advance := liveService(t, t.TempDir())
	r := router(s)
	w := get(r)
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	first := rt.total()
	// 4 stations + grid + 2 listings + 2 objects (objects rejected here:
	// not GRIB; the GRIB path has its own tests).
	if first != 9 {
		t.Fatalf("first request made %d calls: %v", first, rt.calls)
	}
	var snap Snapshot
	json.Unmarshal(w.Body.Bytes(), &snap)
	if snap.Bend == nil || snap.Bend.Station != "KBDN" {
		t.Fatalf("snapshot from recorded data: %s", w.Body.String()[:200])
	}
	// One visitor every 10 s for an hour.
	for i := 0; i < 360; i++ {
		advance(10 * time.Second)
		get(r)
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	for k, n := range rt.calls {
		limit := 13 // 5-minute floor: at most 12 in the hour, plus the first
		if strings.Contains(k, "gridpoints") {
			limit = 2
		}
		if n > limit {
			t.Errorf("%s called %d times in an hour (limit %d)", k, n, limit)
		}
	}
}

func TestLiveUpstreamDown(t *testing.T) {
	s, rt, advance := liveService(t, "")
	rt.fail = true
	r := router(s)
	w := get(r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"status":"unavailable"`) {
		t.Fatalf("down: %d %s", w.Code, w.Body.String())
	}
	n := rt.total()
	for i := 0; i < 120; i++ { // one visitor per 30 s for an hour
		advance(30 * time.Second)
		get(r)
	}
	// Backoff and the breaker keep the hour well under the ceiling.
	if got := rt.total() - n; got > 9*8 {
		t.Fatalf("calls during an outage hour: %d", got)
	}
}

func TestLiveRestartUsesDiskCache(t *testing.T) {
	dir := t.TempDir()
	s, rt, _ := liveService(t, dir)
	get(router(s))
	n := rt.total()
	s2, rt2, _ := liveService(t, dir)
	get(router(s2))
	// Observations and grid come from disk; only the radar listing (whose
	// objects were rejected) is retried... and even that waits its interval.
	if rt2.total() > 4 || n != 9 {
		t.Fatalf("after restart: %d calls (%v)", rt2.total(), rt2.calls)
	}
}

func TestFromEnv(t *testing.T) {
	t.Setenv("WEATHER", "")
	if s := FromEnv("(x, y)"); s.Mode != "off" {
		t.Fatalf("default under go test = %s", s.Mode)
	}
	t.Setenv("WEATHER", "fixture:clear")
	if s := FromEnv(""); s.Mode != "fixture:clear" {
		t.Fatalf("fixture = %s", s.Mode)
	}
	t.Setenv("WEATHER", "fixture:nope")
	if s := FromEnv(""); s.Mode != "off" {
		t.Fatalf("bad fixture = %s", s.Mode)
	}
	t.Setenv("WEATHER", "live")
	if s := FromEnv(""); s.Mode != "off" {
		t.Fatalf("live without contact = %s", s.Mode)
	}
	t.Setenv("WEATHER_CACHE_DIR", t.TempDir())
	if s := FromEnv("(x, y)"); s.Mode != "live" {
		t.Fatalf("live = %s", s.Mode)
	}
	t.Setenv("WEATHER", "fixtures")
	fx := FromEnv("")
	r := router(fx)
	for _, st := range []string{"clear", "rain", "overcast", "unavailable"} {
		req := httptest.NewRequest("GET", "/api/weather?state="+st, nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != 200 || (st != "unavailable" && !strings.Contains(w.Body.String(), `"fixture":"`+st+`"`)) {
			t.Fatalf("fixtures %s: %d %s", st, w.Code, w.Body.String()[:80])
		}
	}
	if w := get(r); !strings.Contains(w.Body.String(), `"fixture":"clear"`) {
		t.Fatal("fixtures default is not clear")
	}
	req := httptest.NewRequest("GET", "/api/weather?state=tornado", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("unknown state: %d", w.Code)
	}
	t.Setenv("WEATHER", "bogus")
	if s := FromEnv("(x, y)"); s.Mode != "off" {
		t.Fatalf("bogus = %s", s.Mode)
	}
	o := get(router(FromEnv("")))
	if !strings.Contains(o.Body.String(), `"status":"unavailable"`) {
		t.Fatalf("off: %s", o.Body.String())
	}
}
