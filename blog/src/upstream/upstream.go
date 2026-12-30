// Package upstream is the only way the server talks to outside data
// providers (NOAA/NWS). Every rule that keeps us from spamming them lives
// here and is enforced in code, not by convention:
//
//   - Demand driven: a call happens only inside Get, and nothing here polls.
//     The weather calls Get only when a visitor request needs the data. The
//     one background caller is package pulls (a call every six hours).
//   - Per-source minimum interval (never below the provider's own cache
//     lifetime), honoured Cache-Control / Expires / Retry-After.
//   - Single flight per source key: concurrent callers share one call.
//   - Conditional requests (If-None-Match / If-Modified-Since).
//   - Short timeouts, bounded body size, no redirects, an allow-list of
//     hosts per source; URLs are built by callers from constants only.
//   - Exponential backoff with jitter, a circuit breaker, a hard ceiling on
//     calls per hour, stale data up to a stated maximum age.
//   - Last good response persisted on disk (atomic writes) and shared with
//     other processes through the same directory and a lock file.
package upstream

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"math/rand/v2"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"
)

// Source describes one upstream data source. All fields are set from
// constants in the calling package (see weather/sources.go).
type Source struct {
	Name          string        // metrics label and file prefix; [a-z0-9-]
	Hosts         []string      // allow-listed hosts (exact match)
	MinInterval   time.Duration // never call more often than this per key
	Refresh       time.Duration // how long a good answer counts as fresh, when longer than MinInterval
	MaxStale      time.Duration // serve stale up to this age, then unavailable
	Timeout       time.Duration // whole request, including the body
	MaxBytes      int64         // reject larger bodies
	HourlyCeiling int           // hard cap on calls per key per rolling hour
	Accept        string        // Accept header
	// Decode validates and converts the upstream body into the stored form.
	// It must be strict: anything unexpected is an error, and the previous
	// good entry is kept.
	Decode func(body []byte) ([]byte, error)
	// Ranged, when set, replaces the single GET: it reads the parts it needs
	// through the Ranger (HTTP range requests, see ranged.go) and returns the
	// stored form. Decode is not used then.
	Ranged func(r *Ranger) ([]byte, error)
}

// Entry is the last good response for one source key.
type Entry struct {
	Body         []byte    `json:"-"`
	Version      string    `json:"version,omitempty"` // caller-defined (e.g. object key)
	Fetched      time.Time `json:"fetched"`           // last confirmation by upstream (200 or 304)
	Changed      time.Time `json:"changed"`           // last time Body changed
	FreshUntil   time.Time `json:"fresh_until"`       // no call before this
	ETag         string    `json:"etag,omitempty"`
	LastModified string    `json:"last_modified,omitempty"`
}

// Result is what Get returns.
type Result struct {
	Entry
	Stale bool // upstream could not confirm it within its refresh interval
}

// ErrUnavailable means there is no usable data: never fetched, or older
// than the source's MaxStale and upstream is failing or rate limited.
var ErrUnavailable = errors.New("upstream: data unavailable")

// Tunables shared by all sources. Reasons next to each.
const (
	// First retry after a failure. Doubles per consecutive failure.
	backoffBase = 30 * time.Second
	// Never wait longer than this between attempts while backing off.
	backoffMax = 30 * time.Minute
	// Consecutive failures that open the circuit breaker.
	breakerThreshold = 5
	// How long an open breaker blocks calls before one probe is allowed.
	breakerOpen = 30 * time.Minute
	// Longest Retry-After we accept from a provider; longer values are
	// clamped so a typo upstream cannot silence us for days.
	retryAfterMax = 6 * time.Hour
	// A provider cache lifetime longer than this is clamped (we still
	// revalidate at least this often while visitors ask).
	providerTTLMax = 6 * time.Hour
)

type call struct {
	done chan struct{}
}

type state struct {
	entry    *Entry
	loaded   bool
	inflight *call
	failures int
	nextTry  time.Time // backoff, breaker or Retry-After
	calls    []time.Time
	lastCall time.Time
}

// Client performs upstream calls. One per process.
type Client struct {
	http      *http.Client
	userAgent string
	store     *Store
	now       func() time.Time
	jitter    func() float64 // in [0,1)
	allowHTTP bool           // tests only (httptest servers are plain HTTP)

	mu     sync.Mutex
	states map[string]*state
}

// NewClient builds the production client. userAgent must identify the site
// and a contact (NWS requires it). dir may be "" for memory-only.
func NewClient(userAgent, dir string) *Client {
	c := &Client{
		userAgent: userAgent,
		store:     OpenStore(dir),
		now:       time.Now,
		jitter:    rand.Float64,
		states:    map[string]*state{},
	}
	c.http = &http.Client{
		// enableChaos returns its argument unless the binary was built with
		// -tags chaos and ENV_NAME is exactly "dev" (see CHAOS.md).
		Transport: enableChaos(&http.Transport{
			Proxy:                  nil,
			DialContext:            (&net.Dialer{Timeout: 4 * time.Second}).DialContext,
			TLSHandshakeTimeout:    4 * time.Second,
			ResponseHeaderTimeout:  8 * time.Second,
			MaxResponseHeaderBytes: 32 << 10,
			MaxIdleConns:           4,
			IdleConnTimeout:        60 * time.Second,
			ForceAttemptHTTP2:      true,
		}),
		// No redirects at all: every URL we call is a known final URL.
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return errRedirect
		},
	}
	return c
}

var errRedirect = errors.New("upstream: redirect refused")

func (c *Client) stateFor(src *Source, key string) *state {
	id := src.Name + "/" + key
	st := c.states[id]
	if st == nil {
		st = &state{}
		c.states[id] = st
	}
	if !st.loaded {
		st.loaded = true
		if e, err := c.store.Load(src.Name, key); err == nil {
			st.entry = e
		}
	}
	return st
}

// Get returns the data for key, calling upstream only if the stored entry
// is past its refresh time. rawURL must be built from constants.
type cacheOnlyKey struct{}

// CacheOnly returns a context under which Get and GetVersion answer from the
// cache (memory or the shared disk store) only: no call, no wait on a call in
// flight, no change to failure counts, backoff or call budgets. Entries past
// their refresh time come back marked stale; past MaxStale, ErrUnavailable.
func CacheOnly(ctx context.Context) context.Context {
	return context.WithValue(ctx, cacheOnlyKey{}, true)
}

func (c *Client) Get(ctx context.Context, src *Source, key, rawURL string) (Result, error) {
	return c.GetVersion(ctx, src, key, rawURL, "")
}

// GetVersion is Get for immutable objects: when version is not empty and
// equals the stored entry's version, the stored entry is returned without
// a call (the object cannot have changed). A new version is fetched only if
// the source's minimum interval since the last call has passed.
func (c *Client) GetVersion(ctx context.Context, src *Source, key, rawURL, version string) (Result, error) {
	if err := checkURL(src, rawURL, c.allowHTTP); err != nil {
		return Result{}, err
	}
	for {
		c.mu.Lock()
		st := c.stateFor(src, key)
		now := c.now()
		// Another process may have refreshed the shared store.
		if e, ok := c.store.Newer(src.Name, key, st.entry); ok {
			st.entry = e
		}
		if st.entry != nil {
			if version != "" && st.entry.Version == version {
				r := c.result(src, key, st, now, false)
				c.mu.Unlock()
				return r, nil
			}
			if version == "" && now.Before(st.entry.FreshUntil) {
				r := c.result(src, key, st, now, false)
				c.mu.Unlock()
				return r, nil
			}
		}
		if ctx.Value(cacheOnlyKey{}) != nil {
			r, err := c.serveStale(src, key, st, now)
			c.mu.Unlock()
			return r, err
		}
		if st.inflight != nil {
			wait := st.inflight
			c.mu.Unlock()
			select {
			case <-wait.done:
				continue // re-evaluate with the new state
			case <-ctx.Done():
				return c.staleOr(src, key, ctx.Err())
			}
		}
		if reason := c.blocked(src, st, now); reason != "" {
			upstreamCalls.WithLabelValues(src.Name, reason).Inc()
			r, err := c.serveStale(src, key, st, now)
			c.mu.Unlock()
			return r, err
		}
		unlock, locked := c.store.Lock(src.Name, key, now)
		if !locked {
			// Another process is fetching this key right now.
			upstreamCalls.WithLabelValues(src.Name, "peer").Inc()
			r, err := c.serveStale(src, key, st, now)
			c.mu.Unlock()
			return r, err
		}
		cl := &call{done: make(chan struct{})}
		st.inflight = cl
		st.calls = append(pruneHour(st.calls, now), now)
		st.lastCall = now
		prev := st.entry
		c.mu.Unlock()

		var e *Entry
		var err error
		if src.Ranged != nil {
			e, err = c.fetchRanged(ctx, src, rawURL, prev, version, c.moreCalls(src, st))
		} else {
			e, err = c.fetch(ctx, src, rawURL, prev, version)
		}

		c.mu.Lock()
		now = c.now()
		if err == nil {
			st.entry = e
			st.failures = 0
			st.nextTry = time.Time{}
			if serr := c.store.Save(src.Name, key, e); serr != nil {
				log.WithFields(log.Fields{"source": src.Name, "error": serr.Error()}).Warn("upstream store")
			}
		} else {
			c.fail(src, st, now, err)
		}
		st.inflight = nil
		unlock()
		close(cl.done)
		var r Result
		var rerr error
		if err == nil {
			r = c.result(src, key, st, now, false)
		} else {
			r, rerr = c.serveStale(src, key, st, now)
		}
		c.mu.Unlock()
		return r, rerr
	}
}

// blocked says why no call may be made now ("" means a call is allowed).
func (c *Client) blocked(src *Source, st *state, now time.Time) string {
	if now.Before(st.nextTry) {
		if st.failures >= breakerThreshold {
			return "breaker"
		}
		return "backoff"
	}
	if !st.lastCall.IsZero() && now.Sub(st.lastCall) < src.MinInterval {
		return "interval"
	}
	if len(pruneHour(st.calls, now)) >= src.HourlyCeiling {
		return "ceiling"
	}
	return ""
}

func pruneHour(ts []time.Time, now time.Time) []time.Time {
	i := 0
	for i < len(ts) && now.Sub(ts[i]) >= time.Hour {
		i++
	}
	return ts[i:]
}

type statusError struct {
	code       int
	retryAfter time.Duration
}

func (e *statusError) Error() string { return fmt.Sprintf("upstream: HTTP %d", e.code) }

func (c *Client) fail(src *Source, st *state, now time.Time, err error) {
	st.failures++
	d := backoffBase * time.Duration(1<<min(st.failures-1, 16))
	if d > backoffMax {
		d = backoffMax
	}
	// Full jitter in [d/2, d).
	d = d/2 + time.Duration(c.jitter()*float64(d/2))
	if st.failures >= breakerThreshold && d < breakerOpen {
		d = breakerOpen
	}
	var se *statusError
	if errors.As(err, &se) && se.retryAfter > d {
		d = se.retryAfter
	}
	st.nextTry = now.Add(d)
	upstreamErrors.WithLabelValues(src.Name).Inc()
	log.WithFields(log.Fields{"source": src.Name, "error": err.Error(), "failures": st.failures, "retry_in_s": int(d.Seconds())}).Warn("upstream call failed")
}

func (c *Client) result(src *Source, key string, st *state, now time.Time, stale bool) Result {
	e := *st.entry
	if !stale && now.After(e.FreshUntil) && st.failures > 0 {
		stale = true
	}
	cacheResults.WithLabelValues(src.Name, map[bool]string{false: "fresh", true: "stale"}[stale]).Inc()
	dataAge.WithLabelValues(src.Name, key).Set(now.Sub(e.Fetched).Seconds())
	return Result{Entry: e, Stale: stale}
}

func (c *Client) serveStale(src *Source, key string, st *state, now time.Time) (Result, error) {
	if st.entry == nil || now.Sub(st.entry.Fetched) > src.MaxStale {
		cacheResults.WithLabelValues(src.Name, "unavailable").Inc()
		return Result{}, ErrUnavailable
	}
	// Inside the refresh interval nothing is stale; past it, it is.
	stale := now.After(st.entry.FreshUntil)
	return c.result(src, key, st, now, stale), nil
}

func (c *Client) staleOr(src *Source, key string, err error) (Result, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	st := c.stateFor(src, key)
	r, e := c.serveStale(src, key, st, c.now())
	if e != nil {
		return Result{}, err
	}
	return r, nil
}

func checkURL(src *Source, rawURL string, allowHTTP bool) error {
	u, err := url.Parse(rawURL)
	if err != nil {
		return err
	}
	if u.Scheme != "https" && !(allowHTTP && u.Scheme == "http") {
		return fmt.Errorf("upstream: scheme %q refused", u.Scheme)
	}
	if u.User != nil {
		return errors.New("upstream: userinfo refused")
	}
	for _, h := range src.Hosts {
		if u.Host == h {
			return nil
		}
	}
	return fmt.Errorf("upstream: host %q not allow-listed for %s", u.Host, src.Name)
}

func (c *Client) fetch(ctx context.Context, src *Source, rawURL string, prev *Entry, version string) (*Entry, error) {
	ctx, cancel := context.WithTimeout(ctx, src.Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(withSource(ctx, src.Name), http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", c.userAgent)
	if src.Accept != "" {
		req.Header.Set("Accept", src.Accept)
	}
	sameObject := prev != nil && (version == "" || prev.Version == version)
	if sameObject {
		if prev.ETag != "" {
			req.Header.Set("If-None-Match", prev.ETag)
		}
		if prev.LastModified != "" {
			req.Header.Set("If-Modified-Since", prev.LastModified)
		}
	}
	start := c.now()
	resp, err := c.http.Do(req)
	if err != nil {
		upstreamCalls.WithLabelValues(src.Name, "error").Inc()
		return nil, scrub(err)
	}
	defer resp.Body.Close()
	fields := log.Fields{"source": src.Name, "host": req.URL.Host, "status": resp.StatusCode, "ms": c.now().Sub(start).Milliseconds()}
	now := c.now()
	switch {
	case resp.StatusCode == http.StatusNotModified && sameObject:
		upstreamCalls.WithLabelValues(src.Name, "not_modified").Inc()
		log.WithFields(fields).Info("upstream")
		e := *prev
		e.Fetched = now
		e.FreshUntil = freshUntil(src, resp.Header, now)
		return &e, nil
	case resp.StatusCode == http.StatusOK:
	default:
		upstreamCalls.WithLabelValues(src.Name, "error").Inc()
		log.WithFields(fields).Warn("upstream")
		io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil, &statusError{code: resp.StatusCode, retryAfter: retryAfter(resp.Header, now)}
	}
	if resp.ContentLength > src.MaxBytes {
		upstreamCalls.WithLabelValues(src.Name, "error").Inc()
		return nil, fmt.Errorf("upstream: body %d bytes over limit", resp.ContentLength)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, src.MaxBytes+1))
	if err != nil {
		upstreamCalls.WithLabelValues(src.Name, "error").Inc()
		return nil, scrub(err)
	}
	if int64(len(body)) > src.MaxBytes {
		upstreamCalls.WithLabelValues(src.Name, "error").Inc()
		return nil, errors.New("upstream: body over limit")
	}
	stored := body
	if src.Decode != nil {
		if stored, err = src.Decode(body); err != nil {
			upstreamCalls.WithLabelValues(src.Name, "invalid").Inc()
			log.WithFields(fields).WithField("error", err.Error()).Warn("upstream invalid body")
			return nil, err
		}
	}
	upstreamCalls.WithLabelValues(src.Name, "ok").Inc()
	log.WithFields(fields).Info("upstream")
	e := &Entry{
		Body:         stored,
		Version:      version,
		Fetched:      now,
		Changed:      now,
		FreshUntil:   freshUntil(src, resp.Header, now),
		ETag:         resp.Header.Get("ETag"),
		LastModified: resp.Header.Get("Last-Modified"),
	}
	if prev != nil && string(prev.Body) == string(stored) {
		e.Changed = prev.Changed
	}
	return e, nil
}

// scrub drops the URL (and so any query string) from transport errors.
func scrub(err error) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		return fmt.Errorf("upstream: %s: %w", ue.Op, ue.Err)
	}
	return err
}

// freshUntil is now plus the largest of the source's minimum interval, its
// Refresh and the provider's own shared-cache lifetime (s-maxage, else
// max-age, else Expires). no-cache / no-store from the provider still never
// let us call more often than MinInterval.
func freshUntil(src *Source, h http.Header, now time.Time) time.Time {
	ttl := providerTTL(h, now)
	if ttl > providerTTLMax {
		ttl = providerTTLMax
	}
	ttl = max(ttl, src.MinInterval, src.Refresh)
	return now.Add(ttl)
}

func providerTTL(h http.Header, now time.Time) time.Duration {
	var maxAge, sMaxAge time.Duration = -1, -1
	for _, part := range strings.Split(h.Get("Cache-Control"), ",") {
		k, v, _ := strings.Cut(strings.TrimSpace(strings.ToLower(part)), "=")
		var n float64
		if _, err := fmt.Sscanf(v, "%g", &n); err != nil || n < 0 || math.IsInf(n, 0) || n > 1e7 {
			continue
		}
		switch k {
		case "max-age":
			maxAge = time.Duration(n) * time.Second
		case "s-maxage":
			sMaxAge = time.Duration(n) * time.Second
		}
	}
	if sMaxAge >= 0 {
		return sMaxAge
	}
	if maxAge >= 0 {
		return maxAge
	}
	if t, err := http.ParseTime(h.Get("Expires")); err == nil {
		return t.Sub(now)
	}
	return 0
}

func retryAfter(h http.Header, now time.Time) time.Duration {
	v := strings.TrimSpace(h.Get("Retry-After"))
	if v == "" {
		return 0
	}
	var d time.Duration
	var secs int
	if _, err := fmt.Sscanf(v, "%d", &secs); err == nil && secs >= 0 {
		d = time.Duration(secs) * time.Second
	} else if t, err := http.ParseTime(v); err == nil {
		d = t.Sub(now)
	}
	if d > retryAfterMax {
		d = retryAfterMax
	}
	if d < 0 {
		d = 0
	}
	return d
}

// NewClientWith is NewClient with a caller-supplied transport and clock, for
// integration tests of packages built on this one (no network).
func NewClientWith(userAgent, dir string, rt http.RoundTripper, now func() time.Time) *Client {
	c := NewClient(userAgent, dir)
	c.http.Transport = rt
	c.now = now
	return c
}
