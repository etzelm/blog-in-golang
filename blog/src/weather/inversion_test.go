package weather

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

// recordedInversion builds inputs from a recorded file, at its own time.
func recordedInversion(t *testing.T, file string) (Inputs, time.Time) {
	t.Helper()
	obs, temps, err := loadInversion(file)
	if err != nil {
		t.Fatal(err)
	}
	in := Inputs{Obs: obs, ObsStale: map[string]bool{}, Stale: map[string]bool{}, SnotelTemps: temps}
	var now time.Time
	for _, o := range obs {
		if o.Time.After(now) {
			now = o.Time
		}
	}
	return in, now.Add(10 * time.Minute)
}

func TestInversionRecordedFog(t *testing.T) {
	// 2026-12-20: fog at Bend (1/4 mile) and Redmond, high sites up to 4.9 C
	// warmer
	in, now := recordedInversion(t, inversionFiles["inversion"])
	v := inversionFrom(in, now)
	if v == nil {
		t.Fatal("no inversion")
	}
	// floor: median of 1055, 938, 991 m; lowest warm site: Mckenzie, 4770 ft
	if v.Kind != "fog" || v.Density != 1 || v.FloorM != 991 || v.WarmM != 1454 || v.TopM != 1222 || v.StrengthC != 4.9 || v.VisKm == nil || *v.VisKm != 0.4 {
		t.Fatalf("%+v", v)
	}
	if v.LapseCKm >= 0 || v.RH == nil || *v.RH != 100 {
		t.Fatalf("lapse %v rh %v", v.LapseCKm, v.RH)
	}
	// Hogg Pass is only 1.7 C warmer: not among the warm sites
	if !reflect.DeepEqual(v.High, []string{"Mckenzie", "Ochoco Meadows", "Irish Taylor", "Three Creeks Meadow"}) {
		t.Fatalf("high %v", v.High)
	}
}

func TestInversionRecordedHaze(t *testing.T) {
	// 2026-11-09: clear, 10 miles visibility, about 85 % humidity
	in, now := recordedInversion(t, inversionFiles["inversion-haze"])
	v := inversionFrom(in, now)
	if v == nil || v.Kind != "haze" || v.TopM != 1222 || *v.RH != 85 || v.Density != 0.78 || *v.VisKm != 16.09 {
		t.Fatalf("%+v", v)
	}
}

func TestInversionRecordedNormalProfile(t *testing.T) {
	obs, _, err := loadRecorded()
	if err != nil {
		t.Fatal(err)
	}
	_, temps, err := loadInversion(normalTemps)
	if err != nil || len(temps) != 5 {
		t.Fatal(len(temps), err)
	}
	in := Inputs{Obs: obs, SnotelTemps: temps}
	if v := inversionFrom(in, obs["KBDN"].Time.Add(10*time.Minute)); v != nil {
		t.Fatalf("inversion on a normal evening: %+v", v)
	}
}

// synth: two valley stations at -5 C and high sites at the given temperatures
func synth(now time.Time, high ...float64) Inputs {
	obs := map[string]*Obs{}
	for _, id := range []string{"KBDN", "KRDM"} {
		obs[id] = &Obs{Station: id, Time: now.Add(-10 * time.Minute), TempC: f64(-5)}
	}
	in := Inputs{Obs: obs, ObsStale: map[string]bool{}, Stale: map[string]bool{}}
	for i, c := range high {
		s := snow.TempSites[i]
		in.SnotelTemps = append(in.SnotelTemps, snow.Temp{Triplet: s.Triplet, Name: s.Name, ElevM: s.ElevM, C: c, Time: now.Add(-time.Hour)})
	}
	return in
}

func TestInversionThresholds(t *testing.T) {
	now := time.Date(2026, 12, 20, 19, 0, 0, 0, time.UTC)
	for name, tc := range map[string]struct {
		high []float64
		want bool
	}{
		"two sites 2 C warmer":       {[]float64{-3, -3}, true},
		"just under the margin":      {[]float64{-3.1, -3.1}, false},
		"one warm site only":         {[]float64{3}, false},
		"warm sites are a minority":  {[]float64{0, 0, -9, -9, -9}, false},
		"half of the sites are warm": {[]float64{0, 0, -9, -9}, true},
		"colder aloft, as usual":     {[]float64{-8, -9, -10}, false},
		"no high sites":              {nil, false},
	} {
		if got := inversionFrom(synth(now, tc.high...), now) != nil; got != tc.want {
			t.Errorf("%s: inversion = %v", name, got)
		}
	}
}

func TestInversionOffWhenMissingOrStale(t *testing.T) {
	now := time.Date(2026, 12, 20, 19, 0, 0, 0, time.UTC)
	base := func() Inputs { return synth(now, 0, 0) }
	if inversionFrom(base(), now) == nil {
		t.Fatal("baseline")
	}
	for name, change := range map[string]func(*Inputs){
		"snotel served stale":    func(in *Inputs) { in.Stale["snotel"] = true },
		"a valley station stale": func(in *Inputs) { in.ObsStale["KBDN"] = true },
		"one valley station":     func(in *Inputs) { delete(in.Obs, "KRDM") },
		"no temperature":         func(in *Inputs) { in.Obs["KRDM"].TempC = nil },
		"old observation":        func(in *Inputs) { in.Obs["KRDM"].Time = now.Add(-invValleyAge - time.Minute) },
		"observation in future":  func(in *Inputs) { in.Obs["KRDM"].Time = now.Add(maxFuture + time.Minute) },
		"old high readings": func(in *Inputs) {
			for i := range in.SnotelTemps {
				in.SnotelTemps[i].Time = now.Add(-invHighAge - time.Minute)
			}
		},
		"high site too low": func(in *Inputs) { in.SnotelTemps[0].ElevM = 1100 },
	} {
		in := base()
		change(&in)
		if v := inversionFrom(in, now); v != nil {
			t.Errorf("%s: %+v", name, v)
		}
	}
}

func TestInversionFogOrHaze(t *testing.T) {
	now := time.Date(2026, 12, 20, 19, 0, 0, 0, time.UTC)
	for name, tc := range map[string]struct {
		dew, vis *float64
		present  string
		want     string
		density  float64
	}{
		"low visibility":            {nil, f64(400), "", "fog", 1},
		"fog reported":              {nil, nil, "fog", "fog", 1},
		"mist is not fog":           {nil, f64(9000), "fog_mist", "haze", 0.3},
		"saturated, no visibility":  {f64(-5), nil, "", "fog", 1},
		"saturated but 10 miles":    {f64(-5), f64(16000), "", "haze", 1},
		"dry":                       {f64(-15), f64(16000), "", "haze", 0.3},
		"no humidity or visibility": {nil, nil, "", "haze", 0.3},
	} {
		in := synth(now, 0, 0)
		for _, o := range in.Obs {
			o.DewC, o.VisM = tc.dew, tc.vis
			if tc.present != "" {
				o.Present = []Present{{Weather: tc.present}}
			}
		}
		v := inversionFrom(in, now)
		if v == nil || v.Kind != tc.want || v.Density != tc.density {
			t.Errorf("%s: %+v", name, v)
		}
	}
}

func TestRelativeHumidity(t *testing.T) {
	// psychrometric table values: 20 C with dew point 10 C is 52.5 %
	for _, c := range []struct{ t, td, want float64 }{{20, 10, 52.5}, {5, 5, 100}, {0, -10, 46.9}, {1, 3, 100}} {
		if got := relativeHumidity(c.t, c.td); math.Abs(got-c.want) > 0.2 {
			t.Errorf("rh(%v, %v) = %v, want %v", c.t, c.td, got, c.want)
		}
	}
}

func TestInversionFixtureSnapshots(t *testing.T) {
	t.Setenv("WEATHER", "fixtures")
	s := FromEnv("")
	for state, kind := range map[string]string{"inversion": "fog", "inversion-haze": "haze", "clear": "", "overcast": "", "unavailable": ""} {
		snap := decodeSnap(t, get(router(s.states[state])))
		got := ""
		if snap.Inversion != nil {
			got = snap.Inversion.Kind
		}
		if got != kind {
			t.Errorf("%s: inversion %q, want %q", state, got, kind)
		}
	}
}

func TestSnotelCallWithTemperatures(t *testing.T) {
	u := withTemps(snotelURL(snStart))
	for _, want := range []string{"&elements=SNWD,TOBS&", "671:OR:SNTL", "815:OR:SNTL"} {
		if !strings.Contains(u, want) {
			t.Errorf("%s lacks %s", u, want)
		}
	}
	if strings.Count(u, "815:OR:SNTL") != 1 {
		t.Errorf("station listed twice: %s", u)
	}
}

func TestSnotelStoredForm(t *testing.T) {
	body := []byte(`[{"stationTriplet":"815:OR:SNTL","data":[
	 {"stationElement":{"elementCode":"SNWD","storedUnitCode":"in"},"values":[{"date":"2026-12-26 15:00","value":20}]},
	 {"stationElement":{"elementCode":"TOBS","storedUnitCode":"degF"},"values":[{"date":"2026-12-26 14:00","value":50},{"date":"2026-12-26 15:00","value":41},{"date":"2026-12-26 16:00","value":999},{"date":"bad","value":30},{"date":"2026-12-26 16:00","value":null}]},
	 {"stationElement":{"elementCode":"TOBS","storedUnitCode":"degC"},"values":[{"date":"2026-12-26 16:00","value":1}]}]}]`)
	b, err := decodeSnotel(body)
	if err != nil {
		t.Fatal(err)
	}
	s, ok := decodeStoredSnotel(b)
	if !ok || len(s.Depth) != 1 || len(s.Temps) != 1 || s.Temps[0].C != 5 || s.Temps[0].Time.Hour() != 23 {
		t.Fatalf("%+v", s)
	}
	// the array an earlier release stored on disk
	old, _ := json.Marshal(s.Depth)
	if s, ok = decodeStoredSnotel(old); !ok || len(s.Depth) != 1 || s.Temps != nil {
		t.Fatalf("old form: %+v %v", s, ok)
	}
	if _, ok = decodeStoredSnotel([]byte("{")); ok {
		t.Fatal("garbage accepted")
	}
	for _, bad := range []string{`{}`, `[` + strings.Repeat(`{},`, 64) + `{}]`} {
		if _, err := snow.ParseSnotelTemps([]byte(bad)); err == nil {
			t.Errorf("accepted %.20s", bad)
		}
	}
}

func TestInversionSwitch(t *testing.T) {
	t.Setenv("WEATHER", "live")
	t.Setenv("WEATHER_CACHE_DIR", t.TempDir())
	for val, want := range map[string]bool{"": true, "off": false} {
		t.Setenv("WEATHER_INVERSION", val)
		lp, ok := FromEnv("(test.example, contact@test.example)").prov.(liveProvider)
		if !ok || lp.inversion != want {
			t.Errorf("WEATHER_INVERSION=%q: %v", val, lp.inversion)
		}
	}
	// off: the call is the depth call, and no temperatures reach the snapshot
	var in Inputs
	in.Stale = map[string]bool{}
	liveProvider{}.gatherSnow(context.Background(), snStart, &in)
	if in.SnotelTemps != nil {
		t.Fatal("temperatures without a provider")
	}
}

type awdbOnly struct{ urls []string }

func (a *awdbOnly) RoundTrip(r *http.Request) (*http.Response, error) {
	status, body := 404, ""
	if r.URL.Host == hostAWDB {
		a.urls = append(a.urls, r.URL.String())
		status, body = 200, `[{"stationTriplet":"815:OR:SNTL","data":[{"stationElement":{"elementCode":"TOBS","storedUnitCode":"degF"},"values":[{"date":"2026-12-26 16:00","value":41}]}]}]`
	}
	return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}

func TestInversionLiveFetchIsOneCall(t *testing.T) {
	for _, on := range []bool{true, false} {
		rt := &awdbOnly{}
		c := upstream.NewClientWith("(test.example, contact@test.example)", t.TempDir(), rt, func() time.Time { return snStart })
		p := liveProvider{c: c, snow: &snowFetch{}, inversion: on}
		in := Inputs{Stale: map[string]bool{}}
		p.gatherSnow(context.Background(), snStart, &in)
		snSettle(t, p.snow)
		if len(rt.urls) != 1 || strings.Contains(rt.urls[0], "TOBS") != on {
			t.Fatalf("on=%v: calls %v", on, rt.urls)
		}
		if (len(in.SnotelTemps) == 1) != on {
			t.Fatalf("on=%v: temps %v", on, in.SnotelTemps)
		}
	}
}
