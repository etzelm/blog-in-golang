package weather

import (
	"bytes"
	"compress/gzip"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

// faultCase describes one way upstream goes wrong and what we expect.
type faultCase struct {
	name       string
	handler    func(e *faultEnv) http.HandlerFunc  // server side fault, or nil
	rt         func(e *faultEnv) http.RoundTripper // client side fault, or nil
	timeout    time.Duration                       // source timeout for the hang rows
	wantErr    string                              // regexp on the "upstream call failed" log error
	wantResult string                              // blog_upstream_calls_total result label ("error" or "invalid")
}

func (c faultCase) apply(e *faultEnv) {
	if c.handler != nil {
		e.setHandler(c.handler(e))
	}
	if c.rt != nil {
		e.rt.set(c.rt(e))
	}
}

// runFault is the endpoint contract every data path fault must meet, cold
// (nothing known yet) and warm (a good snapshot, then upstream breaks):
//   - every answer inside its deadline, 200, from memory when it can be
//   - cold: status unavailable, nothing invented
//   - warm: the old data is kept and marked stale with its true time; a
//     source older than its MaxStale disappears (radar after 30 minutes)
//   - upstream is never called more than HourlyCeiling per key and hour
//   - blog_upstream_errors_total and the call result counter grow, and the
//     failure is logged with its cause
func runFault(t *testing.T, c faultCase) {
	t.Helper()
	if c.timeout > 0 {
		shortTimeouts(t, c.timeout)
	}
	if c.wantResult == "" {
		c.wantResult = "error"
	}
	t.Run("cold", func(t *testing.T) {
		e := newFaultEnv(t)
		c.apply(e)
		before := sample(t, c.wantResult)
		snap, d := e.get()
		if d > faultDeadline {
			t.Fatalf("cold answer took %s, deadline %s", d, faultDeadline)
		}
		if snap.Status != "unavailable" || snap.Bend != nil || snap.Radar != nil || snap.Forecast != nil || len(snap.Stations) != 0 {
			t.Fatalf("cold: status %s, bend %v, radar %v: nothing may be shown", snap.Status, snap.Bend, snap.Radar)
		}
		waitIdle(t, e.s)
		snap, _ = e.get()
		if snap.Status != "unavailable" || snap.Reason != "" {
			t.Fatalf("after the build: %s reason %q", snap.Status, snap.Reason)
		}
		after := sample(t, c.wantResult)
		for _, src := range []string{"nws-obs", "nws-grid", "mrms-list"} {
			errs, calls := before.grew(after, src)
			if errs < 1 || calls < 1 {
				t.Errorf("%s: errors +%v, %s calls +%v", src, errs, c.wantResult, calls)
			}
		}
		if !e.logged(c.wantErr) {
			t.Errorf("no upstream call failed log matching %q", c.wantErr)
		}
		for i := 0; i < 120; i++ { // an hour of one visitor per 30 s
			if s := e.visit(31 * time.Second); s.Status != "unavailable" || s.Bend != nil {
				t.Fatalf("visit %d: %s", i, s.Status)
			}
		}
		e.checkCeilings()
	})
	t.Run("warm", func(t *testing.T) {
		e := newFaultEnv(t)
		e.warm()
		c.apply(e)
		before := sample(t, c.wantResult)
		snap := e.visit(6 * time.Minute)
		recorded := recordedObsTime(t)
		if snap.Status != "partial" || snap.Bend == nil || !snap.Bend.Stale || !snap.Bend.Time.Equal(recorded) {
			t.Fatalf("warm, after 6 min: status %s, bend %+v (want partial, stale, time %s)", snap.Status, snap.Bend, recorded)
		}
		for _, so := range snap.Stations {
			if !so.Stale {
				t.Errorf("station %s not marked stale", so.ID)
			}
		}
		if snap.Radar == nil || !snap.Radar.Stale {
			t.Fatalf("radar at 6 min: %+v, want present and stale", snap.Radar)
		}
		after := sample(t, c.wantResult)
		for _, src := range []string{"nws-obs", "mrms-list"} {
			errs, calls := before.grew(after, src)
			if errs < 1 || calls < 1 {
				t.Errorf("%s: errors +%v, %s calls +%v", src, errs, c.wantResult, calls)
			}
		}
		if !e.logged(c.wantErr) {
			t.Errorf("no upstream call failed log matching %q", c.wantErr)
		}
		for i := 0; i < 114; i++ { // to about 66 minutes
			snap = e.visit(31 * time.Second)
		}
		if snap.Bend == nil || !snap.Bend.Stale || !snap.Bend.Time.Equal(recorded) {
			t.Fatalf("after an hour: bend %+v, want the old observation, stale, with its own time", snap.Bend)
		}
		if snap.Radar != nil {
			t.Fatalf("radar older than its 30 minute MaxStale is still shown: %+v", snap.Radar.Time)
		}
		e.checkCeilings()
	})
}

func statusHandler(code int, hdr ...string) func(e *faultEnv) http.HandlerFunc {
	return func(e *faultEnv) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			for i := 0; i+1 < len(hdr); i += 2 {
				v := hdr[i+1]
				if v == "@+10m" { // an HTTP date 10 minutes from the fake now
					v = e.clk.now().Add(10 * time.Minute).UTC().Format(http.TimeFormat)
				}
				w.Header().Set(hdr[i], v)
			}
			w.WriteHeader(code)
			w.Write([]byte("nope"))
		}
	}
}

// Row 1: the response comes after the source timeout.
func TestFaultSlowUpstream(t *testing.T) {
	runFault(t, faultCase{
		name: "slow", timeout: 100 * time.Millisecond, wantErr: "deadline exceeded|timeout",
		handler: func(e *faultEnv) http.HandlerFunc {
			return func(w http.ResponseWriter, r *http.Request) {
				select {
				case <-time.After(500 * time.Millisecond):
				case <-r.Context().Done():
				case <-e.stop:
				}
				w.Write([]byte("late"))
			}
		},
	})
}

// Row 2: headers arrive, the body never ends.
func TestFaultHangAfterHeaders(t *testing.T) {
	runFault(t, faultCase{
		name: "hang", timeout: 100 * time.Millisecond, wantErr: "deadline exceeded|timeout",
		handler: func(e *faultEnv) http.HandlerFunc {
			return func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(200)
				w.(http.Flusher).Flush()
				w.Write([]byte(`{"partial":`))
				w.(http.Flusher).Flush()
				select {
				case <-r.Context().Done():
				case <-e.stop:
				}
			}
		},
	})
}

// Row 3: the connection is cut in the middle of the body.
func TestFaultConnectionReset(t *testing.T) {
	runFault(t, faultCase{
		name: "reset", wantErr: "EOF|reset",
		handler: func(e *faultEnv) http.HandlerFunc {
			return func(w http.ResponseWriter, r *http.Request) {
				conn, buf, err := w.(http.Hijacker).Hijack()
				if err != nil {
					return
				}
				buf.WriteString("HTTP/1.1 200 OK\r\nContent-Length: 5000\r\nContent-Type: application/json\r\n\r\n{\"partial\":")
				buf.Flush()
				if tc, ok := conn.(interface{ NetConn() net.Conn }); ok {
					if tcp, ok := tc.NetConn().(*net.TCPConn); ok {
						tcp.SetLinger(0) // RST instead of FIN
					}
				}
				conn.Close()
			}
		},
	})
}

// Row 4: the name does not resolve.
func TestFaultDNSFailure(t *testing.T) {
	runFault(t, faultCase{
		name: "dns", wantErr: "no such host",
		rt: func(e *faultEnv) http.RoundTripper {
			return rtFunc(func(r *http.Request) (*http.Response, error) {
				return nil, &net.DNSError{Err: "no such host", Name: r.URL.Hostname(), IsNotFound: true}
			})
		},
	})
}

// Row 5: the server's certificate is not trusted. The client uses the
// system roots, as production does.
func TestFaultTLSUntrustedCert(t *testing.T) {
	runFault(t, faultCase{
		name: "tls", wantErr: "x509|certificate|tls",
		rt: func(e *faultEnv) http.RoundTripper { return e.transport(false) },
	})
}

// Row 6: 429, with Retry-After in seconds, as an HTTP date, and without.
func TestFaultRateLimited(t *testing.T) {
	for _, v := range []struct {
		name string
		hdr  []string
	}{
		{"seconds", []string{"Retry-After", "1200"}},
		{"http-date", []string{"Retry-After", "@+10m"}},
		{"none", nil},
	} {
		t.Run(v.name, func(t *testing.T) {
			runFault(t, faultCase{name: v.name, handler: statusHandler(429, v.hdr...), wantErr: "HTTP 429"})
		})
	}
}

func hitGaps(e *faultEnv, key string) []time.Duration {
	e.hmu.Lock()
	defer e.hmu.Unlock()
	ts := e.hits[key]
	var g []time.Duration
	for i := 1; i < len(ts); i++ {
		g = append(g, ts[i].Sub(ts[i-1]))
	}
	return g
}

// Row 6, the waiting itself: Retry-After is a floor on the next call, and
// without it the exponential backoff (at least half of 30 s, doubling) holds.
func TestFaultRetryAfterIsHonoured(t *testing.T) {
	for _, v := range []struct {
		name string
		hdr  []string
		min  time.Duration
	}{
		{"seconds", []string{"Retry-After", "1200"}, 20 * time.Minute},
		{"http-date", []string{"Retry-After", "@+10m"}, 9 * time.Minute}, // date has 1 s resolution
	} {
		t.Run(v.name, func(t *testing.T) {
			e := newFaultEnv(t)
			e.setHandler(statusHandler(429, v.hdr...)(e))
			e.get()
			waitIdle(t, e.s)
			first := e.calls()
			for i := 0; i < 40; i++ { // visitors every 31 s for 20 minutes
				e.visit(31 * time.Second)
			}
			g := hitGaps(e, "nws-obs/kbdn")
			if len(g) == 0 {
				t.Fatalf("no second call in 20 minutes at all (%d calls first)", first)
			}
			if g[0] < v.min {
				t.Fatalf("second call after %s, Retry-After requires at least %s", g[0], v.min)
			}
		})
	}
	t.Run("none", func(t *testing.T) {
		e := newFaultEnv(t)
		e.setHandler(statusHandler(429)(e))
		e.get()
		waitIdle(t, e.s)
		for i := 0; i < 200; i++ {
			e.visit(31 * time.Second)
		}
		g := hitGaps(e, "nws-obs/kbdn")
		if len(g) < 5 {
			t.Fatalf("only %d repeat calls", len(g))
		}
		for i, d := range g {
			floor := 15 * time.Second << min(i, 16)
			if floor > 15*time.Minute {
				floor = 15 * time.Minute
			}
			if i >= 4 {
				floor = 30 * time.Minute // five failures open the breaker
			}
			if d < floor {
				t.Errorf("call %d came %s after the last one, backoff floor %s", i+2, d, floor)
			}
		}
	})
}

// Row 7: server errors.
func TestFaultServerErrors(t *testing.T) {
	for _, code := range []int{500, 502, 503} {
		t.Run(fmt.Sprint(code), func(t *testing.T) {
			runFault(t, faultCase{name: fmt.Sprint(code), handler: statusHandler(code), wantErr: fmt.Sprintf("HTTP %d", code)})
		})
	}
}

func gunzip(t *testing.T, b []byte) []byte {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	out, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func gzipBytes(b []byte) []byte {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	zw.Write(b)
	zw.Close()
	return buf.Bytes()
}

// mutAll applies f to the JSON and XML bodies (the radar objects stay good).
func mutJSON(f func(b []byte) []byte) func(kind string, b []byte) []byte {
	return func(kind string, b []byte) []byte {
		if strings.HasPrefix(kind, "obs:") || kind == "grid" || kind == "list" {
			return f(b)
		}
		return b
	}
}

// Row 8, text bodies: 200 with malformed or truncated JSON (and XML).
func TestFaultMalformedBodies(t *testing.T) {
	for _, v := range []struct {
		name string
		f    func(b []byte) []byte
	}{
		{"malformed-json", func(b []byte) []byte { return []byte(`{"properties": {oops`) }},
		{"truncated-json", func(b []byte) []byte { return b[:len(b)/2] }},
		{"empty", func(b []byte) []byte { return nil }},
		{"html-error-page", func(b []byte) []byte { return []byte("<html><body>Service Unavailable</body></html>") }},
	} {
		t.Run(v.name, func(t *testing.T) {
			runFault(t, faultCase{
				name: v.name, wantResult: "invalid", wantErr: ".",
				handler: func(e *faultEnv) http.HandlerFunc { return e.serve(mutJSON(v.f)) },
			})
		})
	}
}

// Row 8, radar objects: truncated gzip, corrupt gzip, and a valid gzip with a
// corrupt GRIB2 inside. Cold: radar is simply missing. Warm: a newer object
// that does not decode leaves the previous radar, marked stale, with its
// own reference time.
func TestFaultCorruptGRIB(t *testing.T) {
	flipInner := func(b []byte) []byte {
		raw := gunzip(t, b)
		for i := 100; i < len(raw); i += 53 {
			raw[i] ^= 0xFF
		}
		return gzipBytes(raw)
	}
	for _, v := range []struct {
		name string
		f    func(b []byte) []byte
	}{
		{"truncated-gzip", func(b []byte) []byte { return b[:len(b)/2] }},
		{"corrupt-gzip", func(b []byte) []byte {
			c := append([]byte{}, b...)
			c[len(c)/2] ^= 0xFF
			c[len(c)/2+1] ^= 0xFF
			return c
		}},
		{"truncated-inner", func(b []byte) []byte { raw := gunzip(t, b); return gzipBytes(raw[:len(raw)/2]) }},
		{"corrupt-inner", flipInner},
		{"not-grib", func(b []byte) []byte { return gzipBytes([]byte("this is not a GRIB2 message at all")) }},
	} {
		t.Run(v.name, func(t *testing.T) {
			mut := func(kind string, b []byte) []byte {
				if kind == "ral" || kind == "pflag" {
					return v.f(b)
				}
				return b
			}
			t.Run("cold", func(t *testing.T) {
				e := newFaultEnv(t)
				e.setHandler(e.serve(mut))
				before := sample(t, "invalid")
				snap, d := e.get()
				waitIdle(t, e.s)
				if d > faultDeadline {
					t.Fatalf("took %s", d)
				}
				snap, _ = e.get()
				if snap.Radar != nil || snap.Bend == nil || snap.Status != "partial" {
					t.Fatalf("cold with a bad radar object: status %s radar %v bend %v", snap.Status, snap.Radar != nil, snap.Bend != nil)
				}
				after := sample(t, "invalid")
				if errs, calls := before.grew(after, "mrms-ral"); errs < 1 || calls < 1 {
					t.Fatalf("mrms-ral errors +%v invalid +%v", errs, calls)
				}
				for i := 0; i < 60; i++ {
					e.visit(31 * time.Second)
				}
				e.checkCeilings()
			})
			t.Run("warm", func(t *testing.T) {
				e := newFaultEnv(t)
				old := e.warm()
				e.setHandler(e.serve(func(kind string, b []byte) []byte {
					if kind == "list" { // a newer object appears, and it is bad
						return []byte(strings.ReplaceAll(string(b), "010438", "010638"))
					}
					return mut(kind, b)
				}))
				before := sample(t, "invalid")
				snap := e.visit(6 * time.Minute)
				if snap.Radar == nil || !snap.Radar.Stale || !snap.Radar.Time.Equal(old.Radar.Time) {
					t.Fatalf("radar after a bad object: %+v, want the old one, stale", snap.Radar)
				}
				after := sample(t, "invalid")
				if errs, _ := before.grew(after, "mrms-ral"); errs < 1 {
					t.Fatalf("no mrms-ral error counted")
				}
				if !e.logged(".") {
					t.Fatal("failure not logged")
				}
				e.checkCeilings()
			})
		})
	}
}
