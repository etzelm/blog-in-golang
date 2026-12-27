package weather

import (
	"context"
	"crypto/tls"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	logtest "github.com/sirupsen/logrus/hooks/test"
)

// The fault harness runs the real Service, the real upstream.Client and the
// real parsers against a fake upstream: an httptest TLS server (or a custom
// RoundTripper for faults that never reach a server, like DNS). Time is a
// fake clock shared by the service and the client, so an hour of visitors
// takes milliseconds. The only real sleeps are the shortened source
// timeouts of the hang rows (100 ms) and the answer budget (400 ms).

const (
	faultBudget   = 400 * time.Millisecond
	faultDeadline = faultBudget + 250*time.Millisecond // budget plus serialization, with room for a busy host
	memDeadline   = 250 * time.Millisecond             // from memory: no upstream wait at all
)

// faultStart: 01:10Z on the day of the recorded samples; the MRMS samples
// are from 01:04Z and the observations from 00:35Z.
var faultStart = time.Date(2026, 12, 27, 1, 10, 0, 0, time.UTC)

type switchRT struct {
	e   *faultEnv
	mu  sync.Mutex
	cur http.RoundTripper
}

func (s *switchRT) set(rt http.RoundTripper) { s.mu.Lock(); s.cur = rt; s.mu.Unlock() }

func (s *switchRT) RoundTrip(r *http.Request) (*http.Response, error) {
	s.mu.Lock()
	rt := s.cur
	s.mu.Unlock()
	s.e.record(hitKey(r))
	return rt.RoundTrip(r)
}

type rtFunc func(*http.Request) (*http.Response, error)

func (f rtFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// hitKey names the per-source key a client call belongs to.
func hitKey(r *http.Request) string {
	p := r.URL.Path
	switch {
	case strings.HasPrefix(p, "/stations/"):
		return "nws-obs/" + strings.ToLower(strings.Split(p, "/")[2])
	case p == "/gridpoints/PDT/35,41":
		return "nws-grid/pdt-35-41"
	case r.URL.Host == hostMRMS && p == "/":
		if strings.Contains(r.URL.Query().Get("prefix"), productPF) {
			return "mrms-list/pflag"
		}
		return "mrms-list/ral"
	case strings.Contains(p, productPF):
		return "mrms-pflag/object"
	}
	return "mrms-ral/object"
}

func ceilingFor(key string) int {
	switch strings.Split(key, "/")[0] {
	case "nws-obs":
		return srcObs.HourlyCeiling
	case "nws-grid":
		return srcGrid.HourlyCeiling
	case "mrms-list":
		return srcList.HourlyCeiling
	case "mrms-ral":
		return srcRadarRAL.HourlyCeiling
	}
	return srcRadarPF.HourlyCeiling
}

type faultEnv struct {
	t     *testing.T
	clk   *fakeClock
	srv   *httptest.Server
	rt    *switchRT
	s     *Service
	dir   string
	files map[string][]byte
	stop  chan struct{}
	log   *logtest.Hook

	hmu  sync.Mutex
	h    http.HandlerFunc
	hits map[string][]time.Time
}

type envOpts struct {
	start time.Time
	dir   string // "" = a fresh temp dir; "-" = memory only
	clk   *fakeClock
}

// shortTimeouts shrinks every source timeout for the test (the hang rows).
func shortTimeouts(t *testing.T, d time.Duration) {
	t.Helper()
	for _, src := range []*upstream.Source{srcObs, srcGrid, srcList, srcRadarRAL, srcRadarPF} {
		old := src.Timeout
		src.Timeout = d
		s := src
		t.Cleanup(func() { s.Timeout = old })
	}
}

func newFaultEnv(t *testing.T, o ...envOpts) *faultEnv {
	t.Helper()
	var op envOpts
	if len(o) > 0 {
		op = o[0]
	}
	e := &faultEnv{t: t, stop: make(chan struct{}), hits: map[string][]time.Time{}, files: map[string][]byte{
		"grid": read(t, "fixtures/grid-PDT-35-41.json"), "list": read(t, "testdata/s3-list-ral.xml"),
		"ral": read(t, "grib2/testdata/rala_scene.grib2.gz"), "pflag": read(t, "grib2/testdata/pflag_scene.grib2.gz"),
	}}
	for _, st := range Stations {
		e.files["obs-"+st.ID] = read(t, "fixtures/obs-"+st.ID+".json")
	}
	e.clk = op.clk
	if e.clk == nil {
		start := op.start
		if start.IsZero() {
			start = faultStart
		}
		e.clk = newFakeClock(start)
	}
	e.log = captureLog(t)
	e.h = e.serve(nil)
	e.srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e.hmu.Lock()
		h := e.h
		e.hmu.Unlock()
		h(w, r)
	}))
	t.Cleanup(e.srv.Close)
	t.Cleanup(func() { close(e.stop) }) // runs before srv.Close: frees hung handlers
	e.rt = &switchRT{e: e, cur: e.transport(true)}
	switch op.dir {
	case "":
		e.dir = t.TempDir()
	case "-":
	default:
		e.dir = op.dir
	}
	e.newService()
	return e
}

// newService builds a fresh Service and client on the same dir and clock,
// as a process restart does.
func (e *faultEnv) newService() {
	c := upstream.NewClientWith("(test.example, contact@test.example)", e.dir, e.rt, e.clk.now)
	e.s = newService(liveProvider{c: c}, "live")
	e.s.now = e.clk.now
	e.s.budget = faultBudget
	s := e.s
	e.t.Cleanup(func() { waitIdle(e.t, s) })
}

// transport dials the fake server whatever the host in the URL says. With
// trust the server's own certificate is accepted (name pinned to the one
// the test certificate carries); without it the client uses the system
// roots, as production does, and the handshake must fail.
func (e *faultEnv) transport(trust bool) http.RoundTripper {
	tr := e.srv.Client().Transport.(*http.Transport).Clone()
	addr := e.srv.Listener.Addr().String()
	tr.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, addr)
	}
	tr.DisableKeepAlives = true
	tr.ForceAttemptHTTP2 = false
	if trust {
		tr.TLSClientConfig.ServerName = "example.com"
	} else {
		tr.TLSClientConfig = &tls.Config{}
	}
	return tr
}

func (e *faultEnv) record(key string) {
	e.hmu.Lock()
	e.hits[key] = append(e.hits[key], e.clk.now())
	e.hmu.Unlock()
}

func (e *faultEnv) setHandler(h http.HandlerFunc) { e.hmu.Lock(); e.h = h; e.hmu.Unlock() }

// total number of client calls so far, all keys.
func (e *faultEnv) calls() int {
	e.hmu.Lock()
	defer e.hmu.Unlock()
	n := 0
	for _, v := range e.hits {
		n += len(v)
	}
	return n
}

func (e *faultEnv) callsFor(key string) int {
	e.hmu.Lock()
	defer e.hmu.Unlock()
	return len(e.hits[key])
}

// checkCeilings: no key was called more than its HourlyCeiling in any
// rolling hour of the fake clock.
func (e *faultEnv) checkCeilings() {
	e.t.Helper()
	e.hmu.Lock()
	defer e.hmu.Unlock()
	for key, ts := range e.hits {
		lim := ceilingFor(key)
		for i := range ts {
			n := 0
			for _, x := range ts[i:] {
				if x.Sub(ts[i]) < time.Hour {
					n++
				}
			}
			if n > lim {
				e.t.Errorf("%s: %d calls inside one hour, ceiling %d", key, n, lim)
				break
			}
		}
	}
}

// serve answers like NWS and S3 with the recorded samples. mut may change
// the body per kind: "obs:<ID>", "grid", "list", "ral", "pflag".
func (e *faultEnv) serve(mut func(kind string, b []byte) []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var kind string
		var body []byte
		switch {
		case strings.HasPrefix(r.URL.Path, "/stations/"):
			id := strings.Split(r.URL.Path, "/")[2]
			kind, body = "obs:"+id, e.files["obs-"+id]
			w.Header().Set("Cache-Control", "public, max-age=206, s-maxage=300")
		case r.URL.Path == "/gridpoints/PDT/35,41":
			kind, body = "grid", e.files["grid"]
			w.Header().Set("Cache-Control", "public, max-age=1605, s-maxage=3600")
		case r.URL.Path == "/":
			kind, body = "list", e.files["list"]
			if strings.Contains(r.URL.Query().Get("prefix"), productPF) {
				body = []byte(strings.ReplaceAll(string(body), productRAL, productPF))
			}
		case strings.Contains(r.URL.Path, productPF):
			kind, body = "pflag", e.files["pflag"]
		default:
			kind, body = "ral", e.files["ral"]
		}
		if mut != nil {
			body = mut(kind, body)
		}
		w.Write(body)
	}
}

// get makes one request and returns the decoded snapshot and the time it took.
func (e *faultEnv) get() (Snapshot, time.Duration) {
	e.t.Helper()
	start := time.Now()
	w := get(router(e.s))
	d := time.Since(start)
	if w.Code != 200 {
		e.t.Fatalf("status %d", w.Code)
	}
	return decodeSnap(e.t, w), d
}

// visit moves the clock by d, asks once (served from memory when a snapshot
// exists, which starts the one detached rebuild), waits for the rebuild and
// asks again. Both answers must respect their deadlines.
func (e *faultEnv) visit(d time.Duration) Snapshot {
	e.t.Helper()
	e.clk.add(d)
	_, d1 := e.get()
	if d1 > faultDeadline {
		e.t.Fatalf("answer took %s, deadline %s", d1, faultDeadline)
	}
	waitIdle(e.t, e.s)
	snap, d2 := e.get()
	if d2 > memDeadline {
		e.t.Fatalf("second answer took %s", d2)
	}
	return snap
}

// warm loads a fully healthy snapshot and checks it.
func (e *faultEnv) warm() Snapshot {
	e.t.Helper()
	e.get()
	waitIdle(e.t, e.s)
	snap, _ := e.get()
	if snap.Status != "live" || snap.Bend == nil || snap.Radar == nil || snap.Forecast == nil || len(snap.Stations) != 4 {
		e.t.Fatalf("healthy baseline is not live: status=%s bend=%v radar=%v forecast=%v stations=%d", snap.Status, snap.Bend != nil, snap.Radar != nil, snap.Forecast != nil, len(snap.Stations))
	}
	return snap
}

// logged reports whether a Warn "upstream call failed" entry with an error
// matching pattern exists.
func (e *faultEnv) logged(pattern string) bool {
	re := regexp.MustCompile("(?i)" + pattern)
	for _, en := range e.log.AllEntries() {
		if en.Message != "upstream call failed" {
			continue
		}
		if s, _ := en.Data["error"].(string); re.MatchString(s) {
			return true
		}
	}
	return false
}

func (e *faultEnv) loggedMsg(msg string) int {
	n := 0
	for _, en := range e.log.AllEntries() {
		if en.Message == msg {
			n++
		}
	}
	return n
}

// counters: sample before a phase, compare after.
type counters struct{ errs, calls map[string]float64 }

var faultSources = []string{"nws-obs", "nws-grid", "mrms-list", "mrms-ral", "mrms-pflag"}

func sample(t *testing.T, result string) counters {
	c := counters{errs: map[string]float64{}, calls: map[string]float64{}}
	for _, s := range faultSources {
		c.errs[s] = metric(t, "blog_upstream_errors_total", map[string]string{"source": s})
		c.calls[s] = metric(t, "blog_upstream_calls_total", map[string]string{"source": s, "result": result})
	}
	return c
}

func (a counters) grew(b counters, source string) (errs, calls float64) {
	return b.errs[source] - a.errs[source], b.calls[source] - a.calls[source]
}

// recordedObsTime is the KBDN time in the recorded sample.
func recordedObsTime(t *testing.T) time.Time {
	o, err := parseObs(read(t, "fixtures/obs-KBDN.json"))
	if err != nil {
		t.Fatal(err)
	}
	return o.Time
}

func chmodDir(t *testing.T, dir string, mode os.FileMode) {
	t.Helper()
	if err := os.Chmod(dir, mode); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(dir, 0o755) })
}

func listDir(t *testing.T, dir string) []string {
	m, _ := filepath.Glob(filepath.Join(dir, "*"))
	return m
}
