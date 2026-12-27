package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/prometheus/client_golang/prometheus"
)

// /api/weather through the real middleware stack, served from the recorded
// fixtures (WEATHER=fixtures). No test here can reach NOAA or NWS.

func weatherServer(t *testing.T, mode string) *gin.Engine {
	t.Helper()
	if mode != "" {
		t.Setenv("WEATHER", mode)
	}
	r, _ := integrationServer(t)
	return r
}

func wxGet(r *gin.Engine, path string, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func wxBody(t *testing.T, w *httptest.ResponseRecorder) []byte {
	t.Helper()
	b := w.Body.Bytes()
	if w.Header().Get("Content-Encoding") == "gzip" {
		zr, err := gzip.NewReader(bytes.NewReader(b))
		if err != nil {
			t.Fatalf("gzip reader: %v", err)
		}
		out, err := io.ReadAll(zr)
		if err != nil {
			t.Fatalf("gunzip: %v", err)
		}
		return out
	}
	return b
}

func TestWeatherAPIPlainAndGzipBodiesMatch(t *testing.T) {
	r := weatherServer(t, "fixtures")
	plain := wxGet(r, "/api/weather", nil)
	if plain.Code != 200 {
		t.Fatalf("plain status %d", plain.Code)
	}
	if ct := plain.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("content type %q", ct)
	}
	if plain.Header().Get("Content-Encoding") != "" {
		t.Fatalf("plain request got encoding %q", plain.Header().Get("Content-Encoding"))
	}
	zipped := wxGet(r, "/api/weather", map[string]string{"Accept-Encoding": "gzip"})
	if zipped.Code != 200 {
		t.Fatalf("gzip status %d", zipped.Code)
	}
	if zipped.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("gzip request not compressed: %v", zipped.Header())
	}
	pb, zb := wxBody(t, plain), wxBody(t, zipped)
	if len(pb) == 0 {
		t.Fatal("empty body")
	}
	if !bytes.Equal(pb, zb) {
		t.Fatalf("bodies differ: %d vs %d bytes", len(pb), len(zb))
	}
	var snap map[string]any
	if err := json.Unmarshal(pb, &snap); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	if snap["status"] == nil || snap["status"] == "" {
		t.Fatalf("no status in snapshot: %v", snap["status"])
	}
}

func TestWeatherAPIETagAndNotModified(t *testing.T) {
	r := weatherServer(t, "fixtures")
	first := wxGet(r, "/api/weather", nil)
	etag := first.Header().Get("ETag")
	if etag == "" {
		t.Fatal("no ETag")
	}
	if got := first.Header().Get("Vary"); !strings.Contains(got, "Accept-Encoding") {
		t.Fatalf("Vary %q", got)
	}
	again := wxGet(r, "/api/weather", map[string]string{"If-None-Match": etag})
	if again.Code != http.StatusNotModified {
		t.Fatalf("conditional status %d, want 304", again.Code)
	}
	if again.Body.Len() != 0 {
		t.Fatalf("304 carried %d body bytes", again.Body.Len())
	}
	if again.Header().Get("ETag") != etag {
		t.Fatalf("304 ETag %q", again.Header().Get("ETag"))
	}
	other := wxGet(r, "/api/weather", map[string]string{"If-None-Match": `"w0000"`})
	if other.Code != 200 {
		t.Fatalf("stale validator status %d, want 200", other.Code)
	}
	// each recorded state has its own validator
	rain := wxGet(r, "/api/weather?state=rain", nil)
	if rain.Header().Get("ETag") == etag {
		t.Fatal("clear and rain share an ETag")
	}
}

func TestWeatherAPICacheControl(t *testing.T) {
	r := weatherServer(t, "fixtures")
	cc := wxGet(r, "/api/weather", nil).Header().Get("Cache-Control")
	for _, want := range []string{"public", "max-age=60", "s-maxage=240"} {
		if !strings.Contains(cc, want) {
			t.Fatalf("Cache-Control %q lacks %q", cc, want)
		}
	}
	// an unavailable snapshot is cached for a shorter time
	un := wxGet(r, "/api/weather?state=unavailable", nil)
	if un.Code != 200 {
		t.Fatalf("unavailable status %d", un.Code)
	}
	if got := un.Header().Get("Cache-Control"); !strings.Contains(got, "max-age=30") {
		t.Fatalf("unavailable Cache-Control %q", got)
	}
}

func TestWeatherAPICSPUnchanged(t *testing.T) {
	r := weatherServer(t, "fixtures")
	csp := wxGet(r, "/api/weather", nil).Header().Get("Content-Security-Policy")
	var connect string
	for _, d := range strings.Split(csp, ";") {
		d = strings.TrimSpace(d)
		if strings.HasPrefix(d, "connect-src ") {
			connect = d
		}
	}
	want := "connect-src 'self' https://files.mitchelletzel.com https://accounts.google.com"
	if connect != want {
		t.Fatalf("connect-src %q, want %q", connect, want)
	}
	for _, host := range []string{"weather.gov", "noaa.gov", "ncep"} {
		if strings.Contains(csp, host) {
			t.Fatalf("CSP mentions %s: %s", host, csp)
		}
	}
}

func TestWeatherAPIStates(t *testing.T) {
	r := weatherServer(t, "fixtures")
	// recorded states are never reported as live
	want := map[string]string{"clear": "fixture", "rain": "fixture", "overcast": "fixture", "unavailable": "unavailable"}
	for state, status := range want {
		w := wxGet(r, "/api/weather?state="+state, nil)
		if w.Code != 200 {
			t.Fatalf("%s: status %d", state, w.Code)
		}
		var snap struct {
			Status string `json:"status"`
		}
		if err := json.Unmarshal(wxBody(t, w), &snap); err != nil {
			t.Fatalf("%s: %v", state, err)
		}
		if status != "" && snap.Status != status {
			t.Fatalf("%s: status %q, want %q", state, snap.Status, status)
		}
		if status == "" && snap.Status == "unavailable" {
			t.Fatalf("%s: unexpectedly unavailable", state)
		}
	}
}

func TestWeatherAPIUnknownStateIs400(t *testing.T) {
	r := weatherServer(t, "fixtures")
	for _, q := range []string{"tornado", "", "..%2f", "CLEAR"} {
		w := wxGet(r, "/api/weather?state="+q, nil)
		// an empty value falls back to the default state only when absent
		if q == "" {
			continue
		}
		if w.Code != http.StatusBadRequest {
			t.Fatalf("state=%q: status %d, want 400", q, w.Code)
		}
	}
}

func TestWeatherAPIParallelFirstHits(t *testing.T) {
	r := weatherServer(t, "fixtures")
	const n = 64
	bodies := make([][]byte, n)
	etags := make([]string, n)
	codes := make([]int, n)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			hdr := map[string]string{}
			if i%2 == 0 {
				hdr["Accept-Encoding"] = "gzip"
			}
			w := wxGet(r, "/api/weather?state=rain", hdr)
			codes[i] = w.Code
			etags[i] = w.Header().Get("ETag")
			b := w.Body.Bytes()
			if w.Header().Get("Content-Encoding") == "gzip" {
				if zr, err := gzip.NewReader(bytes.NewReader(b)); err == nil {
					b, _ = io.ReadAll(zr)
				}
			}
			bodies[i] = b
		}(i)
	}
	close(start)
	wg.Wait()
	for i := 0; i < n; i++ {
		if codes[i] != 200 {
			t.Fatalf("hit %d: status %d", i, codes[i])
		}
		if len(bodies[i]) == 0 {
			t.Fatalf("hit %d: empty body", i)
		}
		if !bytes.Equal(bodies[i], bodies[0]) || etags[i] != etags[0] {
			t.Fatalf("hit %d differs from hit 0", i)
		}
	}
	if !json.Valid(bodies[0]) {
		t.Fatal("body is not valid JSON")
	}
}

// A vec with no children is not printed by /metrics, and fixtures make no
// upstream call, so registration is checked on the default registry: a probe
// with the same fully qualified name must be refused.
func TestWeatherAPIMetricFamiliesRegistered(t *testing.T) {
	r := weatherServer(t, "fixtures")
	wxGet(r, "/api/weather", nil)
	w := wxGet(r, "/metrics", nil)
	if w.Code != 200 {
		t.Fatalf("/metrics status %d", w.Code)
	}
	if out := string(wxBody(t, w)); !strings.Contains(out, "# TYPE ") {
		t.Fatal("/metrics output has no metric families")
	}
	for _, name := range []string{
		"blog_upstream_calls_total",
		"blog_upstream_errors_total",
		"blog_upstream_cache_total",
	} {
		probe := prometheus.NewCounter(prometheus.CounterOpts{Name: name, Help: "probe"})
		if err := prometheus.Register(probe); err == nil {
			prometheus.Unregister(probe)
			t.Fatalf("%s is not registered", name)
		}
	}
	probe := prometheus.NewGauge(prometheus.GaugeOpts{Name: "blog_upstream_data_age_seconds", Help: "probe"})
	if err := prometheus.Register(probe); err == nil {
		prometheus.Unregister(probe)
		t.Fatal("blog_upstream_data_age_seconds is not registered")
	}
}

func TestWeatherAPIUnsetIsOffUnderGoTest(t *testing.T) {
	t.Setenv("WEATHER", "")
	r, _ := integrationServer(t)
	w := wxGet(r, "/api/weather", nil)
	if w.Code != 200 {
		t.Fatalf("status %d", w.Code)
	}
	var snap struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(wxBody(t, w), &snap); err != nil {
		t.Fatal(err)
	}
	if snap.Status != "unavailable" {
		t.Fatalf("status %q, want unavailable", snap.Status)
	}
	// off mode does not know ?state=, it never errors on it
	if w := wxGet(r, "/api/weather?state=tornado", nil); w.Code != 200 {
		t.Fatalf("off mode with ?state: %d", w.Code)
	}
}
