package weather

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/aurora"
)

func stormInput(kp float64, prob []int, observed time.Time) Inputs {
	in := Inputs{Stale: map[string]bool{}, Aurora: &AuroraInput{Kp: []aurora.KpRow{{Start: stormAt, Kp: kp, Kind: "observed"}}}}
	if prob != nil {
		in.Aurora.Oval = &aurora.Oval{Observed: observed, Forecast: observed.Add(time.Hour), Prob: prob}
	}
	return in
}

func TestAuroraVisibleOnlyByBothRules(t *testing.T) {
	strong := []int{0, 0, 0, 0, 12, 30, 40, 55, 60, 70}
	quiet := make([]int, 10)
	for _, c := range []struct {
		name    string
		in      Inputs
		visible bool
	}{
		{"storm", stormInput(8.33, strong, stormAt), true},
		{"exactly 7-", stormInput(6.67, strong, stormAt), true},
		{"Kp too low", stormInput(6.33, strong, stormAt), false},
		{"nothing inside the view line", stormInput(8, quiet, stormAt), false},
		{"no OVATION", stormInput(8, nil, stormAt), false},
		{"old model run", stormInput(8, strong, stormAt.Add(-2*time.Hour)), false},
		{"model run from the future", stormInput(8, strong, stormAt.Add(time.Hour)), false},
	} {
		a := auroraFrom(c.in, stormAt.Add(5*time.Minute))
		if a == nil || a.Visible != c.visible {
			t.Errorf("%s: %+v", c.name, a)
			continue
		}
		if c.visible && (a.Probability != 70 || a.EdgeLat != 48 || a.Time == nil) {
			t.Errorf("%s: %+v", c.name, a)
		}
	}
	if auroraFrom(Inputs{}, stormAt) != nil || auroraFrom(stormInput(9, strong, stormAt), stormAt.Add(4*time.Hour)) != nil {
		t.Error("something claimed without a Kp window for now")
	}
}

func TestAuroraFixtureStates(t *testing.T) {
	for name, visible := range map[string]bool{"aurora-storm": true, "aurora-cloudy": true, "aurora-quiet": false} {
		p, err := fixtureProvider(name)
		if err != nil {
			t.Fatal(err)
		}
		f := p.(*fixture)
		s := Build(f.gather(context.Background(), f.at), f.at)
		if s.Aurora == nil || s.Aurora.Visible != visible || s.Bend == nil || s.Status == "unavailable" {
			t.Fatalf("%s: %+v status %s", name, s.Aurora, s.Status)
		}
		if cloudy := s.Clouds != nil && s.Clouds.Cover == 1; cloudy != (name == "aurora-cloudy") {
			t.Fatalf("%s: clouds %+v", name, s.Clouds)
		}
	}
}

// The quiet case is the usual one: OVATION must not even be asked for.
func TestAuroraOvationOnlyDuringAStorm(t *testing.T) {
	now := stormAt.Add(time.Minute)
	for _, c := range []struct {
		kpFile string
		calls  int
	}{{"fixtures/kp-quiet.json", 1}, {"fixtures/kp-20240511.json", 2}} {
		kp, err := os.ReadFile(c.kpFile)
		if err != nil {
			t.Fatal(err)
		}
		ov, err := os.ReadFile("fixtures/ovation-storm.json")
		if err != nil {
			t.Fatal(err)
		}
		var asked []string
		up := &bodies{m: map[string][]byte{urlKp: kp, urlOvation: ov}, asked: &asked}
		cl := upstream.NewClientWith("test (test@example.com)", "", up, time.Now)
		p := liveProvider{c: cl, aurora: true}
		in := Inputs{Stale: map[string]bool{}}
		p.gatherAurora(context.Background(), now, &in)
		p.gatherAurora(context.Background(), now, &in) // cached: no more calls
		if len(asked) != c.calls {
			t.Fatalf("%s: calls %v", c.kpFile, asked)
		}
		if in.Aurora == nil || (in.Aurora.Oval != nil) != (c.calls == 2) {
			t.Fatalf("%s: %+v", c.kpFile, in.Aurora)
		}
	}
}

// bodies answers each URL with its body (404 without one) and notes it.
type bodies struct {
	mu    sync.Mutex
	m     map[string][]byte
	asked *[]string
}

func (b *bodies) RoundTrip(r *http.Request) (*http.Response, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	*b.asked = append(*b.asked, r.URL.String())
	body, ok := b.m[r.URL.String()]
	code := http.StatusOK
	if !ok {
		code = http.StatusNotFound
	}
	return &http.Response{StatusCode: code, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(body)), Request: r}, nil
}

func TestAuroraBadOrMissingUpstream(t *testing.T) {
	for _, body := range [][]byte{nil, []byte("<html>"), []byte(`[]`)} {
		var asked []string
		m := map[string][]byte{}
		if body != nil {
			m[urlKp] = body
		}
		cl := upstream.NewClientWith("test (test@example.com)", "", &bodies{m: m, asked: &asked}, time.Now)
		in := Inputs{Stale: map[string]bool{}}
		liveProvider{c: cl, aurora: true}.gatherAurora(context.Background(), stormAt, &in)
		if in.Aurora != nil {
			t.Fatalf("%q: %+v", body, in.Aurora)
		}
	}
	// switched off: no call at all
	var asked []string
	cl := upstream.NewClientWith("test (test@example.com)", "", &bodies{asked: &asked}, time.Now)
	liveProvider{c: cl}.gatherAurora(context.Background(), stormAt, &Inputs{})
	if len(asked) != 0 {
		t.Fatal(asked)
	}
}

func TestAuroraSourceRates(t *testing.T) {
	for _, s := range []*upstream.Source{srcKp, srcOvation} {
		if s.MinInterval < 15*time.Minute || s.HourlyCeiling > 5 || s.HourlyCeiling == 0 {
			t.Errorf("%s: %v %d", s.Name, s.MinInterval, s.HourlyCeiling)
		}
	}
}

func TestAuroraSwitch(t *testing.T) {
	t.Setenv("WEATHER", "live")
	t.Setenv("WEATHER_CACHE_DIR", t.TempDir())
	for val, on := range map[string]bool{"": true, "swpc": true, "off": false, "other": false} {
		t.Setenv("WEATHER_AURORA", val)
		lp := FromEnv("test (test@example.com)").prov.(liveProvider)
		if lp.aurora != on {
			t.Errorf("WEATHER_AURORA=%q: %v", val, lp.aurora)
		}
	}
	b, err := json.Marshal(Build(Inputs{}, stormAt))
	if err != nil || string(b) == "" {
		t.Fatal(err)
	}
}
