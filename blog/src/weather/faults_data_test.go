package weather

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// jsonMut edits the JSON body of the kinds that match.
func jsonMut(match func(kind string) bool, f func(e *faultEnv, m map[string]any)) func(e *faultEnv) func(kind string, b []byte) []byte {
	return func(e *faultEnv) func(kind string, b []byte) []byte {
		return func(kind string, b []byte) []byte {
			if !match(kind) {
				return b
			}
			var m map[string]any
			if err := json.Unmarshal(b, &m); err != nil {
				panic(err)
			}
			f(e, m)
			out, err := json.Marshal(m)
			if err != nil {
				panic(err)
			}
			return out
		}
	}
}

func isObs(kind string) bool  { return strings.HasPrefix(kind, "obs:") }
func isGrid(kind string) bool { return kind == "grid" }
func props(m map[string]any) map[string]any {
	p, _ := m["properties"].(map[string]any)
	return p
}
func sub(m map[string]any, k string) map[string]any { v, _ := m[k].(map[string]any); return v }

func mutHandler(m func(e *faultEnv) func(kind string, b []byte) []byte) func(e *faultEnv) http.HandlerFunc {
	return func(e *faultEnv) http.HandlerFunc { return e.serve(m(e)) }
}

// Row 9: schema drift in the observation documents. A change that leaves
// the data we need intact is accepted (extra fields are ignored); a change
// that removes or retypes what we need rejects the record and keeps the old
// one, stale. An optional value that goes missing or null is simply absent:
// nothing is invented to fill it.
func TestFaultSchemaDriftObservations(t *testing.T) {
	for _, v := range []struct {
		name   string
		f      func(e *faultEnv, m map[string]any)
		reject bool
	}{
		{"missing-timestamp", func(e *faultEnv, m map[string]any) { delete(props(m), "timestamp") }, true},
		{"missing-properties", func(e *faultEnv, m map[string]any) { delete(m, "properties") }, true},
		{"renamed-station", func(e *faultEnv, m map[string]any) {
			p := props(m)
			p["stationId"] = p["station"]
			delete(p, "station")
		}, true},
		{"renamed-temperature", func(e *faultEnv, m map[string]any) {
			p := props(m)
			p["temp"] = p["temperature"]
			delete(p, "temperature")
		}, false},
		{"wrong-type-value", func(e *faultEnv, m map[string]any) { sub(props(m), "temperature")["value"] = "hot" }, true},
		{"wrong-type-timestamp", func(e *faultEnv, m map[string]any) { props(m)["timestamp"] = 1766800000 }, true},
		{"wrong-type-layers", func(e *faultEnv, m map[string]any) { props(m)["cloudLayers"] = "none" }, true},
		{"wrong-unit", func(e *faultEnv, m map[string]any) { sub(props(m), "temperature")["unitCode"] = "wmoUnit:degF" }, true},
		{"null-values", func(e *faultEnv, m map[string]any) {
			for _, k := range []string{"temperature", "dewpoint", "windSpeed", "windGust", "windDirection", "visibility"} {
				sub(props(m), k)["value"] = nil
			}
		}, false},
		{"extra-fields", func(e *faultEnv, m map[string]any) {
			m["surprise"] = map[string]any{"a": 1}
			props(m)["newThing"] = []any{1, 2, 3}
			sub(props(m), "temperature")["extra"] = "x"
		}, false},
	} {
		t.Run(v.name, func(t *testing.T) {
			mut := jsonMut(isObs, v.f)
			t.Run("cold", func(t *testing.T) {
				e := newFaultEnv(t)
				e.setHandler(mutHandler(mut)(e))
				before := sample(t, "invalid")
				e.get()
				waitIdle(t, e.s)
				snap, _ := e.get()
				errs, _ := before.grew(sample(t, "invalid"), "nws-obs")
				if v.reject {
					if snap.Bend != nil || len(snap.Stations) != 0 || errs < 1 {
						t.Fatalf("rejected drift shown: bend %+v, errors +%v", snap.Bend, errs)
					}
					return
				}
				if snap.Bend == nil || snap.Status != "live" || errs != 0 {
					t.Fatalf("accepted drift: status %s bend %v errors +%v", snap.Status, snap.Bend, errs)
				}
				if strings.Contains(v.name, "null") || strings.Contains(v.name, "renamed") {
					if snap.Bend.TempF != nil || snap.Bend.WindMph != nil && v.name == "null-values" {
						t.Fatalf("a missing value was invented: %+v", snap.Bend)
					}
				}
			})
			t.Run("warm", func(t *testing.T) {
				e := newFaultEnv(t)
				e.warm()
				e.setHandler(mutHandler(mut)(e))
				snap := e.visit(6 * time.Minute)
				if v.reject {
					if snap.Bend == nil || !snap.Bend.Stale || !snap.Bend.Time.Equal(recordedObsTime(t)) || snap.Bend.TempF == nil {
						t.Fatalf("after rejected drift want the old observation, stale: %+v", snap.Bend)
					}
					if !e.logged(".") {
						t.Fatal("rejection not logged")
					}
				} else if snap.Bend == nil || snap.Bend.Stale {
					t.Fatalf("accepted drift is stale: %+v", snap.Bend)
				}
				e.checkCeilings()
			})
		})
	}
}

// Row 9, forecast grid documents.
func TestFaultSchemaDriftGrid(t *testing.T) {
	for _, v := range []struct {
		name   string
		f      func(e *faultEnv, m map[string]any)
		reject bool
	}{
		{"missing-layer", func(e *faultEnv, m map[string]any) { delete(props(m), "skyCover") }, true},
		{"renamed-updateTime", func(e *faultEnv, m map[string]any) {
			p := props(m)
			p["updated"] = p["updateTime"]
			delete(p, "updateTime")
		}, true},
		{"wrong-type-values", func(e *faultEnv, m map[string]any) { sub(props(m), "snowLevel")["values"] = "many" }, true},
		{"wrong-uom", func(e *faultEnv, m map[string]any) { sub(props(m), "temperature")["uom"] = "wmoUnit:degF" }, true},
		{"null-element-values", func(e *faultEnv, m map[string]any) {
			for _, x := range sub(props(m), "skyCover")["values"].([]any) {
				x.(map[string]any)["value"] = nil
			}
		}, false},
		{"extra-fields", func(e *faultEnv, m map[string]any) {
			m["extra"] = true
			props(m)["newLayer"] = map[string]any{"uom": "x", "values": []any{}}
		}, false},
	} {
		t.Run(v.name, func(t *testing.T) {
			mut := jsonMut(isGrid, v.f)
			recorded := read(t, "fixtures/grid-PDT-35-41.json")
			g, err := parseGrid(recorded)
			if err != nil {
				t.Fatal(err)
			}
			t.Run("cold", func(t *testing.T) {
				e := newFaultEnv(t)
				e.setHandler(mutHandler(mut)(e))
				before := sample(t, "invalid")
				e.get()
				waitIdle(t, e.s)
				snap, _ := e.get()
				errs, _ := before.grew(sample(t, "invalid"), "nws-grid")
				if v.reject && (snap.Forecast != nil || errs < 1) {
					t.Fatalf("rejected grid shown: %+v errors +%v", snap.Forecast, errs)
				}
				if !v.reject && (snap.Forecast == nil || errs != 0) {
					t.Fatalf("accepted grid missing: errors +%v", errs)
				}
				if snap.Bend == nil {
					t.Fatal("a bad grid took the observations down")
				}
			})
			t.Run("warm", func(t *testing.T) {
				e := newFaultEnv(t)
				e.warm()
				e.setHandler(mutHandler(mut)(e))
				snap := e.visit(61 * time.Minute) // the grid is refetched hourly
				if snap.Forecast == nil || (v.reject && !snap.Forecast.Update.Equal(g.Update)) {
					t.Fatalf("forecast after drift: %+v want the old update time %s", snap.Forecast, g.Update)
				}
				e.checkCeilings()
			})
		})
	}
}

// Row 10: absurd values never reach the snapshot.
func TestFaultAbsurdObservationValues(t *testing.T) {
	setVal := func(field string, v any) func(e *faultEnv, m map[string]any) {
		return func(e *faultEnv, m map[string]any) { sub(props(m), field)["value"] = v }
	}
	for _, v := range []struct {
		name   string
		f      func(e *faultEnv, m map[string]any)
		reject bool // refused by the parser, else dropped by Build (time rules)
	}{
		{"temperature-200C", setVal("temperature", 200.0), true},
		{"temperature-minus-90C", setVal("temperature", -90.0), true},
		{"wind-500-kmh", setVal("windSpeed", 500.0), true},
		{"wind-negative", setVal("windSpeed", -3.0), true},
		{"gust-500-kmh", setVal("windGust", 500.0), true},
		{"wind-direction-720", setVal("windDirection", 720.0), true},
		{"visibility-negative", setVal("visibility", -1.0), true},
		{"visibility-2000-km", setVal("visibility", 2000000.0), true},
		{"timestamp-30-min-ahead", func(e *faultEnv, m map[string]any) {
			props(m)["timestamp"] = e.clk.now().Add(30 * time.Minute).UTC().Format(time.RFC3339)
		}, false},
		{"timestamp-3-hours-old", func(e *faultEnv, m map[string]any) {
			props(m)["timestamp"] = e.clk.now().Add(-3 * time.Hour).UTC().Format(time.RFC3339)
		}, false},
	} {
		t.Run(v.name, func(t *testing.T) {
			mut := jsonMut(isObs, v.f)
			t.Run("cold", func(t *testing.T) {
				e := newFaultEnv(t)
				e.setHandler(mutHandler(mut)(e))
				e.get()
				waitIdle(t, e.s)
				snap, _ := e.get()
				if snap.Bend != nil || len(snap.Stations) != 0 {
					t.Fatalf("an absurd record was shown: %+v", snap.Bend)
				}
				if snap.Status != "partial" { // radar and forecast are fine
					t.Fatalf("status %s", snap.Status)
				}
			})
			t.Run("one-station", func(t *testing.T) {
				// only Bend reports nonsense: the next station takes over
				e := newFaultEnv(t)
				e.setHandler(e.serve(func(kind string, b []byte) []byte {
					if kind == "obs:KBDN" {
						return mut(e)(kind, b)
					}
					return b
				}))
				e.get()
				waitIdle(t, e.s)
				snap, _ := e.get()
				if snap.Bend == nil || snap.Bend.Station != "KRDM" || len(snap.Stations) != 3 {
					t.Fatalf("want KRDM to take over: %+v (%d stations)", snap.Bend, len(snap.Stations))
				}
			})
			if !v.reject {
				return
			}
			t.Run("warm", func(t *testing.T) {
				e := newFaultEnv(t)
				old := e.warm()
				e.setHandler(mutHandler(mut)(e))
				before := sample(t, "invalid")
				snap := e.visit(6 * time.Minute)
				if snap.Bend == nil || !snap.Bend.Stale || !snap.Bend.Time.Equal(recordedObsTime(t)) || *snap.Bend.TempF != *old.Bend.TempF {
					t.Fatalf("the old observation must stay, stale: %+v", snap.Bend)
				}
				if errs, calls := before.grew(sample(t, "invalid"), "nws-obs"); errs < 1 || calls < 1 {
					t.Fatalf("not counted: errors +%v invalid +%v", errs, calls)
				}
				b, _ := json.Marshal(snap)
				if strings.Contains(string(b), "392") || strings.Contains(string(b), `"windMph":311`) {
					t.Fatal("absurd value in the served body")
				}
			})
		})
	}
}

// Row 10: radar reference time ahead of the clock, and older than the
// 30 minute limit.
func TestFaultRadarTimes(t *testing.T) {
	t.Run("reference-time-in-the-future", func(t *testing.T) {
		// the sample is from 01:04:38Z; at 01:00 it describes the future
		e := newFaultEnv(t, envOpts{start: time.Date(2026, 12, 27, 1, 0, 0, 0, time.UTC)})
		e.get()
		waitIdle(t, e.s)
		snap, _ := e.get()
		if snap.Radar != nil {
			t.Fatalf("radar from the future shown: %s", snap.Radar.Time)
		}
		if snap.Bend == nil || snap.Status != "partial" {
			t.Fatalf("the rest must stay: status %s", snap.Status)
		}
	})
	t.Run("just-inside-clock-skew", func(t *testing.T) {
		e := newFaultEnv(t, envOpts{start: time.Date(2026, 12, 27, 1, 3, 0, 0, time.UTC)}) // 1 m 38 s ahead
		e.get()
		waitIdle(t, e.s)
		if snap, _ := e.get(); snap.Radar == nil {
			t.Fatal("radar within the clock skew allowance was refused")
		}
	})
	t.Run("older-than-30-minutes", func(t *testing.T) {
		e := newFaultEnv(t, envOpts{start: time.Date(2026, 12, 27, 1, 40, 0, 0, time.UTC)})
		e.get()
		waitIdle(t, e.s)
		if snap, _ := e.get(); snap.Radar != nil {
			t.Fatalf("radar 35 minutes old shown: %s", snap.Radar.Time)
		}
	})
}

// Row 10: absurd forecast values and a forecast dated in the future.
func TestFaultAbsurdGridValues(t *testing.T) {
	layerVal := func(layer string, v float64) func(e *faultEnv, m map[string]any) {
		return func(e *faultEnv, m map[string]any) {
			vals := sub(props(m), layer)["values"].([]any)
			vals[0].(map[string]any)["value"] = v
		}
	}
	for _, v := range []struct {
		name string
		f    func(e *faultEnv, m map[string]any)
	}{
		{"sky-cover-500", layerVal("skyCover", 500)},
		{"snow-level-9000m", layerVal("snowLevel", 9000)},
		{"temperature-300C", layerVal("temperature", 300)},
		{"pop-negative", layerVal("probabilityOfPrecipitation", -10)},
		{"update-time-ahead", func(e *faultEnv, m map[string]any) {
			props(m)["updateTime"] = e.clk.now().Add(3 * time.Hour).UTC().Format(time.RFC3339)
		}},
	} {
		t.Run(v.name, func(t *testing.T) {
			e := newFaultEnv(t)
			e.setHandler(mutHandler(jsonMut(isGrid, v.f))(e))
			e.get()
			waitIdle(t, e.s)
			snap, _ := e.get()
			if snap.Forecast != nil || snap.SnowLevel != nil && snap.SnowLevel.Source == "forecast" {
				t.Fatalf("absurd forecast shown: %+v %+v", snap.Forecast, snap.SnowLevel)
			}
			if snap.Bend == nil {
				t.Fatal("observations lost")
			}
		})
	}
}

// Row 11: bodies over MaxBytes, and a Content-Length that lies.
func TestFaultOversizedBody(t *testing.T) {
	t.Run("chunked-over-limit", func(t *testing.T) {
		runFault(t, faultCase{
			name: "big", wantErr: "over limit",
			handler: func(e *faultEnv) http.HandlerFunc {
				chunk := []byte(strings.Repeat("x", 64<<10))
				return func(w http.ResponseWriter, r *http.Request) {
					for i := 0; i < 80; i++ { // 5 MB: over every source's limit
						if _, err := w.Write(chunk); err != nil {
							return
						}
					}
				}
			},
		})
	})
	t.Run("lying-content-length", func(t *testing.T) {
		runFault(t, faultCase{
			name: "lie", wantErr: "over limit|EOF",
			handler: func(e *faultEnv) http.HandlerFunc {
				return func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Length", "99999999")
					w.Write([]byte(`{"short":true}`))
				}
			},
		})
	})
	t.Run("one-byte-over", func(t *testing.T) {
		e := newFaultEnv(t)
		e.setHandler(func(w http.ResponseWriter, r *http.Request) {
			w.Write([]byte(strings.Repeat(" ", int(srcObs.MaxBytes)+1)))
		})
		e.get()
		waitIdle(t, e.s)
		if snap, _ := e.get(); snap.Bend != nil {
			t.Fatal("body over the limit was used")
		}
	})
}

// Row 12: redirects are refused, to another host and on the same host. The
// target must never be requested.
func TestFaultRedirect(t *testing.T) {
	for _, loc := range []struct{ name, to string }{
		{"other-host", "https://evil.example.com/landed"},
		{"same-host", "https://api.weather.gov/landed"},
		{"relative", "/landed"},
	} {
		for _, code := range []int{301, 307} { // one that turns into GET, one that keeps the method
			t.Run(loc.name+"-"+http.StatusText(code), func(t *testing.T) {
				var landed atomic.Int32
				runFault(t, faultCase{
					name: loc.name, wantErr: "redirect refused",
					handler: func(e *faultEnv) http.HandlerFunc {
						return func(w http.ResponseWriter, r *http.Request) {
							if r.URL.Path == "/landed" {
								landed.Add(1)
								w.Write([]byte("{}"))
								return
							}
							http.Redirect(w, r, loc.to, code)
						}
					},
				})
				if n := landed.Load(); n != 0 {
					t.Fatalf("a redirect was followed %d times", n)
				}
			})
		}
	}
}

// Row 13: partial availability.
func TestFaultPartialAvailability(t *testing.T) {
	down := func(match func(kind string) bool) func(e *faultEnv) http.HandlerFunc {
		return func(e *faultEnv) http.HandlerFunc {
			good := e.serve(nil)
			return func(w http.ResponseWriter, r *http.Request) {
				if match(kindOf(r)) {
					w.WriteHeader(503)
					return
				}
				good(w, r)
			}
		}
	}
	t.Run("stations-up-radar-down", func(t *testing.T) {
		h := down(func(k string) bool { return strings.HasPrefix(k, "mrms") })
		t.Run("cold", func(t *testing.T) {
			e := newFaultEnv(t)
			e.setHandler(h(e))
			e.get()
			waitIdle(t, e.s)
			snap, _ := e.get()
			if snap.Bend == nil || snap.Bend.Stale || snap.Radar != nil || snap.Forecast == nil || snap.Status != "partial" {
				t.Fatalf("status %s bend %v radar %v forecast %v", snap.Status, snap.Bend, snap.Radar != nil, snap.Forecast != nil)
			}
		})
		t.Run("warm", func(t *testing.T) {
			e := newFaultEnv(t)
			e.warm()
			e.setHandler(h(e))
			snap := e.visit(6 * time.Minute)
			if snap.Radar == nil || !snap.Radar.Stale || snap.Bend == nil || snap.Bend.Stale || snap.Status != "partial" {
				t.Fatalf("at 6 min: radar %+v bend %+v status %s", snap.Radar, snap.Bend, snap.Status)
			}
			for i := 0; i < 60; i++ { // to about 37 minutes
				snap = e.visit(31 * time.Second)
			}
			if snap.Radar != nil || snap.Bend == nil || snap.Bend.Stale {
				t.Fatalf("after 37 min: radar %v bend %+v", snap.Radar != nil, snap.Bend)
			}
			e.checkCeilings()
		})
	})
	t.Run("radar-up-stations-down", func(t *testing.T) {
		h := down(func(k string) bool { return strings.HasPrefix(k, "obs:") })
		t.Run("cold", func(t *testing.T) {
			e := newFaultEnv(t)
			e.setHandler(h(e))
			e.get()
			waitIdle(t, e.s)
			snap, _ := e.get()
			if snap.Bend != nil || len(snap.Stations) != 0 || snap.Radar == nil || snap.Forecast == nil || snap.Status != "partial" {
				t.Fatalf("status %s bend %v radar %v forecast %v", snap.Status, snap.Bend, snap.Radar != nil, snap.Forecast != nil)
			}
		})
		t.Run("warm", func(t *testing.T) {
			e := newFaultEnv(t)
			e.warm()
			e.setHandler(h(e))
			snap := e.visit(6 * time.Minute)
			if snap.Bend == nil || !snap.Bend.Stale || snap.Radar == nil || snap.Radar.Stale || snap.Status != "partial" {
				t.Fatalf("at 6 min: bend %+v radar %+v status %s", snap.Bend, snap.Radar, snap.Status)
			}
			for i := 0; i < 25; i++ { // to 2 h 11 min: the observations are older than 2 h
				snap = e.visit(5 * time.Minute)
			}
			if snap.Bend != nil || len(snap.Stations) != 0 {
				t.Fatalf("observations older than 2 h are still shown: %+v", snap.Bend)
			}
			e.checkCeilings()
		})
	})
	t.Run("grid-down-only", func(t *testing.T) {
		h := down(func(k string) bool { return k == "grid" })
		g, _ := parseGrid(read(t, "fixtures/grid-PDT-35-41.json"))
		t.Run("cold", func(t *testing.T) {
			e := newFaultEnv(t)
			e.setHandler(h(e))
			e.get()
			waitIdle(t, e.s)
			snap, _ := e.get()
			if snap.Forecast != nil || snap.Bend == nil || snap.Radar == nil || snap.Status != "live" {
				t.Fatalf("status %s forecast %v bend %v radar %v", snap.Status, snap.Forecast, snap.Bend, snap.Radar != nil)
			}
		})
		t.Run("warm", func(t *testing.T) {
			e := newFaultEnv(t)
			e.warm()
			e.setHandler(h(e))
			snap := e.visit(61 * time.Minute)
			if snap.Forecast == nil || !snap.Forecast.Update.Equal(g.Update) || snap.Bend == nil {
				t.Fatalf("after 1 h: forecast %+v", snap.Forecast)
			}
			for i := 0; i < 11; i++ { // to 6 h 1 min: older than the grid's 6 h MaxStale
				snap = e.visit(30 * time.Minute)
			}
			if snap.Forecast != nil {
				t.Fatalf("forecast older than MaxStale is still shown: %+v", snap.Forecast.Update)
			}
			e.checkCeilings()
		})
	})
}

// kindOf classifies a server side request like serve does.
func kindOf(r *http.Request) string {
	switch {
	case strings.HasPrefix(r.URL.Path, "/stations/"):
		return "obs:" + strings.Split(r.URL.Path, "/")[2]
	case r.URL.Path == "/gridpoints/PDT/35,41":
		return "grid"
	}
	return "mrms"
}
