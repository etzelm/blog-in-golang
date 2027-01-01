package weather

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/fires"
	gz "github.com/gin-contrib/gzip"
	"github.com/gin-gonic/gin"
)

// bare is a router without any gzip middleware, as app.go serves the weather
// routes.
func bare(s *Service) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/api/weather", s.Handler)
	return r
}

// recordedRain is the rain fixture's Inputs and its recorded moment.
func recordedRain(t testing.TB) (Inputs, time.Time) {
	t.Helper()
	p, err := fixtureProvider("rain")
	if err != nil {
		t.Fatal(err)
	}
	_, at := p.(recordedProvider).recorded()
	return p.gather(context.Background(), at), at
}

// coldProvider hangs upstream until gate closes and counts its calls; it can
// build from cached data like the live provider.
type coldProvider struct {
	in              Inputs
	cachedIn        Inputs
	gate            chan struct{}
	gathers, caches atomic.Int32
}

func (p *coldProvider) gather(ctx context.Context, _ time.Time) Inputs {
	p.gathers.Add(1)
	select {
	case <-p.gate:
	case <-ctx.Done():
	}
	return p.in
}

func (p *coldProvider) cached(time.Time) Inputs {
	p.caches.Add(1)
	time.Sleep(5 * time.Millisecond) // widen the race window
	return p.cachedIn
}

// Many visitors at once after a restart while upstream hangs: one upstream
// fetch, one build from the cache, one answer for all.
func TestColdStampedeOneUpstreamFetch(t *testing.T) {
	captureLog(t)
	in, at := recordedRain(t)
	for _, tc := range []struct {
		name     string
		cachedIn Inputs
		status   string
	}{{"cached data", in, "live"}, {"nothing cached", Inputs{}, statusWarming}} {
		t.Run(tc.name, func(t *testing.T) {
			p := &coldProvider{in: in, cachedIn: tc.cachedIn, gate: make(chan struct{})}
			s := newService(p, "live")
			s.now = func() time.Time { return at }
			s.budget = 20 * time.Millisecond
			r := bare(s)
			const n = 100
			var wg sync.WaitGroup
			bodies := make([][]byte, n)
			start := make(chan struct{})
			for i := range n {
				wg.Add(1)
				go func(i int) {
					defer wg.Done()
					<-start
					w := httptest.NewRecorder()
					r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/weather", nil))
					bodies[i] = w.Body.Bytes()
				}(i)
			}
			close(start)
			wg.Wait()
			if g := p.gathers.Load(); g != 1 {
				t.Errorf("upstream fetched %d times for %d cold requests, want 1", g, n)
			}
			if c := p.caches.Load(); c != 1 {
				t.Errorf("built from cache %d times for %d cold requests, want 1", c, n)
			}
			var snap Snapshot
			if err := json.Unmarshal(bodies[0], &snap); err != nil {
				t.Fatal(err)
			}
			if tc.status == statusWarming && snap.Reason != "warming" || tc.status != statusWarming && snap.Status != tc.status {
				t.Errorf("answer %q %q, want %q", snap.Status, snap.Reason, tc.status)
			}
			for i, b := range bodies {
				if !bytes.Equal(b, bodies[0]) {
					t.Fatalf("request %d got another answer", i)
				}
			}
			close(p.gate)
			waitIdle(t, s)
			if g := p.gathers.Load(); g != 1 {
				t.Errorf("upstream fetched %d times after the build, want 1", g)
			}
		})
	}
}

// The warming answer is made again once it is a second old.
func TestWarmingAnswerReusedForASecond(t *testing.T) {
	captureLog(t)
	p := &coldProvider{gate: make(chan struct{})}
	defer close(p.gate)
	s := newService(p, "live")
	clock := t0
	s.now = func() time.Time { return clock }
	build := make(chan struct{})
	a, _ := s.cold(clock, build)
	b, _ := s.cold(clock.Add(500*time.Millisecond), build)
	if &a.plain[0] != &b.plain[0] {
		t.Error("warming answer made again within a second")
	}
	c, _ := s.cold(clock.Add(time.Second), build)
	if &a.plain[0] == &c.plain[0] || !bytes.Contains(c.plain, []byte(`"warming"`)) {
		t.Error("warming answer not made again after a second")
	}
	d, _ := s.cold(clock, build) // the clock went back
	if &c.plain[0] == &d.plain[0] {
		t.Error("warming answer kept when the clock went back")
	}
	if n := p.caches.Load(); n != 1 {
		t.Errorf("cache tried %d times for one build, want 1", n)
	}
}

// Each client gets the copy it asked for; both copies are made once per build
// (the same bytes every time), and a plain client never sees gzip (f45d9838).
func TestWeatherEncodings(t *testing.T) {
	captureLog(t)
	p, _ := fixtureProvider("rain")
	s := newService(p, "fixture:rain")
	r := bare(s)
	get := func(hdr ...string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/weather", nil)
		for i := 0; i+1 < len(hdr); i += 2 {
			req.Header.Set(hdr[i], hdr[i+1])
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	plain := get()
	if plain.Code != 200 || plain.Header().Get("Content-Encoding") != "" || !json.Valid(plain.Body.Bytes()) {
		t.Fatalf("plain: %d %q", plain.Code, plain.Header().Get("Content-Encoding"))
	}
	if cl := plain.Header().Get("Content-Length"); cl != strconv.Itoa(plain.Body.Len()) {
		t.Errorf("plain Content-Length %s for %d bytes", cl, plain.Body.Len())
	}
	z1, z2 := get("Accept-Encoding", "gzip"), get("Accept-Encoding", "br, gzip;q=0.5")
	for _, z := range []*httptest.ResponseRecorder{z1, z2} {
		if z.Header().Get("Content-Encoding") != "gzip" || z.Header().Get("Content-Length") != strconv.Itoa(z.Body.Len()) {
			t.Fatalf("gzip: %q, Content-Length %s for %d bytes", z.Header().Get("Content-Encoding"), z.Header().Get("Content-Length"), z.Body.Len())
		}
		if !bytes.Equal(gunzip(t, z.Body.Bytes()), plain.Body.Bytes()) {
			t.Fatal("gzip copy differs from the plain body")
		}
		if z.Body.Len()*3 > plain.Body.Len() {
			t.Errorf("gzip copy %d of %d bytes", z.Body.Len(), plain.Body.Len())
		}
	}
	if !bytes.Equal(z1.Body.Bytes(), z2.Body.Bytes()) {
		t.Error("gzip copy not the same bytes for every request")
	}
	if no := get("Accept-Encoding", "gzip;q=0, identity"); no.Header().Get("Content-Encoding") != "" || !bytes.Equal(no.Body.Bytes(), plain.Body.Bytes()) {
		t.Error("gzip;q=0 got gzip")
	}
	et := plain.Header().Get("ETag")
	if !strings.HasPrefix(et, `W/"w`) || z1.Header().Get("ETag") != et {
		t.Fatalf("ETags %q %q", et, z1.Header().Get("ETag"))
	}
	for _, tag := range []string{et, `"other", ` + et, strings.TrimPrefix(et, "W/")} {
		for _, ae := range []string{"", "gzip"} {
			nm := get("If-None-Match", tag, "Accept-Encoding", ae)
			if nm.Code != http.StatusNotModified || nm.Body.Len() != 0 || nm.Header().Get("Content-Encoding") != "" {
				t.Errorf("If-None-Match %s (accept %q): %d, %d bytes, %q", tag, ae, nm.Code, nm.Body.Len(), nm.Header().Get("Content-Encoding"))
			}
		}
	}
	if w := get("If-None-Match", `W/"wnope"`); w.Code != 200 {
		t.Errorf("unknown tag: %d", w.Code)
	}
	if v := plain.Header().Values("Vary"); len(v) != 1 || v[0] != "Accept-Encoding" {
		t.Errorf("Vary %q", v)
	}
}

// Behind a router's own gzip middleware the handler hands it the plain bytes:
// one layer of gzip, and the headers kept.
func TestWeatherBehindOuterGzip(t *testing.T) {
	captureLog(t)
	p, _ := fixtureProvider("rain")
	s := newService(p, "fixture:rain")
	r := gin.New()
	r.Use(gz.Gzip(gz.BestCompression))
	r.GET("/api/weather", s.Handler)
	req := httptest.NewRequest(http.MethodGet, "/api/weather", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Header().Get("Content-Encoding") != "gzip" || !json.Valid(gunzip(t, w.Body.Bytes())) {
		t.Fatalf("outer gzip: %q", w.Header().Get("Content-Encoding"))
	}
	req.Header.Set("If-None-Match", w.Header().Get("ETag"))
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusNotModified {
		t.Fatalf("outer gzip revalidation: %d", w.Code)
	}
}

// A rebuild with the same data keeps the ETag within its step, so the CDN and
// browsers get a 304; the body still carries the new "now". New data, or the
// next step, give a new tag.
func TestWeatherTagSurvivesRebuild(t *testing.T) {
	captureLog(t)
	in, at := recordedRain(t)
	p := &coldProvider{in: in, cachedIn: in, gate: make(chan struct{})}
	close(p.gate)
	s := newService(p, "live")
	step := at.Truncate(etagStep)
	clock := step
	s.now = func() time.Time { return clock }
	r := bare(s)
	first := httptest.NewRecorder()
	r.ServeHTTP(first, httptest.NewRequest(http.MethodGet, "/api/weather", nil))
	tag := first.Header().Get("ETag")
	clock = step.Add(snapshotTTL + time.Second)
	r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/weather", nil)) // starts the rebuild
	waitIdle(t, s)
	again := httptest.NewRecorder()
	r.ServeHTTP(again, httptest.NewRequest(http.MethodGet, "/api/weather", nil))
	if bytes.Equal(again.Body.Bytes(), first.Body.Bytes()) || !strings.Contains(again.Body.String(), clock.Format(time.RFC3339)) {
		t.Fatal("rebuilt body does not carry the new now")
	}
	if again.Header().Get("ETag") != tag {
		t.Fatalf("same data, same step: ETag %s then %s", tag, again.Header().Get("ETag"))
	}
	req := httptest.NewRequest(http.MethodGet, "/api/weather", nil)
	req.Header.Set("If-None-Match", tag)
	nm := httptest.NewRecorder()
	r.ServeHTTP(nm, req)
	if nm.Code != http.StatusNotModified {
		t.Fatalf("revalidation after a rebuild with the same data: %d", nm.Code)
	}
	if weatherTag(again.Body.Bytes(), step.Add(etagStep)) == tag {
		t.Error("the next step kept the tag")
	}
	changed := bytes.Replace(again.Body.Bytes(), []byte(`"status":"`), []byte(`"status":"x`), 1)
	if weatherTag(changed, clock) == tag {
		t.Error("other data kept the tag")
	}
	if weatherTag([]byte(`{"v":1}`), clock) == weatherTag([]byte(`{"v":2}`), clock) {
		t.Error("bodies without now share a tag")
	}
	if _, _, ok := nowSpan([]byte(`{"now":"2026`)); ok {
		t.Error("unterminated now accepted")
	}
}

// The clouds grid too is compressed once per build and sent as asked.
func TestSkyEncodings(t *testing.T) {
	grid := bytes.Repeat([]byte("CLD1 grid of heights "), 400)
	s := newSky(func(context.Context, time.Time) ([]byte, error) { return grid, nil }, func() time.Time { return t0 })
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/api/clouds", s.Handler)
	get := func(ae string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/clouds", nil)
		req.Header.Set("Accept-Encoding", ae)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	plain, z := get(""), get("gzip")
	if plain.Code != 200 || plain.Header().Get("Content-Encoding") != "" || !bytes.Equal(plain.Body.Bytes(), grid) {
		t.Fatalf("plain: %d %q %d bytes", plain.Code, plain.Header().Get("Content-Encoding"), plain.Body.Len())
	}
	if z.Header().Get("Content-Encoding") != "gzip" || !bytes.Equal(gunzip(t, z.Body.Bytes()), grid) || z.Header().Get("ETag") != plain.Header().Get("ETag") {
		t.Fatalf("gzip: %q %s %s", z.Header().Get("Content-Encoding"), z.Header().Get("ETag"), plain.Header().Get("ETag"))
	}
}

// Live fire ages are written at a moment that moves in steps, so two builds a
// few minutes apart with the same detections give the same bytes; the page
// adds the minutes since asOf. A newer detection moves asOf to itself.
func TestFiresAsOfSteps(t *testing.T) {
	det := func(at time.Time) fires.Detection {
		return fires.Detection{Lat: 44, Lon: -121.5, Scan: 0.4, Track: 0.5, Time: at, Nominal: fires.VIIRS}
	}
	in := Inputs{Fires: &[]fires.Detection{det(fireT0.Add(-time.Hour)), det(fireT0.Add(-25 * time.Hour))}}
	a, b := firesFrom(in, fireT0.Add(2*time.Minute)), firesFrom(in, fireT0.Add(7*time.Minute))
	ja, _ := json.Marshal(a)
	jb, _ := json.Marshal(b)
	if !bytes.Equal(ja, jb) || !a.AsOf.Equal(fireT0) || len(a.D) != 1 || a.D[0][4] != 60 {
		t.Fatalf("%s\n%s", ja, jb)
	}
	if c := firesFrom(in, fireT0.Add(fireStep)); !c.AsOf.Equal(fireT0.Add(fireStep)) || c.D[0][4] != 70 {
		t.Fatalf("next step: %+v", c)
	}
	newer := Inputs{Fires: &[]fires.Detection{det(fireT0.Add(-time.Hour)), det(fireT0.Add(3 * time.Minute))}}
	if d := firesFrom(newer, fireT0.Add(7*time.Minute)); !d.AsOf.Equal(fireT0.Add(3*time.Minute)) || d.D[0][4] != 0 || d.D[1][4] != 63 {
		t.Fatalf("newer detection: %+v", d)
	}
	ahead := Inputs{Fires: &[]fires.Detection{det(fireT0.Add(9 * time.Minute))}}
	if e := firesFrom(ahead, fireT0.Add(7*time.Minute)); !e.AsOf.Equal(fireT0.Add(7*time.Minute)) || e.D[0][4] != 0 {
		t.Fatalf("detection ahead of the clock: %+v", e)
	}
}

// bigSnapshot is a body of about 1 MB with a radar box of 600k cells, the size
// the audit measured for a stormy day.
func bigSnapshot(b *testing.B) []byte {
	in, at := recordedRain(b)
	snap := Build(in, at)
	cells := make([]byte, 600_000)
	for i := range cells {
		cells[i] = byte((i*7 + i/913*3) % 61)
		if i%5 == 0 {
			cells[i] = 255
		}
	}
	snap.Radar.Rows, snap.Radar.Cols = 600, 1000
	snap.Radar.DBZ = cells
	body, err := json.Marshal(snap)
	if err != nil {
		b.Fatal(err)
	}
	return body
}

// BenchmarkWeatherGzipPerRequest is what each 200 cost before: the global
// middleware compressed the body at level 9 for every response.
func BenchmarkWeatherGzipPerRequest(b *testing.B) {
	body := bigSnapshot(b)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(gz.Gzip(gz.BestCompression))
	r.GET("/api/weather", func(c *gin.Context) { c.Data(http.StatusOK, "application/json; charset=utf-8", body) })
	benchGet(b, r, len(body))
}

// BenchmarkWeatherGzipStored is each 200 now: the copy made once per build.
func BenchmarkWeatherGzipStored(b *testing.B) {
	body := bigSnapshot(b)
	s := newService(offProvider{}, "off")
	s.cur, s.status, s.built = encode(body, weatherTag(body, t0)), "live", time.Now().Add(time.Hour)
	s.now = func() time.Time { return s.built }
	benchGet(b, bare(s), len(body))
}

func benchGet(b *testing.B, r http.Handler, n int) {
	b.SetBytes(int64(n))
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		req := httptest.NewRequest(http.MethodGet, "/api/weather", nil)
		req.Header.Set("Accept-Encoding", "gzip")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != 200 || w.Header().Get("Content-Encoding") != "gzip" {
			b.Fatal(w.Code)
		}
	}
}
