package weather

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/fires"
)

// Tests for the FIRMS fire source: the snapshot part, the fixture states,
// the switch and the faults. Fake transport and clock; no network.

var fireT0 = time.Date(2026, 8, 20, 22, 0, 0, 0, time.UTC)

// fireCSV is a VIIRS file with one detection at (lat, -121.5) per time.
func fireCSV(lat float64, at ...time.Time) string {
	s := "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight\n"
	for _, t := range at {
		s += fmt.Sprintf("%.5f,-121.5,330,0.4,0.5,%s,%s,N20,nominal,2.0NRT,290,9,D\n", lat, t.Format("2006-01-02"), t.Format("1504"))
	}
	return s
}

type fireRT struct {
	mu   sync.Mutex
	h    func(path string) (*http.Response, error)
	urls []string
}

func (r *fireRT) RoundTrip(req *http.Request) (*http.Response, error) {
	r.mu.Lock()
	h := r.h
	r.urls = append(r.urls, req.URL.String())
	r.mu.Unlock()
	if req.URL.Host != hostFIRMS {
		return nil, fmt.Errorf("unexpected host %s", req.URL.Host)
	}
	return h(req.URL.Path)
}

func (r *fireRT) n() int { r.mu.Lock(); defer r.mu.Unlock(); return len(r.urls) }
func (r *fireRT) set(h func(string) (*http.Response, error)) {
	r.mu.Lock()
	r.h = h
	r.mu.Unlock()
}

func fireServe(body string) func(string) (*http.Response, error) {
	return func(string) (*http.Response, error) { return reply(200, body), nil }
}

func fireRig(t *testing.T, h func(string) (*http.Response, error)) (*fakeClock, *fireRT, func() *FiresOut) {
	t.Helper()
	captureLog(t)
	clk := newFakeClock(fireT0)
	rt := &fireRT{h: h}
	p := liveProvider{c: upstream.NewClientWith(smokeUA, t.TempDir(), rt, clk.now), fires: true}
	return clk, rt, func() *FiresOut {
		in := Inputs{Stale: map[string]bool{}}
		p.gatherFires(context.Background(), &in)
		return firesFrom(in, clk.now())
	}
}

func TestSrcFIRMSConfig(t *testing.T) {
	s := srcFIRMS
	if s.Name != "firms" || len(s.Hosts) != 1 || s.Hosts[0] != "firms.modaps.eosdis.nasa.gov" {
		t.Fatalf("%s %v", s.Name, s.Hosts)
	}
	if s.MinInterval < 30*time.Minute || s.HourlyCeiling != 2 || s.MaxStale != 12*time.Hour || s.Decode == nil {
		t.Fatalf("limits: %v %d %v", s.MinInterval, s.HourlyCeiling, s.MaxStale)
	}
	for _, f := range firmsFiles {
		if !strings.HasPrefix(f.url, "https://"+hostFIRMS+"/data/active_fire/") || !strings.HasSuffix(f.url, "_24h.csv") || strings.Contains(strings.ToLower(f.url), "key") {
			t.Fatal(f.url)
		}
	}
}

func TestFiresFrom(t *testing.T) {
	d := func(lat float64, age time.Duration) fires.Detection {
		return fires.Detection{Lat: lat, Lon: -121.5, Scan: 0.4, Track: 0.5, Time: fireT0.Add(-age), Nominal: fires.VIIRS}
	}
	if firesFrom(Inputs{}, fireT0) != nil {
		t.Fatal("no data must be no field")
	}
	in := Inputs{Stale: map[string]bool{"firms": true}, Fires: &[]fires.Detection{
		d(44, 3*time.Hour), d(44.1, time.Hour), d(44, 25*time.Hour), d(44, -time.Hour), d(46, time.Hour), d(44.2, -time.Minute),
	}}
	out := firesFrom(in, fireT0)
	// newest first; too old, from the future and outside the box are dropped
	want := [][7]float64{{44.2, -121.5, 0.4, 0.5, 0, 375, 0}, {44.1, -121.5, 0.4, 0.5, 60, 375, 0}, {44, -121.5, 0.4, 0.5, 180, 375, 0}}
	if fmt.Sprint(out.D) != fmt.Sprint(want) || !out.Stale || !out.AsOf.Equal(fireT0) || out.Source != "firms" || out.Credit != creditFIRMS {
		t.Fatalf("%+v", out)
	}
	many := make([]fires.Detection, maxFires+5)
	for i := range many {
		many[i] = d(44, time.Duration(i)*time.Second)
	}
	if n := len(firesFrom(Inputs{Fires: &many}, fireT0).D); n != maxFires {
		t.Fatal(n)
	}
}

func TestFireFixtureStates(t *testing.T) {
	s := fixtureSnap(t, "fires")
	f := s.Fires
	if f == nil || len(f.D) < 500 || !f.AsOf.Equal(time.Date(2024, 9, 10, 22, 0, 0, 0, time.UTC)) || s.Status != "fixture" {
		t.Fatalf("%+v", s.Fires)
	}
	var viirs, modis int
	for _, d := range f.D {
		if !inFireBox(d[0], d[1]) || d[4] < 0 || d[4] > 24*60 {
			t.Fatal(d)
		}
		switch d[5] {
		case fires.VIIRS:
			viirs++
		case fires.MODIS:
			modis++
		}
	}
	if viirs == 0 || modis == 0 {
		t.Fatal(viirs, modis)
	}
	none := fixtureSnap(t, "fires-none").Fires
	if none == nil || len(none.D) != 0 {
		t.Fatalf("%+v", none)
	}
	for _, name := range []string{"clear", "smoke-heavy", "unavailable"} {
		if fixtureSnap(t, name).Fires != nil {
			t.Fatal(name)
		}
	}
}

func TestFiresLiveBoundedCalls(t *testing.T) {
	clk, rt, get := fireRig(t, fireServe(fireCSV(44, fireT0.Add(-time.Hour))))
	// four files, each with the one detection
	if out := get(); out == nil || len(out.D) != 4 || out.Stale {
		t.Fatalf("%+v", out)
	}
	for i := 0; i < 59; i++ {
		clk.add(time.Minute)
		get()
	}
	if rt.n() != 8 {
		t.Fatalf("%d calls in an hour, want 2 per file", rt.n())
	}
}

func TestFiresFaults(t *testing.T) {
	ok := fireCSV(44, fireT0.Add(-time.Hour))
	// one satellite file missing or malformed: the others show, marked stale
	for _, bad := range []func(string) (*http.Response, error){
		func(string) (*http.Response, error) { return reply(404, "no"), nil },
		fireServe("<html>oops</html>"),
		func(string) (*http.Response, error) { return nil, context.DeadlineExceeded },
	} {
		_, _, get := fireRig(t, func(p string) (*http.Response, error) {
			if strings.Contains(p, "MODIS") {
				return bad(p)
			}
			return fireServe(ok)(p)
		})
		if out := get(); out == nil || len(out.D) != 3 || !out.Stale {
			t.Fatalf("%+v", out)
		}
	}
	// all down on a cold start: no field at all
	_, _, get := fireRig(t, fireServe("junk"))
	if out := get(); out != nil {
		t.Fatalf("%+v", out)
	}
	// down after a good answer: the stored files stay, stale, then expire
	clk, rt, get := fireRig(t, fireServe(ok))
	get()
	rt.set(func(string) (*http.Response, error) { return reply(503, "no"), nil })
	clk.add(2 * time.Hour)
	if out := get(); out == nil || len(out.D) != 4 || !out.Stale {
		t.Fatalf("%+v", out)
	}
	clk.add(13 * time.Hour)
	if out := get(); out != nil {
		t.Fatalf("%+v", out)
	}
}

func TestFiresOversized(t *testing.T) {
	old := srcFIRMS.MaxBytes
	srcFIRMS.MaxBytes = 64
	t.Cleanup(func() { srcFIRMS.MaxBytes = old })
	_, _, get := fireRig(t, fireServe(fireCSV(44, fireT0)))
	if out := get(); out != nil {
		t.Fatalf("%+v", out)
	}
}

func TestWeatherFiresSwitch(t *testing.T) {
	for _, c := range []struct {
		val string
		on  bool
	}{{"", true}, {"off", false}} {
		t.Setenv("WEATHER", "live")
		t.Setenv("WEATHER_CACHE_DIR", t.TempDir())
		t.Setenv("WEATHER_FIRES", c.val)
		if c.val == "" {
			os.Unsetenv("WEATHER_FIRES")
		}
		if lp := FromEnv(smokeUA).prov.(liveProvider); lp.fires != c.on {
			t.Errorf("WEATHER_FIRES=%q: %v", c.val, lp.fires)
		}
	}
	// off: no call and no field
	_, rt, _ := fireRig(t, fireServe(""))
	in := Inputs{Stale: map[string]bool{}}
	liveProvider{c: upstream.NewClientWith(smokeUA, t.TempDir(), rt, time.Now)}.gatherFires(context.Background(), &in)
	if in.Fires != nil || rt.n() != 0 {
		t.Fatal("off still called")
	}
}
