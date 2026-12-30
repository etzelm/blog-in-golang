package weather

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/goes"
)

// satInputs are a goes-* state's inputs at its recorded moment.
func satInputs(t *testing.T, name string) (Inputs, time.Time) {
	t.Helper()
	p, err := fixtureProvider(name)
	if err != nil {
		t.Fatal(err)
	}
	at := p.(*fixture).at
	return p.gather(context.Background(), at), at
}

func TestSatelliteHighCloudOverClearStations(t *testing.T) {
	in, at := satInputs(t, "goes-high")
	s := satelliteFrom(in, at)
	if s == nil || !s.Used || s.Mean < 0.9 || s.Base != "estimate" || s.BaseM == nil || len(s.Cover) != goes.Cells {
		t.Fatalf("%+v", s)
	}
	// automated stations saw nothing below 12,000 ft, the lowest at 938 m
	if *s.BaseM < 938+asosCeilometerM || *s.BaseM > satTopM {
		t.Fatal(*s.BaseM)
	}
	b, err := json.Marshal(s)
	if err != nil || len(b) > 5000 {
		t.Fatal(len(b), err)
	}
}

func TestSatelliteUsesStationBase(t *testing.T) {
	in, at := satInputs(t, "goes-deck")
	s := satelliteFrom(in, at)
	// Bend reports overcast 1,500 m above the 1,055 m field
	if s == nil || !s.Used || s.Base != "KBDN" || *s.BaseM != 2555 {
		t.Fatalf("%+v", s)
	}
}

func TestSatelliteBlindToLowCloud(t *testing.T) {
	in, at := satInputs(t, "goes-blind")
	s := satelliteFrom(in, at)
	if s == nil || s.Used || s.Cover != nil || s.BaseM != nil || !strings.Contains(s.Note, "KBDN") {
		t.Fatalf("%+v", s)
	}
	// the forecast or station sheet stays as it was
	snap := Build(in, at)
	if snap.Clouds == nil || snap.Clouds.Source != "KBDN" || snap.Clouds.Cover != 1 {
		t.Fatalf("%+v", snap.Clouds)
	}
}

func TestSatellitePatchyAndFew(t *testing.T) {
	in, at := satInputs(t, "goes-patchy")
	s := satelliteFrom(in, at)
	if s == nil || !s.Used || s.Mean < 0.2 || s.Mean > 0.8 {
		t.Fatalf("%+v", s)
	}
	// few clouds say nothing about the pixels and give no base
	in.Obs["KBDN"].Clouds = []CloudLayer{{Amount: "FEW", BaseM: f64(600)}}
	if s = satelliteFrom(in, at); !s.Used || s.Base != "estimate" {
		t.Fatalf("%+v", s)
	}
}

func TestSatelliteEstimateWithoutAutomatedStations(t *testing.T) {
	in, at := satInputs(t, "goes-patchy")
	for _, o := range in.Obs {
		o.Auto = false
	}
	for i := range in.Sat.BT { // warm low cloud tops, about 0 C
		if in.Sat.BT[i] < goes.Offset {
			in.Sat.BT[i] = goes.Offset - 12
		}
	}
	s := satelliteFrom(in, at)
	if s == nil || !s.Used || s.BaseM == nil || *s.BaseM >= 938+asosCeilometerM || *s.BaseM < 1055+300 {
		t.Fatalf("%+v", s)
	}
}

func TestSatelliteNotShown(t *testing.T) {
	in, at := satInputs(t, "goes-patchy")
	sat := *in.Sat
	for name, f := range map[string]func(*Inputs){
		"no image":    func(in *Inputs) { in.Sat = nil },
		"old image":   func(in *Inputs) { s := sat; s.Time = at.Add(-maxSatAge - time.Minute); in.Sat = &s },
		"from ahead":  func(in *Inputs) { s := sat; s.Time = at.Add(time.Hour); in.Sat = &s },
		"bad pixels":  func(in *Inputs) { s := sat; s.BT = s.BT[:10]; in.Sat = &s },
		"no stations": func(in *Inputs) { in.Obs = nil },
		"no temperature": func(in *Inputs) {
			obs := map[string]*Obs{}
			for id, o := range in.Obs {
				c := *o
				c.TempC = nil
				obs[id] = &c
			}
			in.Obs = obs
		},
	} {
		c := in
		f(&c)
		if s := satelliteFrom(c, at); s != nil {
			t.Errorf("%s: %+v", name, s)
		}
	}
}

// gibsRT is a fake GIBS: it records every call.
type gibsRT struct {
	mu    sync.Mutex
	urls  []string
	image func() (int, string)
}

func (r *gibsRT) RoundTrip(req *http.Request) (*http.Response, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if req.URL.Host != hostGIBS {
		return nil, fmt.Errorf("unexpected host %s", req.URL.Host)
	}
	r.urls = append(r.urls, req.URL.String())
	code, body := r.image()
	return &http.Response{StatusCode: code, Header: http.Header{"Cache-Control": {"no-store"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestSatelliteLiveFetch(t *testing.T) {
	captureLog(t)
	recorded, err := os.ReadFile("goes/testdata/band13.png")
	if err != nil {
		t.Fatal(err)
	}
	clk := newFakeClock(time.Date(2026, 12, 28, 5, 3, 0, 0, time.UTC))
	rt := &gibsRT{image: func() (int, string) { return 200, string(recorded) }}
	p := liveProvider{c: upstream.NewClientWith("(test.example, contact@test.example)", t.TempDir(), rt, clk.now), goes: true}
	gather := func() Inputs {
		in := Inputs{Stale: map[string]bool{}}
		p.gatherSatellite(context.Background(), clk.now(), &in)
		return in
	}
	in := gather()
	// 05:03 less 40 minutes, down to the 10-minute step
	at := time.Date(2026, 12, 28, 4, 20, 0, 0, time.UTC)
	if in.Sat == nil || in.Stale["goes"] || len(in.Sat.BT) != goes.Cells || !in.Sat.Time.Equal(at) {
		t.Fatalf("%+v", in.Sat)
	}
	if !strings.Contains(rt.urls[0], "TIME=2026-12-28T04:20:00Z") {
		t.Fatal(rt.urls)
	}
	// two hours of a visitor every 30 s: never more often than every 10 minutes
	for range 240 {
		clk.add(30 * time.Second)
		gather()
	}
	if n := len(rt.urls); n > 14 {
		t.Fatalf("%d calls in two hours", n)
	}
	// GIBS failing: the stored image until it is too old, then nothing
	rt.image = func() (int, string) { return 500, "no" }
	clk.add(11 * time.Minute)
	if in = gather(); in.Sat == nil || !in.Stale["goes"] {
		t.Fatalf("%+v %v", in.Sat, in.Stale)
	}
	clk.add(2 * time.Hour)
	if in = gather(); in.Sat != nil {
		t.Fatalf("%+v", in.Sat)
	}
}

func TestSatelliteBadAnswers(t *testing.T) {
	captureLog(t)
	t0 := time.Date(2026, 12, 28, 5, 3, 0, 0, time.UTC)
	var blank bytes.Buffer
	if err := png.Encode(&blank, image.NewRGBA(image.Rect(0, 0, goes.Cols, goes.Rows))); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{"blank image": blank.String(), "error document": "<ServiceExceptionReport/>"} {
		clk := newFakeClock(t0)
		rt := &gibsRT{image: func() (int, string) { return 200, body }}
		p := liveProvider{c: upstream.NewClientWith("(test.example, contact@test.example)", t.TempDir(), rt, clk.now), goes: true}
		in := Inputs{Stale: map[string]bool{}}
		p.gatherSatellite(context.Background(), t0, &in)
		if in.Sat != nil {
			t.Errorf("%s: %+v", name, in.Sat)
		}
	}
	// switched off: no call at all
	in := Inputs{}
	liveProvider{}.gatherSatellite(context.Background(), t0, &in)
	if in.Sat != nil {
		t.Fatal("off")
	}
}

func TestSatelliteSwitch(t *testing.T) {
	for value, want := range map[string]bool{"": true, "gibs": true, "off": false, "nope": false} {
		captureLog(t)
		t.Setenv("WEATHER", "live")
		t.Setenv("WEATHER_GOES", value)
		t.Setenv("WEATHER_CACHE_DIR", t.TempDir())
		p, ok := FromEnv("(test.example, contact@test.example)").prov.(liveProvider)
		if !ok || p.goes != want {
			t.Errorf("%q: %v", value, p.goes)
		}
	}
}

func TestSatelliteFixtureStatesServe(t *testing.T) {
	for name, used := range map[string]bool{"goes-high": true, "goes-patchy": true, "goes-deck": true, "goes-blind": false} {
		s := fixtureSnap(t, name)
		if s.Satellite == nil || s.Satellite.Used != used || s.Status != "fixture" {
			t.Errorf("%s: %+v", name, s.Satellite)
		}
	}
	if s := fixtureSnap(t, "clear"); s.Satellite != nil {
		t.Error("clear carries a satellite image")
	}
}
