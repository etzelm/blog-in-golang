package weather

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	log "github.com/sirupsen/logrus"
	logtest "github.com/sirupsen/logrus/hooks/test"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/smoke"
)

// Tests for the HMS smoke source: the snapshot part, the fixture states,
// the URL, the switch and the faults. All of it runs against fake
// transports and a fake clock; nothing reaches the network.

const smokeUA = "(test.example, contact@test.example)"

// boxCoords covers the whole terrain box and more.
const boxCoords = "-123,43 -119,43 -119,46 -123,46 -123,43"

// hmsStamp writes a time the way HMS does: "2026361 1300UTC".
func hmsStamp(t time.Time) string {
	t = t.UTC()
	return fmt.Sprintf("%04d%03d %02d%02dUTC", t.Year(), t.YearDay(), t.Hour(), t.Minute())
}

// pmAt is one placemark that ended at end (it started 3 hours before).
func pmAt(end time.Time, dens, coords string) string {
	d := fmt.Sprintf("Start Time: %s<br>End Time: %s<br>Density: %s", hmsStamp(end.Add(-3*time.Hour)), hmsStamp(end), dens)
	return "<Placemark><description><![CDATA[" + d + "]]></description><Polygon><outerBoundaryIs><LinearRing><coordinates>" + coords + "</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>"
}

func kmlOf(placemarks ...string) string {
	return `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>` + strings.Join(placemarks, "") + `</Document></kml>`
}

func kmlOver(end time.Time, dens string) string { return kmlOf(pmAt(end, dens, boxCoords)) }

func reply(code int, body string, kv ...string) *http.Response {
	h := http.Header{}
	for i := 0; i+1 < len(kv); i += 2 {
		h.Set(kv[i], kv[i+1])
	}
	return &http.Response{StatusCode: code, Status: fmt.Sprint(code), Header: h, Body: io.NopCloser(strings.NewReader(body)), ContentLength: int64(len(body))}
}

type rtHandler func(*http.Request) (*http.Response, error)

func serve(body string, kv ...string) rtHandler {
	return func(*http.Request) (*http.Response, error) { return reply(200, body, kv...), nil }
}

func status(code int) rtHandler {
	return func(*http.Request) (*http.Response, error) { return reply(code, "no"), nil }
}

func refused(*http.Request) (*http.Response, error) {
	return nil, &net.OpError{Op: "dial", Net: "tcp", Err: os.NewSyscallError("connect", syscall.ECONNREFUSED)}
}

// hmsRT is a fake transport for the HMS host: it records every call.
type hmsRT struct {
	clk *fakeClock
	mu  sync.Mutex
	h   rtHandler
	at  []time.Time
	hdr []http.Header
	url []string
}

func (r *hmsRT) RoundTrip(req *http.Request) (*http.Response, error) {
	r.mu.Lock()
	h := r.h
	r.at = append(r.at, r.clk.now())
	r.hdr = append(r.hdr, req.Header.Clone())
	r.url = append(r.url, req.URL.String())
	r.mu.Unlock()
	if req.URL.Host != hostHMS {
		return nil, fmt.Errorf("unexpected host %s", req.URL.Host)
	}
	return h(req)
}

func (r *hmsRT) set(h rtHandler) { r.mu.Lock(); r.h = h; r.mu.Unlock() }
func (r *hmsRT) n() int          { r.mu.Lock(); defer r.mu.Unlock(); return len(r.at) }
func (r *hmsRT) times() []time.Time {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]time.Time(nil), r.at...)
}

var smokeT0 = time.Date(2026, 12, 27, 20, 0, 0, 0, time.UTC)

type smokeRig struct {
	t   *testing.T
	clk *fakeClock
	rt  *hmsRT
	c   *upstream.Client
	dir string
}

func newRig(t *testing.T, h rtHandler) *smokeRig {
	t.Helper()
	captureLog(t)
	r := &smokeRig{t: t, clk: newFakeClock(smokeT0), dir: t.TempDir()}
	r.rt = &hmsRT{clk: r.clk, h: h}
	r.c = upstream.NewClientWith(smokeUA, r.dir, r.rt, r.clk.now)
	return r
}

// restart builds a new client on the same disk cache and clock, as a
// process restart does.
func (r *smokeRig) restart() {
	r.c = upstream.NewClientWith(smokeUA, r.dir, r.rt, r.clk.now)
}

func (r *smokeRig) gather() Inputs {
	in := Inputs{Stale: map[string]bool{}}
	liveProvider{c: r.c, smoke: true}.gatherSmoke(context.Background(), r.clk.now(), &in)
	return in
}

func (r *smokeRig) out() *SmokeOut { in := r.gather(); return smokeFrom(in, r.clk.now()) }

// maxInHour is the most calls inside any rolling hour.
func maxInHour(ts []time.Time) int {
	best := 0
	for i := range ts {
		n := 0
		for _, x := range ts[i:] {
			if x.Sub(ts[i]) < time.Hour {
				n++
			}
		}
		best = max(best, n)
	}
	return best
}

func minGap(ts []time.Time) time.Duration {
	g := 100 * 24 * time.Hour
	for i := 1; i < len(ts); i++ {
		g = min(g, ts[i].Sub(ts[i-1]))
	}
	return g
}

func srcHMSLimits(t *testing.T, timeout time.Duration, maxBytes int64) {
	t.Helper()
	oldT, oldB := srcHMS.Timeout, srcHMS.MaxBytes
	srcHMS.Timeout, srcHMS.MaxBytes = timeout, maxBytes
	t.Cleanup(func() { srcHMS.Timeout, srcHMS.MaxBytes = oldT, oldB })
}

// ---- the source and its URL

func TestSrcHMSConfig(t *testing.T) {
	s := srcHMS
	if s.Name != "hms-smoke" || len(s.Hosts) != 1 || s.Hosts[0] != "satepsanone.nesdis.noaa.gov" {
		t.Fatalf("%s %v", s.Name, s.Hosts)
	}
	if s.MinInterval != 30*time.Minute || s.HourlyCeiling != 2 || s.MaxStale != 12*time.Hour || s.MaxBytes != 16<<20 {
		t.Fatalf("limits: %v %d %v %d", s.MinInterval, s.HourlyCeiling, s.MaxStale, s.MaxBytes)
	}
	if s.Decode == nil {
		t.Fatal("no decoder")
	}
}

func TestHmsURL(t *testing.T) {
	const base = "https://satepsanone.nesdis.noaa.gov/pub/FIRE/web/HMS/Smoke_Polygons/KML/"
	pst := time.FixedZone("PST", -8*3600)
	for _, c := range []struct {
		name string
		now  time.Time
		want string
	}{
		{"midday", time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC), "2026/12/hms_smoke20261227.kml"},
		{"just before 03:00 UTC", time.Date(2026, 12, 27, 2, 59, 59, 0, time.UTC), "2026/12/hms_smoke20261226.kml"},
		{"at 03:00 UTC", time.Date(2026, 12, 27, 3, 0, 0, 0, time.UTC), "2026/12/hms_smoke20261227.kml"},
		{"month boundary", time.Date(2026, 12, 1, 1, 0, 0, 0, time.UTC), "2026/11/hms_smoke20261130.kml"},
		{"month boundary after 03:00", time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC), "2026/12/hms_smoke20261201.kml"},
		{"year boundary", time.Date(2027, 1, 1, 2, 0, 0, 0, time.UTC), "2026/12/hms_smoke20261231.kml"},
		{"year boundary after 03:00", time.Date(2027, 1, 1, 3, 30, 0, 0, time.UTC), "2027/01/hms_smoke20270101.kml"},
		{"1 March, common year", time.Date(2026, 3, 1, 1, 0, 0, 0, time.UTC), "2026/02/hms_smoke20260228.kml"},
		{"1 March, leap year", time.Date(2028, 3, 1, 1, 0, 0, 0, time.UTC), "2028/02/hms_smoke20280229.kml"},
		{"local time zone is converted", time.Date(2026, 12, 26, 18, 30, 0, 0, pst), "2026/12/hms_smoke20261226.kml"},
		{"local evening of the next UTC day", time.Date(2026, 12, 26, 19, 30, 0, 0, pst), "2026/12/hms_smoke20261227.kml"},
	} {
		if got := hmsURL(c.now); got != base+c.want {
			t.Errorf("%s: %s, want %s", c.name, got, base+c.want)
		}
	}
}

func TestDecodeHMSKeepsPolygonsNearTheBox(t *testing.T) {
	end := smokeT0.Add(-time.Hour)
	body := kmlOf(
		pmAt(end, "Light", boxCoords),
		pmAt(end, "Heavy", "-81,26 -80,26 -80,27 -81,27"),          // Florida
		pmAt(end, "Medium", "-124,45 -123.2,45 -123.2,46 -124,46"), // overlapping the 1 degree margin
		pmAt(end, "Medium", "-126,45 -125.5,45 -125.5,46 -126,46"), // too far west
	)
	out, err := decodeHMS([]byte(body))
	if err != nil {
		t.Fatal(err)
	}
	var ps []smoke.Polygon
	if err := json.Unmarshal(out, &ps); err != nil {
		t.Fatal(err)
	}
	if len(ps) != 2 || ps[0].Density != smoke.Light || ps[1].Density != smoke.Medium {
		t.Fatalf("%+v", ps)
	}
	// a clean day is an empty list, not null
	out, err = decodeHMS([]byte(kmlOf()))
	if err != nil || string(out) != "[]" {
		t.Fatalf("%q %v", out, err)
	}
	if _, err := decodeHMS([]byte("<html/>")); err == nil {
		t.Fatal("not a kml accepted")
	}
}

// ---- smokeFrom

func poly(d int, w, s, e, n float64, end time.Time) smoke.Polygon {
	return smoke.Polygon{Density: d, Start: end.Add(-3 * time.Hour), End: end, Outer: [][2]float64{{w, s}, {e, s}, {e, n}, {w, n}}}
}

func TestSmokeFromTable(t *testing.T) {
	now := smokeT0
	end := now.Add(-time.Hour)
	whole := poly(smoke.Light, -123, 43, -119, 46, end)
	cases := []struct {
		name     string
		ps       *[]smoke.Polygon
		stale    bool
		nilOut   bool
		dens     string
		bend     string
		coverage float64
		time     *time.Time
	}{
		{name: "no input", nilOut: true},
		{name: "empty list is clear sky", ps: &[]smoke.Polygon{}, dens: "none", bend: "none"},
		{name: "light over the box", ps: &[]smoke.Polygon{whole}, dens: "light", bend: "light", coverage: 1, time: &end},
		{name: "medium over the box, stale", ps: &[]smoke.Polygon{poly(smoke.Medium, -123, 43, -119, 46, end)}, stale: true, dens: "medium", bend: "medium", coverage: 1, time: &end},
		{name: "heavy over Bend only", ps: &[]smoke.Polygon{poly(smoke.Heavy, bendLon-0.005, bendLat-0.005, bendLon+0.005, bendLat+0.005, end)}, dens: "heavy", bend: "heavy", coverage: 0, time: &end},
		{name: "heavy in a corner, light over Bend", ps: &[]smoke.Polygon{
			whole, poly(smoke.Heavy, -122.4, 44.35, -122.3, 44.45, end),
		}, dens: "heavy", bend: "light", coverage: 1, time: &end},
		{name: "rounds down to 3 decimals (1 of 120)", ps: &[]smoke.Polygon{poly(smoke.Light, -122.4, 44.35, -122.3, 44.45, end)}, dens: "light", bend: "none", coverage: 0.008, time: &end},
		{name: "rounds up to 3 decimals (5 of 120)", ps: &[]smoke.Polygon{poly(smoke.Light, -122.4, 44.35, -121.92, 44.45, end)}, dens: "light", bend: "none", coverage: 0.042, time: &end},
		{name: "rounds 7 of 15", ps: &[]smoke.Polygon{poly(smoke.Light, -123, 43, -121.72, 46, end)}, dens: "light", bend: "none", coverage: 0.467, time: &end},
		{name: "exact 3 of 8", ps: &[]smoke.Polygon{poly(smoke.Light, -123, 44.17, -119, 46, end)}, dens: "light", bend: "none", coverage: 0.375, time: &end},
		{name: "older than 12 h is ignored", ps: &[]smoke.Polygon{poly(smoke.Heavy, -123, 43, -119, 46, now.Add(-13*time.Hour))}, dens: "none", bend: "none"},
		{name: "ending in the future is ignored", ps: &[]smoke.Polygon{poly(smoke.Heavy, -123, 43, -119, 46, now.Add(time.Hour))}, dens: "none", bend: "none"},
		{name: "far away", ps: &[]smoke.Polygon{poly(smoke.Heavy, -81, 26, -80, 27, end)}, dens: "none", bend: "none"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			in := Inputs{Smoke: c.ps, Stale: map[string]bool{"hms-smoke": c.stale}}
			got := smokeFrom(in, now)
			if c.nilOut {
				if got != nil {
					t.Fatalf("%+v", got)
				}
				return
			}
			if got == nil {
				t.Fatal("nil")
			}
			if got.Source != "hms" || got.Credit != creditHMS || !strings.Contains(got.Credit, "NOAA") {
				t.Fatalf("source/credit %q %q", got.Source, got.Credit)
			}
			if got.Density != c.dens || got.Bend != c.bend || got.Coverage != c.coverage || got.Stale != c.stale {
				t.Fatalf("%+v", got)
			}
			if (got.Time == nil) != (c.time == nil) || (c.time != nil && !got.Time.Equal(*c.time)) {
				t.Fatalf("time %v, want %v", got.Time, c.time)
			}
			if got.Time != nil && got.Time.Location() != time.UTC {
				t.Fatalf("time zone %v", got.Time.Location())
			}
		})
	}
	// no stale map at all is fresh
	if got := smokeFrom(Inputs{Smoke: &[]smoke.Polygon{}}, now); got == nil || got.Stale {
		t.Fatalf("%+v", got)
	}
}

func TestSmokeOutJSON(t *testing.T) {
	end := smokeT0.Add(-time.Hour)
	b, err := json.Marshal(smokeFrom(Inputs{Smoke: &[]smoke.Polygon{poly(smoke.Light, -123, 43, -119, 46, end)}}, smokeT0))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"source":"hms"`, `"density":"light"`, `"bend":"light"`, `"coverage":1`, `"time":"2026-12-27T19:00:00Z"`, `"stale":false`, `"credit":`} {
		if !strings.Contains(string(b), want) {
			t.Errorf("%s missing in %s", want, b)
		}
	}
	b, _ = json.Marshal(smokeFrom(Inputs{Smoke: &[]smoke.Polygon{}}, smokeT0))
	if strings.Contains(string(b), `"time"`) {
		t.Errorf("no analysis, but a time: %s", b)
	}
}

// ---- fixture states

func fixtureSnap(t *testing.T, name string) Snapshot {
	t.Helper()
	p, err := fixtureProvider(name)
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return decodeSnap(t, get(router(newService(p, "fixture:"+name))))
}

func TestSmokeFixtureStates(t *testing.T) {
	none := fixtureSnap(t, "smoke-none")
	if none.Smoke == nil || none.Smoke.Density != "none" || none.Smoke.Bend != "none" || none.Smoke.Coverage != 0 || none.Smoke.Time != nil {
		t.Fatalf("smoke-none: %+v", none.Smoke)
	}
	light := fixtureSnap(t, "smoke-light")
	if s := light.Smoke; s == nil || s.Density != "light" || s.Bend != "light" || s.Coverage != 1 || s.Time == nil || s.Stale || s.Source != "hms" {
		t.Fatalf("smoke-light: %+v", s)
	}
	heavy := fixtureSnap(t, "smoke-heavy")
	if s := heavy.Smoke; s == nil || s.Density != "heavy" || s.Bend != "heavy" || s.Coverage != 1 || s.Time == nil {
		t.Fatalf("smoke-heavy: %+v", s)
	}
	// the smoke states are clear weather, shown as fixtures
	for name, snap := range map[string]Snapshot{"smoke-none": none, "smoke-light": light, "smoke-heavy": heavy} {
		if snap.Status != "fixture" || snap.Fixture != name || snap.Bend == nil {
			t.Fatalf("%s: status %q fixture %q", name, snap.Status, snap.Fixture)
		}
	}
	for _, name := range []string{"smoke-missing", "clear", "rain", "overcast", "unavailable"} {
		p, err := fixtureProvider(name)
		if err != nil {
			t.Fatal(err)
		}
		_, at := p.(recordedProvider).recorded()
		if in := p.gather(context.Background(), at); in.Smoke != nil {
			t.Errorf("%s: smoke input %v", name, *in.Smoke)
		}
		w := get(router(newService(p, "fixture:"+name)))
		if snap := decodeSnap(t, w); snap.Smoke != nil || strings.Contains(w.Body.String(), `"smoke"`) {
			t.Errorf("%s: smoke in the snapshot: %s", name, w.Body.String())
		}
	}
	if _, err := fixtureProvider("smoke-bogus"); err == nil {
		t.Fatal("unknown state accepted")
	}
}

func TestSmokeFixtureNoneIsTheRecordedFile(t *testing.T) {
	b, err := fixtureFS.ReadFile("fixtures/hms-smoke-20261227.kml")
	if err != nil {
		t.Fatal(err)
	}
	ps, err := smoke.Parse(b)
	if err != nil || len(ps) == 0 {
		t.Fatalf("%d polygons, %v", len(ps), err)
	}
	for _, p := range ps {
		if p.Touches(smokeBox) {
			t.Fatalf("the recorded file has smoke near the box: %+v", p.Outer[0])
		}
	}
}

func TestSmokeFixturesModeStatePicksSmoke(t *testing.T) {
	t.Setenv("WEATHER", "fixtures")
	s := FromEnv("")
	for state, want := range map[string]string{"smoke-light": "light", "smoke-heavy": "heavy", "smoke-none": "none"} {
		req, _ := http.NewRequest("GET", "/api/weather?state="+state, nil)
		w := httptest.NewRecorder()
		router(s).ServeHTTP(w, req)
		snap := decodeSnap(t, w)
		if snap.Smoke == nil || snap.Smoke.Density != want {
			t.Fatalf("%s: %+v (%d)", state, snap.Smoke, w.Code)
		}
	}
}

// ---- WEATHER_SMOKE

func TestWeatherSmokeSwitch(t *testing.T) {
	for _, c := range []struct {
		val  string
		set  bool
		on   bool
		warn bool
	}{
		{"hms", true, true, false},
		{"", true, true, false},
		{"", false, true, false},
		{"off", true, false, false},
		{"airnow", true, false, true},
		{"HMS", true, false, true},
		{"on", true, false, true},
	} {
		hook := logtest.NewGlobal()
		t.Setenv("WEATHER", "live")
		t.Setenv("WEATHER_CACHE_DIR", t.TempDir())
		if c.set {
			t.Setenv("WEATHER_SMOKE", c.val)
		} else {
			os.Unsetenv("WEATHER_SMOKE")
		}
		s := FromEnv(smokeUA)
		lp, ok := s.prov.(liveProvider)
		if !ok {
			t.Fatalf("%q: provider %T", c.val, s.prov)
		}
		if lp.smoke != c.on {
			t.Errorf("WEATHER_SMOKE=%q (set %v): smoke %v, want %v", c.val, c.set, lp.smoke, c.on)
		}
		warned := false
		for _, e := range hook.AllEntries() {
			if e.Level == log.WarnLevel && strings.Contains(e.Message, "smoke") {
				warned = true
			}
		}
		if warned != c.warn {
			t.Errorf("WEATHER_SMOKE=%q: warning %v, want %v", c.val, warned, c.warn)
		}
		hook.Reset()
	}
}

func TestSmokeOffDoesNothing(t *testing.T) {
	r := newRig(t, serve(kmlOver(smokeT0.Add(-time.Hour), "Light")))
	in := Inputs{Stale: map[string]bool{}}
	liveProvider{c: r.c}.gatherSmoke(context.Background(), smokeT0, &in)
	if in.Smoke != nil || r.rt.n() != 0 || len(in.Stale) != 0 {
		t.Fatalf("smoke off still did something: %v, %d calls", in.Smoke, r.rt.n())
	}
}

// ---- no spam

func TestSmokeNoDemandNoCalls(t *testing.T) {
	r := newRig(t, serve(kmlOver(smokeT0.Add(-time.Hour), "Light")))
	s := newService(liveProvider{c: r.c, smoke: true}, "live")
	s.now = r.clk.now
	r.clk.add(6 * time.Hour)
	waitIdle(t, s)
	if r.rt.n() != 0 {
		t.Fatalf("%d calls with no visitor", r.rt.n())
	}
}

func TestSmokeFirstGathersMakeOneCall(t *testing.T) {
	r := newRig(t, func(req *http.Request) (*http.Response, error) {
		time.Sleep(20 * time.Millisecond) // so that the others pile up behind the first
		return reply(200, kmlOver(smokeT0.Add(-time.Hour), "Medium")), nil
	})
	var wg sync.WaitGroup
	outs := make([]*SmokeOut, 64)
	for i := range outs {
		wg.Add(1)
		go func() { defer wg.Done(); outs[i] = r.out() }()
	}
	wg.Wait()
	if r.rt.n() != 1 {
		t.Fatalf("%d HMS calls for 64 first visitors, want 1", r.rt.n())
	}
	for i, o := range outs {
		if o == nil || o.Density != "medium" {
			t.Fatalf("visitor %d: %+v", i, o)
		}
	}
	if !strings.Contains(r.rt.url[0], "/hms_smoke20261227.kml") {
		t.Fatalf("url %s", r.rt.url[0])
	}
	if got := r.rt.hdr[0].Get("User-Agent"); got != smokeUA {
		t.Fatalf("user agent %q", got)
	}
}

func TestSmokeHourlyCeilingAndInterval(t *testing.T) {
	r := newRig(t, serve(kmlOver(smokeT0.Add(-time.Hour), "Light")))
	for i := 0; i < 240; i++ { // 4 hours, a visitor a minute
		r.clk.add(time.Minute)
		if o := r.out(); o == nil || o.Density != "light" {
			t.Fatalf("minute %d: %+v", i, o)
		}
	}
	ts := r.rt.times()
	if len(ts) < 4 || len(ts) > 9 {
		t.Fatalf("%d calls in 4 hours", len(ts))
	}
	if got := maxInHour(ts); got > 2 {
		t.Fatalf("%d calls inside one hour, ceiling 2: %v", got, ts)
	}
	if g := minGap(ts); g < 30*time.Minute {
		t.Fatalf("two calls %s apart, interval 30 min", g)
	}
}

func TestSmokeConditionalRequestKeepsData(t *testing.T) {
	body := kmlOver(smokeT0.Add(-time.Hour), "Heavy")
	r := newRig(t, func(req *http.Request) (*http.Response, error) {
		if req.Header.Get("If-None-Match") == `"v1"` {
			return reply(304, ""), nil
		}
		return reply(200, body, "ETag", `"v1"`, "Last-Modified", "Sun, 27 Dec 2026 19:05:00 GMT"), nil
	})
	if o := r.out(); o == nil || o.Density != "heavy" || o.Stale {
		t.Fatalf("first: %+v", o)
	}
	r.clk.add(31 * time.Minute)
	o := r.out()
	if r.rt.n() != 2 {
		t.Fatalf("%d calls", r.rt.n())
	}
	h := r.rt.hdr[1]
	if h.Get("If-None-Match") != `"v1"` || h.Get("If-Modified-Since") != "Sun, 27 Dec 2026 19:05:00 GMT" {
		t.Fatalf("second call was not conditional: %v", h)
	}
	if h0 := r.rt.hdr[0]; h0.Get("If-None-Match") != "" {
		t.Fatalf("first call was conditional: %v", h0)
	}
	if o == nil || o.Density != "heavy" || o.Bend != "heavy" || o.Stale {
		t.Fatalf("after 304: %+v", o)
	}
}

func TestSmokeRestartServesFromDiskWithoutCalls(t *testing.T) {
	r := newRig(t, serve(kmlOver(smokeT0.Add(-time.Hour), "Medium")))
	if o := r.out(); o == nil || o.Density != "medium" {
		t.Fatalf("%+v", o)
	}
	if r.rt.n() != 1 {
		t.Fatalf("%d calls", r.rt.n())
	}
	r.clk.add(time.Minute)
	r.restart()
	o := r.out()
	if r.rt.n() != 1 {
		t.Fatalf("restart made %d calls in total, want 1", r.rt.n())
	}
	if o == nil || o.Density != "medium" || o.Bend != "medium" || o.Coverage != 1 || o.Stale {
		t.Fatalf("after restart: %+v", o)
	}
	// an hour later the new process refreshes, once
	r.clk.add(time.Hour)
	r.out()
	r.out()
	if r.rt.n() != 2 {
		t.Fatalf("%d calls", r.rt.n())
	}
}

// ---- faults

func TestSmokeFaultFileMissing(t *testing.T) {
	t.Run("cold 404", func(t *testing.T) {
		r := newRig(t, status(404))
		in := r.gather()
		if in.Smoke != nil || smokeFrom(in, r.clk.now()) != nil || len(in.Stale) != 0 {
			t.Fatalf("%v %v", in.Smoke, in.Stale)
		}
	})
	t.Run("404 after a good file keeps the old one, stale", func(t *testing.T) {
		r := newRig(t, serve(kmlOver(smokeT0.Add(-time.Hour), "Medium")))
		if o := r.out(); o == nil || o.Stale {
			t.Fatalf("%+v", o)
		}
		r.rt.set(status(404))
		r.clk.add(40 * time.Minute)
		o := r.out()
		if o == nil || o.Density != "medium" || !o.Stale {
			t.Fatalf("%+v", o)
		}
		if r.rt.n() != 2 {
			t.Fatalf("%d calls", r.rt.n())
		}
	})
	t.Run("service answers without a smoke field", func(t *testing.T) {
		se := newSmokeEnv(t)
		se.setSmoke(func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) })
		se.get()
		waitIdle(t, se.s)
		w := get(router(se.s))
		snap := decodeSnap(t, w)
		if snap.Status != "live" || snap.Smoke != nil || strings.Contains(w.Body.String(), `"smoke"`) {
			t.Fatalf("status %s: %.300s", snap.Status, w.Body.String())
		}
		if se.hmsCalls() == 0 {
			t.Fatal("HMS was never asked")
		}
	})
}

func TestSmokeFaultMalformedKML(t *testing.T) {
	bad := []string{"<kml><Document><Placemark>", "<html>maintenance</html>", "", "\x00\x01\x02", `{"error":"x"}`}
	for _, b := range bad {
		r := newRig(t, serve(kmlOver(smokeT0.Add(-time.Hour), "Light")))
		r.out()
		r.rt.set(serve(b))
		r.clk.add(40 * time.Minute)
		o := r.out()
		if o == nil || o.Density != "light" || !o.Stale {
			t.Fatalf("%q: old entry not kept: %+v", b, o)
		}
		cold := newRig(t, serve(b))
		if in := cold.gather(); in.Smoke != nil {
			t.Fatalf("%q: cold start accepted it", b)
		}
	}
	// a bad placemark among good ones rejects the whole file
	mixed := kmlOf(pmAt(smokeT0.Add(-time.Hour), "Heavy", boxCoords), "<Placemark><description>x</description></Placemark>")
	if in := newRig(t, serve(mixed)).gather(); in.Smoke != nil {
		t.Fatal("partly bad file accepted")
	}
}

func TestSmokeFaultOversized(t *testing.T) {
	srcHMSLimits(t, srcHMS.Timeout, 4096)
	pad := "<!-- " + strings.Repeat("x", 8192) + " -->"
	big := kmlOf(pmAt(smokeT0.Add(-time.Hour), "Heavy", boxCoords), pad)
	small := kmlOver(smokeT0.Add(-time.Hour), "Light")
	if len(small) >= 4096 {
		t.Fatalf("small file is %d bytes", len(small))
	}
	for name, h := range map[string]rtHandler{
		"honest length": serve(big),
		"lying length": func(*http.Request) (*http.Response, error) {
			r := reply(200, big)
			r.ContentLength = -1
			return r, nil
		},
	} {
		t.Run(name, func(t *testing.T) {
			cold := newRig(t, h)
			if in := cold.gather(); in.Smoke != nil {
				t.Fatal("oversized file accepted")
			}
			r := newRig(t, serve(small))
			r.out()
			r.rt.set(h)
			r.clk.add(40 * time.Minute)
			if o := r.out(); o == nil || o.Density != "light" || !o.Stale {
				t.Fatalf("old entry not kept: %+v", o)
			}
		})
	}
}

func TestSmokeFaultAbsurdPolygons(t *testing.T) {
	end := smokeT0.Add(-time.Hour)
	for name, coords := range map[string]string{
		"latitude 95":    "-123,95 -119,43 -119,46",
		"longitude 400":  "400,43 -119,43 -119,46",
		"huge":           "-1e300,43 -119,43 -119,46",
		"NaN":            "NaN,NaN -119,43 -119,46",
		"two points":     "-123,43 -119,43",
		"not coordinate": "here be dragons",
	} {
		t.Run(name, func(t *testing.T) {
			bad := kmlOf(pmAt(end, "Heavy", coords))
			if in := newRig(t, serve(bad)).gather(); in.Smoke != nil {
				t.Fatal("accepted on a cold start")
			}
			r := newRig(t, serve(kmlOver(end, "Light")))
			r.out()
			r.rt.set(serve(bad))
			r.clk.add(40 * time.Minute)
			if o := r.out(); o == nil || o.Density != "light" || !o.Stale {
				t.Fatalf("old entry not kept: %+v", o)
			}
		})
	}
}

func TestSmokeFaultSlow(t *testing.T) {
	t.Run("client gives up at the timeout", func(t *testing.T) {
		srcHMSLimits(t, 100*time.Millisecond, srcHMS.MaxBytes)
		r := newRig(t, func(req *http.Request) (*http.Response, error) {
			<-req.Context().Done()
			return nil, req.Context().Err()
		})
		start := time.Now()
		in := r.gather()
		if took := time.Since(start); took > 2*time.Second {
			t.Fatalf("took %s", took)
		}
		if in.Smoke != nil {
			t.Fatal("smoke from a call that timed out")
		}
	})
	t.Run("snapshot is still built, without smoke", func(t *testing.T) {
		srcHMSLimits(t, 100*time.Millisecond, srcHMS.MaxBytes)
		se := newSmokeEnv(t)
		se.setSmoke(func(w http.ResponseWriter, r *http.Request) {
			select {
			case <-r.Context().Done():
			case <-se.stop:
			}
		})
		_, d := se.get()
		if d > faultDeadline {
			t.Fatalf("answer took %s", d)
		}
		waitIdle(t, se.s)
		snap, d := se.get()
		if d > memDeadline {
			t.Fatalf("second answer took %s", d)
		}
		if snap.Status != "live" || snap.Bend == nil || snap.Radar == nil || snap.Smoke != nil {
			t.Fatalf("status %s bend %v radar %v smoke %v", snap.Status, snap.Bend != nil, snap.Radar != nil, snap.Smoke)
		}
	})
}

func TestSmokeFaultServerDown(t *testing.T) {
	t.Run("cold: backoff, breaker, then recovery", func(t *testing.T) {
		r := newRig(t, refused)
		breaker0 := metric(t, "blog_upstream_calls_total", map[string]string{"source": "hms-smoke", "result": "breaker"})
		for i := 0; i < 8*12; i++ { // 8 hours, a visitor every 5 minutes
			r.clk.add(5 * time.Minute)
			if in := r.gather(); in.Smoke != nil {
				t.Fatalf("smoke from a dead server at step %d", i)
			}
		}
		ts := r.rt.times()
		if len(ts) < 5 {
			t.Fatalf("only %d calls in 8 hours", len(ts))
		}
		if got := maxInHour(ts); got > 2 {
			t.Fatalf("%d calls inside one hour", got)
		}
		if g := minGap(ts); g < 30*time.Minute {
			t.Fatalf("two calls %s apart", g)
		}
		if got := metric(t, "blog_upstream_calls_total", map[string]string{"source": "hms-smoke", "result": "breaker"}); got <= breaker0 {
			t.Fatalf("the breaker never blocked a call (%v -> %v)", breaker0, got)
		}
		// the server comes back: smoke shows within one breaker period
		r.rt.set(serve(kmlOver(r.clk.now().Add(-time.Hour), "Light")))
		ok := false
		for i := 0; i < 9 && !ok; i++ {
			r.clk.add(5 * time.Minute)
			ok = r.out() != nil
		}
		if !ok {
			t.Fatal("no recovery within 45 minutes")
		}
	})
	t.Run("warm: old data is served stale, then dropped after 12 hours", func(t *testing.T) {
		r := newRig(t, serve(kmlOver(smokeT0.Add(-time.Hour), "Medium")))
		r.out()
		r.rt.set(refused)
		sawStale, gone := false, time.Time{}
		for i := 0; i < 14*12; i++ { // 14 hours
			r.clk.add(5 * time.Minute)
			o := r.out()
			age := r.clk.now().Sub(smokeT0)
			switch {
			case age < 12*time.Hour && o == nil:
				t.Fatalf("data dropped after %s", age)
			case age > 40*time.Minute && age < 12*time.Hour && !o.Stale:
				t.Fatalf("not marked stale after %s", age)
			case o != nil && o.Stale:
				sawStale = true
			case o == nil && gone.IsZero():
				gone = r.clk.now()
			}
		}
		if !sawStale || gone.IsZero() || gone.Sub(smokeT0) < 12*time.Hour {
			t.Fatalf("stale %v, gone at %v", sawStale, gone.Sub(smokeT0))
		}
		if got := maxInHour(r.rt.times()); got > 2 {
			t.Fatalf("%d calls inside one hour", got)
		}
	})
}

func TestSmokeFaultFutureTimes(t *testing.T) {
	now := smokeT0
	r := newRig(t, serve(kmlOf(
		pmAt(now.Add(2*time.Hour), "Heavy", boxCoords),
		pmAt(now.Add(24*time.Hour), "Heavy", boxCoords),
	)))
	in := r.gather()
	if in.Smoke == nil {
		t.Fatal("the file is valid and must be kept")
	}
	o := smokeFrom(in, now)
	if o == nil || o.Density != "none" || o.Bend != "none" || o.Coverage != 0 || o.Time != nil {
		t.Fatalf("future polygons counted: %+v", o)
	}
	// ten minutes ahead is allowed for clock skew, more is not
	for ahead, want := range map[time.Duration]string{5 * time.Minute: "heavy", 10 * time.Minute: "heavy", 11 * time.Minute: "none"} {
		ps := []smoke.Polygon{poly(smoke.Heavy, -123, 43, -119, 46, now.Add(ahead))}
		if got := smokeFrom(Inputs{Smoke: &ps}, now).Density; got != want {
			t.Errorf("ends in %s: %s, want %s", ahead, got, want)
		}
	}
	// a future polygon does not hide a current one
	r2 := newRig(t, serve(kmlOf(pmAt(now.Add(3*time.Hour), "Heavy", boxCoords), pmAt(now.Add(-time.Hour), "Light", boxCoords))))
	if o := r2.out(); o == nil || o.Density != "light" || o.Time == nil || !o.Time.Equal(now.Add(-time.Hour)) {
		t.Fatalf("%+v", o)
	}
}

// ---- the service end to end

// smokeEnv is the fault harness with the HMS host added and smoke on.
type smokeEnv struct {
	*faultEnv
	smu sync.Mutex
	sh  http.HandlerFunc
	n   int
}

func newSmokeEnv(t *testing.T) *smokeEnv {
	t.Helper()
	e := newFaultEnv(t)
	se := &smokeEnv{faultEnv: e}
	se.sh = func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, kmlOver(e.clk.now().Add(-time.Hour), "Medium"))
	}
	base := e.serve(nil)
	e.setHandler(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "/hms_smoke") {
			se.smu.Lock()
			se.n++
			h := se.sh
			se.smu.Unlock()
			h(w, r)
			return
		}
		base(w, r)
	})
	c := upstream.NewClientWith(smokeUA, e.dir, e.rt, e.clk.now)
	e.s = newService(liveProvider{c: c, smoke: true}, "live")
	e.s.now = e.clk.now
	e.s.budget = faultBudget
	s := e.s
	t.Cleanup(func() { waitIdle(t, s) })
	return se
}

func (se *smokeEnv) setSmoke(h http.HandlerFunc) { se.smu.Lock(); se.sh = h; se.smu.Unlock() }
func (se *smokeEnv) hmsCalls() int               { se.smu.Lock(); defer se.smu.Unlock(); return se.n }

func TestSmokeServedInSnapshot(t *testing.T) {
	se := newSmokeEnv(t)
	se.get()
	waitIdle(t, se.s)
	snap, _ := se.get()
	if snap.Status != "live" || snap.Smoke == nil {
		t.Fatalf("status %s smoke %v", snap.Status, snap.Smoke)
	}
	s := snap.Smoke
	if s.Source != "hms" || s.Density != "medium" || s.Bend != "medium" || s.Coverage != 1 || s.Stale || s.Time == nil {
		t.Fatalf("%+v", s)
	}
	if se.hmsCalls() != 1 {
		t.Fatalf("%d HMS calls", se.hmsCalls())
	}
	// the day file of 22:10 UTC the day before (01:10 UTC minus 3 hours)
	if !strings.Contains(snap.Credit+s.Credit, "Hazard Mapping System") {
		t.Fatalf("credit %q", s.Credit)
	}
}
