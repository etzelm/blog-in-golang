//go:build chaos

package upstream

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	log "github.com/sirupsen/logrus"
)

// Chaos injector: a RoundTripper that makes upstream calls fail on purpose,
// for looking at the weather readout and the metrics under failure in the
// dev preview. It exists only in binaries built with -tags chaos, and even
// then only when ENV_NAME is exactly "dev". See CHAOS.md.

var chaosInjected = prometheus.NewCounterVec(prometheus.CounterOpts{
	Name: "blog_upstream_chaos_injected_total",
	Help: "Faults injected by the chaos tag build (never present in production binaries).",
}, []string{"source", "fault"})

func init() { prometheus.MustRegister(chaosInjected) }

// chaosRule is what happens to the calls of one source. Probabilities are
// per call in [0,1]; latency and status apply to every call.
type chaosRule struct {
	latency time.Duration // wait before anything else
	errP    float64       // connection refused
	status  int           // answer with this status without calling upstream
	hangP   float64       // headers, then a body that never ends
	resetP  float64       // half the body, then a connection reset
	corrupt float64       // real answer with flipped or cut bytes
}

type chaosRT struct {
	base  http.RoundTripper
	rules map[string]chaosRule // by source name; "*" = every other source
	cfg   string
	rnd   func() float64
	n     atomic.Int64
}

// parseChaos reads "src:key=val,key=val;src2:...". Source is a source name
// or *. A named rule replaces the * rule for that source.
func parseChaos(spec string) (map[string]chaosRule, error) {
	rules := map[string]chaosRule{}
	for _, part := range strings.Split(spec, ";") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		src, opts, ok := strings.Cut(part, ":")
		src = strings.TrimSpace(src)
		if !ok || (src != "*" && !safeName.MatchString(src)) {
			return nil, fmt.Errorf("chaos: bad rule %q", part)
		}
		if _, dup := rules[src]; dup {
			return nil, fmt.Errorf("chaos: source %q given twice", src)
		}
		var r chaosRule
		for _, kv := range strings.Split(opts, ",") {
			k, v, ok := strings.Cut(strings.TrimSpace(kv), "=")
			if !ok {
				return nil, fmt.Errorf("chaos: bad option %q", kv)
			}
			prob := func(dst *float64) error {
				f, err := strconv.ParseFloat(v, 64)
				if err != nil || f < 0 || f > 1 {
					return fmt.Errorf("chaos: %s=%q is not a probability in [0,1]", k, v)
				}
				*dst = f
				return nil
			}
			var err error
			switch k {
			case "latency":
				r.latency, err = time.ParseDuration(v)
				if err == nil && (r.latency < 0 || r.latency > 10*time.Minute) {
					err = fmt.Errorf("chaos: latency %s out of range", v)
				}
			case "error":
				err = prob(&r.errP)
			case "hang":
				err = prob(&r.hangP)
			case "reset":
				err = prob(&r.resetP)
			case "corrupt":
				err = prob(&r.corrupt)
			case "status":
				r.status, err = strconv.Atoi(v)
				if err == nil && (r.status < 100 || r.status > 599) {
					err = fmt.Errorf("chaos: status %d out of range", r.status)
				}
			default:
				err = fmt.Errorf("chaos: unknown option %q", k)
			}
			if err != nil {
				return nil, err
			}
		}
		rules[src] = r
	}
	if len(rules) == 0 {
		return nil, errors.New("chaos: no rules")
	}
	return rules, nil
}

// enableChaos wraps rt when UPSTREAM_CHAOS is set, the binary has the chaos
// tag (it does, this file) and ENV_NAME is exactly "dev". ENV_NAME is read
// raw: app.go defaults an empty value to "dev" for logging, and that
// default must not switch this on.
func enableChaos(rt http.RoundTripper) http.RoundTripper {
	spec := os.Getenv("UPSTREAM_CHAOS")
	if spec == "" {
		return rt
	}
	if env := os.Getenv("ENV_NAME"); env != "dev" {
		log.WithField("env_name", env).Error(`UPSTREAM_CHAOS refused: ENV_NAME must be exactly "dev"`)
		return rt
	}
	rules, err := parseChaos(spec)
	if err != nil {
		log.WithField("error", err.Error()).Error("UPSTREAM_CHAOS refused: bad configuration")
		return rt
	}
	c := &chaosRT{base: rt, rules: rules, cfg: spec, rnd: rand.Float64}
	// UPSTREAM_CHAOS_REPLAY=<dir>: answer from saved bodies, never the network
	if dir := os.Getenv("UPSTREAM_CHAOS_REPLAY"); dir != "" {
		c.base = replayRT{dir: dir}
		log.WithField("dir", dir).Warn("CHAOS REPLAY: upstream answers come from saved files, no network")
	}
	log.WithField("config", spec).Warn("CHAOS ACTIVE: upstream faults injected, not real behaviour")
	return c
}

// replayRT answers every upstream request from saved bodies instead of the
// network (chaos walks against the dev preview make no live calls). Files use
// the weather disk cache layout, <dir>/<source>--<key>.body; with several
// keys for a source the one named in the URL wins (MRMS product names count
// for their short keys). No file: a connection error, never a real call.
type replayRT struct{ dir string }

var replayAliases = map[string]string{"ral": "reflectivityatlowestaltitude", "pflag": "precipflag"}

func (rp replayRT) RoundTrip(r *http.Request) (*http.Response, error) {
	src := sourceName(r)
	files, _ := filepath.Glob(filepath.Join(rp.dir, src+"--*.body"))
	pick := ""
	if len(files) == 1 {
		pick = files[0]
	} else {
		u := strings.ToLower(r.URL.Path + "?" + r.URL.RawQuery)
		for _, f := range files {
			key := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(f), src+"--"), ".body")
			if strings.Contains(u, key) || (replayAliases[key] != "" && strings.Contains(u, replayAliases[key])) {
				pick = f
				break
			}
		}
	}
	if pick == "" {
		return nil, fmt.Errorf("chaos replay: no saved body for source %q", src)
	}
	b, err := os.ReadFile(pick)
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: 200, Status: "200 OK", Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
		Header: http.Header{}, ContentLength: int64(len(b)), Body: io.NopCloser(bytes.NewReader(b)), Request: r}, nil
}

func (c *chaosRT) hit(p float64) bool { return p > 0 && c.rnd() < p }

func (c *chaosRT) injected(src, fault string) {
	chaosInjected.WithLabelValues(src, fault).Inc()
	if n := c.n.Add(1); n%100 == 0 {
		log.WithFields(log.Fields{"config": c.cfg, "injected": n}).Warn("CHAOS ACTIVE: upstream faults injected, not real behaviour")
	}
}

func (c *chaosRT) RoundTrip(r *http.Request) (*http.Response, error) {
	src := sourceName(r)
	rule, ok := c.rules[src]
	if !ok {
		if rule, ok = c.rules["*"]; !ok {
			return c.base.RoundTrip(r)
		}
	}
	if rule.latency > 0 {
		c.injected(src, "latency")
		t := time.NewTimer(rule.latency)
		defer t.Stop()
		select {
		case <-t.C:
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
	}
	if c.hit(rule.errP) {
		c.injected(src, "error")
		return nil, &net.OpError{Op: "dial", Net: "tcp", Err: os.NewSyscallError("connect", syscall.ECONNREFUSED)}
	}
	if rule.status != 0 {
		c.injected(src, "status")
		return &http.Response{StatusCode: rule.status, Status: fmt.Sprintf("%d %s", rule.status, http.StatusText(rule.status)),
			Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1, Header: http.Header{}, ContentLength: 5,
			Body: io.NopCloser(strings.NewReader("chaos")), Request: r}, nil
	}
	if c.hit(rule.hangP) {
		c.injected(src, "hang")
		return &http.Response{StatusCode: 200, Status: "200 OK", Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
			Header: http.Header{}, ContentLength: -1, Body: &hangBody{done: r.Context().Done(), err: r.Context().Err}, Request: r}, nil
	}
	resp, err := c.base.RoundTrip(r)
	if err != nil {
		return nil, err
	}
	reset, corrupt := c.hit(rule.resetP), c.hit(rule.corrupt)
	if !reset && !corrupt {
		return resp, nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	resp.Body.Close()
	if err != nil {
		return nil, err
	}
	resp.Header.Del("Content-Length")
	switch {
	case reset:
		c.injected(src, "reset")
		resp.ContentLength = -1
		resp.Body = &resetBody{r: bytes.NewReader(body[:len(body)/2])}
	default:
		c.injected(src, "corrupt")
		body = c.corruptBytes(body)
		resp.ContentLength = int64(len(body))
		resp.Body = io.NopCloser(bytes.NewReader(body))
	}
	return resp, nil
}

// corruptBytes flips about 2% of the bytes, or cuts the body short.
func (c *chaosRT) corruptBytes(b []byte) []byte {
	out := append([]byte(nil), b...)
	if len(out) == 0 {
		return out
	}
	if c.rnd() < 0.5 {
		return out[:int(c.rnd()*float64(len(out)))]
	}
	n := len(out)/50 + 1
	for i := 0; i < n; i++ {
		out[int(c.rnd()*float64(len(out)))] ^= 0xFF
	}
	return out
}

// hangBody never produces data: it ends only when the request does.
type hangBody struct {
	done <-chan struct{}
	err  func() error
}

func (h *hangBody) Read([]byte) (int, error) {
	<-h.done
	return 0, h.err()
}
func (h *hangBody) Close() error { return nil }

// resetBody gives its bytes, then fails like a reset connection.
type resetBody struct{ r *bytes.Reader }

func (b *resetBody) Read(p []byte) (int, error) {
	n, err := b.r.Read(p)
	if err == io.EOF {
		return n, os.NewSyscallError("read", syscall.ECONNRESET)
	}
	return n, err
}
func (b *resetBody) Close() error { return nil }
