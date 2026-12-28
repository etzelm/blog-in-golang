//go:build chaos

package upstream

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	log "github.com/sirupsen/logrus"
)

func chaosClient(t *testing.T, env, spec string) (*Client, *clock) {
	t.Helper()
	t.Setenv("ENV_NAME", env)
	t.Setenv("UPSTREAM_CHAOS", spec)
	ck := &clock{t: time.Date(2026, 12, 27, 1, 0, 0, 0, time.UTC)}
	c := NewClient("(test.example, contact@test.example)", "") // reads the env, as production does
	c.now, c.jitter, c.allowHTTP = ck.now, func() float64 { return 0.5 }, true
	return c, ck
}

func entries(h interface{ AllEntries() []*log.Entry }, msg string) []*log.Entry {
	var out []*log.Entry
	for _, e := range h.AllEntries() {
		if e.Message == msg {
			out = append(out, e)
		}
	}
	return out
}

const chaosBanner = "CHAOS ACTIVE: upstream faults injected, not real behaviour"

// Safety (b): only ENV_NAME exactly "dev" activates it. Empty is refused:
// app.go defaults an empty ENV_NAME to "dev" for logging, and this check
// reads the raw value.
func TestChaosRefusedOutsideDev(t *testing.T) {
	for _, env := range []string{"", "prod", "gcp", "preview", "DEV", "dev ", " dev", "develop", "devel", "staging"} {
		t.Run("ENV_NAME="+env, func(t *testing.T) {
			h := hook(t)
			c, _ := chaosClient(t, env, "*:status=503")
			if _, ok := c.http.Transport.(*http.Transport); !ok {
				t.Fatalf("transport is %T: chaos active for ENV_NAME=%q", c.http.Transport, env)
			}
			errs := entries(h, `UPSTREAM_CHAOS refused: ENV_NAME must be exactly "dev"`)
			if len(errs) != 1 || errs[0].Level != log.ErrorLevel {
				t.Fatalf("want one error log, got %v", h.AllEntries())
			}
			if len(entries(h, chaosBanner)) != 0 {
				t.Fatal("banner logged although refused")
			}
			s := newStub(t, ok("fine"))
			r, err := c.Get(ctx, uniqueSource(s.host(), "chaos-refused"), "k", s.srv.URL)
			if err != nil || string(r.Body) != "fine" {
				t.Fatalf("refused chaos still changed a call: %v", err)
			}
		})
	}
}

// Safety (c): active chaos says so, at start and at every 100th fault.
func TestChaosActiveInDevAndLoud(t *testing.T) {
	h := hook(t)
	c, _ := chaosClient(t, "dev", "nws-obs:latency=1ms;*:status=500")
	crt, ok := c.http.Transport.(*chaosRT)
	if !ok {
		t.Fatalf("transport is %T, want the chaos RoundTripper in dev", c.http.Transport)
	}
	start := entries(h, chaosBanner)
	if len(start) != 1 || start[0].Level != log.WarnLevel || start[0].Data["config"] != "nws-obs:latency=1ms;*:status=500" {
		t.Fatalf("start banner: %v", start)
	}
	crt.base = rtStub(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("ok")), Header: http.Header{}, Request: r}, nil
	})
	for i := 0; i < 250; i++ {
		req, _ := http.NewRequestWithContext(withSource(ctx, "other"), "GET", "http://x.example/", nil)
		resp, err := crt.RoundTrip(req)
		if err != nil || resp.StatusCode != 500 {
			t.Fatalf("request %d: %v %v", i, resp, err)
		}
	}
	got := entries(h, chaosBanner)
	if len(got) != 3 { // start, 100th, 200th
		t.Fatalf("banners = %d, want 3 (start, 100th, 200th)", len(got))
	}
	if got[1].Data["injected"] != int64(100) || got[2].Data["injected"] != int64(200) {
		t.Fatalf("banner counts %v %v", got[1].Data["injected"], got[2].Data["injected"])
	}
	if n := counter(t, "blog_upstream_chaos_injected_total", map[string]string{"source": "other", "fault": "status"}); n != 250 {
		t.Fatalf("blog_upstream_chaos_injected_total{source=other,fault=status} = %v, want 250", n)
	}
}

type rtStub func(*http.Request) (*http.Response, error)

func (f rtStub) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestChaosConfigParsing(t *testing.T) {
	r, err := parseChaos("nws-obs:latency=3s,error=0.5;mrms-ral:corrupt=1;nws-grid:status=503;*:hang=1")
	if err != nil {
		t.Fatal(err)
	}
	if r["nws-obs"].latency != 3*time.Second || r["nws-obs"].errP != 0.5 || r["mrms-ral"].corrupt != 1 || r["nws-grid"].status != 503 || r["*"].hangP != 1 || len(r) != 4 {
		t.Fatalf("parsed %+v", r)
	}
	for _, bad := range []string{"", ";", "nws-obs", "nws-obs:", "nws-obs:error=2", "nws-obs:error=-1", "nws-obs:error=x", "nws-obs:status=99", "nws-obs:status=600",
		"nws-obs:latency=-1s", "nws-obs:latency=1h", "nws-obs:latency=3", "nws-obs:bogus=1", "NWS:error=1", "../x:error=1", "a:error=1;a:hang=1", "a:error"} {
		if _, err := parseChaos(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	h := hook(t)
	c, _ := chaosClient(t, "dev", "nws-obs:error=7")
	if _, ok := c.http.Transport.(*http.Transport); !ok {
		t.Fatal("a bad configuration must not activate anything")
	}
	if len(entries(h, "UPSTREAM_CHAOS refused: bad configuration")) != 1 {
		t.Fatal("bad configuration not logged")
	}
}

func TestChaosRuleSelectionAndProbability(t *testing.T) {
	rules, _ := parseChaos("nws-obs:status=503;*:status=500")
	roll := 0.0
	c := &chaosRT{rules: rules, rnd: func() float64 { return roll }, base: rtStub(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("{}")), Header: http.Header{}, Request: r}, nil
	})}
	do := func(src string) int {
		req, _ := http.NewRequestWithContext(withSource(ctx, src), "GET", "http://x.example/", nil)
		resp, err := c.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp.StatusCode
	}
	if do("nws-obs") != 503 || do("nws-grid") != 500 {
		t.Fatal("a named rule must win, and * must cover the others")
	}
	// no rule and no *: untouched
	rules2, _ := parseChaos("nws-obs:status=503")
	c.rules = rules2
	if do("mrms-ral") != 200 {
		t.Fatal("a source without a rule was touched")
	}
	// probability: error=0.5 fires below 0.5, not at or above
	c.rules, _ = parseChaos("nws-obs:error=0.5")
	for _, tc := range []struct {
		roll  float64
		fires bool
	}{{0.0, true}, {0.49, true}, {0.5, false}, {0.99, false}} {
		roll = tc.roll
		req, _ := http.NewRequestWithContext(withSource(ctx, "nws-obs"), "GET", "http://x.example/", nil)
		_, err := c.RoundTrip(req)
		if (err != nil) != tc.fires {
			t.Errorf("roll %v: error=%v, want fires=%v", tc.roll, err, tc.fires)
		}
	}
}

// Each fault produces the intended failure on the client side, and the
// fetch layer degrades as in the fault table: unavailable when cold, the
// old data marked stale when warm; errors counted and logged.
func TestChaosFaultKindsAndDegradation(t *testing.T) {
	const goodJSON = `{"a":1,"b":[1,2,3],"c":"text"}`
	for _, v := range []struct {
		name    string
		rule    chaosRule
		timeout time.Duration
		check   func(t *testing.T, err error) // the raw client error, via the transport
		result  string                        // calls_total result label
		logPart string
	}{
		{"error", chaosRule{errP: 1}, 0, func(t *testing.T, err error) {
			var oe *net.OpError
			if !errors.As(err, &oe) || !strings.Contains(err.Error(), "refused") {
				t.Fatalf("want a connection refused dial error, got %v", err)
			}
		}, "error", "refused"},
		{"status", chaosRule{status: 503}, 0, func(t *testing.T, err error) {}, "error", "HTTP 503"},
		{"hang", chaosRule{hangP: 1}, 120 * time.Millisecond, func(t *testing.T, err error) {}, "error", "deadline exceeded"},
		{"reset", chaosRule{resetP: 1}, 0, func(t *testing.T, err error) {}, "error", "reset"},
		{"corrupt", chaosRule{corrupt: 1}, 0, func(t *testing.T, err error) {}, "invalid", "invalid|unexpected|EOF"},
		{"latency", chaosRule{latency: 400 * time.Millisecond}, 120 * time.Millisecond, func(t *testing.T, err error) {}, "error", "deadline exceeded"},
	} {
		t.Run(v.name, func(t *testing.T) {
			h := hook(t)
			c, ck := chaosClient(t, "dev", "unused:error=0")
			crt := c.http.Transport.(*chaosRT)
			s := newStub(t, ok(goodJSON))
			src := uniqueSource(s.host(), "chaos-"+v.name)
			src.Decode = func(b []byte) ([]byte, error) {
				// encoding/json reads a flipped byte inside a string as
				// U+FFFD; a check of the encoding catches every flip
				if !utf8.Valid(b) {
					return nil, errors.New("invalid UTF-8")
				}
				var x map[string]any
				if err := json.Unmarshal(b, &x); err != nil {
					return nil, err
				}
				return b, nil
			}
			if v.timeout > 0 {
				src.Timeout = v.timeout
			}
			// cold, with the fault on
			crt.rules[src.Name] = v.rule
			start := time.Now()
			if _, err := c.Get(ctx, src, "k", s.srv.URL); !errors.Is(err, ErrUnavailable) {
				t.Fatalf("cold: %v", err)
			}
			if time.Since(start) > 2*time.Second {
				t.Fatalf("cold call took %s", time.Since(start))
			}
			delete(crt.rules, src.Name)
			// warm, then the fault: stale data with its own age
			ck.add(backoffMax)
			good, err := c.Get(ctx, src, "k", s.srv.URL)
			if err != nil || good.Stale {
				t.Fatalf("clean call: %v", err)
			}
			crt.rules[src.Name] = v.rule
			ck.add(backoffMax)
			r, err := c.Get(ctx, src, "k", s.srv.URL)
			if err != nil || !r.Stale || string(r.Body) != goodJSON || !r.Fetched.Equal(good.Fetched) {
				t.Fatalf("warm: err=%v stale=%v fetched=%v want %v", err, r.Stale, r.Fetched, good.Fetched)
			}
			if !has2(h, v.logPart) {
				t.Fatalf("failure not logged with %q: %v", v.logPart, h.AllEntries())
			}
			if n := counter(t, "blog_upstream_errors_total", map[string]string{"source": src.Name}); n != 2 {
				t.Fatalf("errors counted = %v, want 2", n)
			}
			if n := counter(t, "blog_upstream_calls_total", map[string]string{"source": src.Name, "result": v.result}); n != 2 {
				t.Fatalf("%s calls counted = %v, want 2", v.result, n)
			}
			if n := counter(t, "blog_upstream_chaos_injected_total", map[string]string{"source": src.Name, "fault": v.name}); n != 2 {
				t.Fatalf("chaos_injected_total{fault=%s} = %v, want 2", v.name, n)
			}
			if n := counter(t, "blog_upstream_calls_total", map[string]string{"source": src.Name, "result": "ok"}); n != 1 {
				t.Fatalf("ok calls = %v, want exactly the clean one", n)
			}
		})
	}
}

// The raw client-side form of each fault, without the fetch layer.
func TestChaosRawFailures(t *testing.T) {
	s := newStub(t, ok(strings.Repeat("abcdefghij", 100)))
	c, _ := chaosClient(t, "dev", "reset-src:reset=1;corrupt-src:corrupt=1;hang-src:hang=1;status-src:status=429;error-src:error=1;slow-src:latency=300ms")
	do := func(name string, ctx context.Context) (*http.Response, error) {
		req, _ := http.NewRequestWithContext(withSource(ctx, name), "GET", s.srv.URL, nil)
		return c.http.Do(req)
	}
	resp, err := do("reset-src", ctx)
	if err != nil {
		t.Fatal(err)
	}
	b, err := io.ReadAll(resp.Body)
	if err == nil || !strings.Contains(err.Error(), "reset") || len(b) != 500 {
		t.Fatalf("reset: %d bytes, %v; want half the body then a reset", len(b), err)
	}
	resp, _ = do("corrupt-src", ctx)
	b, _ = io.ReadAll(resp.Body)
	if string(b) == strings.Repeat("abcdefghij", 100) {
		t.Fatal("corrupt: body unchanged")
	}
	resp, err = do("status-src", ctx)
	if err != nil || resp.StatusCode != 429 {
		t.Fatalf("status: %v %v", resp, err)
	}
	if _, err = do("error-src", ctx); err == nil || !strings.Contains(err.Error(), "refused") {
		t.Fatalf("error: %v", err)
	}
	tctx, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
	defer cancel()
	resp, err = do("hang-src", tctx)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("hang headers: %v %v", resp, err)
	}
	if _, err := io.ReadAll(resp.Body); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("hang body: %v, want the request deadline", err)
	}
	tctx2, cancel2 := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel2()
	start := time.Now()
	if _, err := do("slow-src", tctx2); !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > 250*time.Millisecond {
		t.Fatalf("latency must respect the request deadline: %v after %s", err, time.Since(start))
	}
	// a source with no rule is untouched
	if resp, err := do("someone-else", ctx); err != nil || resp.StatusCode != 200 {
		t.Fatalf("untouched: %v", err)
	}
}

func has2(h interface{ AllEntries() []*log.Entry }, pattern string) bool {
	for _, e := range h.AllEntries() {
		if e.Message != "upstream call failed" && e.Message != "upstream invalid body" {
			continue
		}
		s, _ := e.Data["error"].(string)
		for _, p := range strings.Split(pattern, "|") {
			if strings.Contains(s, p) {
				return true
			}
		}
	}
	return false
}

func TestChaosReplayAnswersFromSavedFilesOnly(t *testing.T) {
	dir := t.TempDir()
	for name, body := range map[string]string{
		"nws-obs--kbdn.body": "kbdn", "nws-obs--krdm.body": "krdm", "nws-grid--pdt-35-41.body": "grid",
		"mrms-list--ral.body": "list-ral", "mrms-list--pflag.body": "list-pflag",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	rp := replayRT{dir: dir}
	ctx := context.Background()
	for _, c := range []struct{ src, url, want string }{
		{"nws-obs", "https://api.weather.gov/stations/KBDN/observations/latest", "kbdn"},
		{"nws-obs", "https://api.weather.gov/stations/KRDM/observations/latest", "krdm"},
		{"nws-grid", "https://api.weather.gov/gridpoints/PDT/35,41", "grid"},
		{"mrms-list", "https://noaa-mrms-pds.s3.amazonaws.com/?list-type=2&prefix=CONUS/ReflectivityAtLowestAltitude_00.50/20261227/", "list-ral"},
		{"mrms-list", "https://noaa-mrms-pds.s3.amazonaws.com/?list-type=2&prefix=CONUS/PrecipFlag_00.00/20261227/", "list-pflag"},
	} {
		req, _ := http.NewRequestWithContext(withSource(ctx, c.src), "GET", c.url, nil)
		resp, err := rp.RoundTrip(req)
		if err != nil {
			t.Fatalf("%s %s: %v", c.src, c.url, err)
		}
		b, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != 200 || string(b) != c.want || resp.ContentLength != int64(len(c.want)) {
			t.Fatalf("%s %s: %d %q", c.src, c.url, resp.StatusCode, b)
		}
	}
	for _, c := range []struct{ src, url string }{
		{"nws-obs", "https://api.weather.gov/stations/K6K5/observations/latest"},
		{"mrms-ral", "https://noaa-mrms-pds.s3.amazonaws.com/CONUS/x.grib2.gz"},
	} {
		req, _ := http.NewRequestWithContext(withSource(ctx, c.src), "GET", c.url, nil)
		if _, err := rp.RoundTrip(req); err == nil || !strings.Contains(err.Error(), "no saved body") {
			t.Fatalf("%s: want a replay error, got %v", c.src, err)
		}
	}
}

func TestChaosReplayIsWiredOnlyWithChaosActive(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("UPSTREAM_CHAOS_REPLAY", dir)
	t.Setenv("ENV_NAME", "dev")
	t.Setenv("UPSTREAM_CHAOS", "*:latency=0s")
	rt := enableChaos(http.DefaultTransport)
	c, ok := rt.(*chaosRT)
	if !ok {
		t.Fatalf("chaos not active: %T", rt)
	}
	if _, ok := c.base.(replayRT); !ok {
		t.Fatalf("replay not wired: %T", c.base)
	}
	t.Setenv("ENV_NAME", "preview")
	if rt := enableChaos(http.DefaultTransport); rt != http.DefaultTransport {
		t.Fatalf("replay or chaos active outside dev: %T", rt)
	}
}
