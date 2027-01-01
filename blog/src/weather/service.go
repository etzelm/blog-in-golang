package weather

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// provider gathers Inputs. live calls upstream (through the fetch layer);
// fixtures return recorded states; off returns nothing.
type provider interface {
	gather(ctx context.Context, now time.Time) Inputs
}

type liveProvider struct {
	c     *upstream.Client
	snow  *snowFetch
	smoke bool // HMS smoke polygons (WEATHER_SMOKE); off in test providers
	goes  bool // GOES-18 cloud imagery (WEATHER_GOES); off in test providers
	fires bool // FIRMS fire detections (WEATHER_FIRES); off in test providers
	// SNOTEL air temperatures for inversions (WEATHER_INVERSION); off in
	// test providers
	inversion bool
	flow      bool // river gauges (WEATHER_FLOW); off in test providers
	ice       bool // season temperatures for lake ice (WEATHER_ICE); off in test providers
	// SWPC northern lights (WEATHER_AURORA); off in test providers
	aurora bool
}

func (p liveProvider) gather(ctx context.Context, now time.Time) Inputs {
	in := Inputs{Obs: map[string]*Obs{}, ObsStale: map[string]bool{}, Stale: map[string]bool{}}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, st := range Stations {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			r, err := p.c.Get(ctx, srcObs, strings.ToLower(id), fmt.Sprintf(urlObs, id))
			if err != nil {
				return
			}
			var o Obs
			if json.Unmarshal(r.Body, &o) == nil {
				mu.Lock()
				in.Obs[id], in.ObsStale[id] = &o, r.Stale
				mu.Unlock()
			}
		}(st.ID)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		r, err := p.c.Get(ctx, srcGrid, "pdt-35-41", urlGrid)
		if err != nil {
			return
		}
		var g Grid
		if json.Unmarshal(r.Body, &g) == nil {
			mu.Lock()
			in.Grid, in.Stale["nws-grid"] = &g, r.Stale
			mu.Unlock()
		}
	}()
	for _, prod := range []string{productRAL, productPF} {
		wg.Add(1)
		go func(prod string) {
			defer wg.Done()
			g, stale := p.radar(ctx, prod, now)
			if g == nil {
				return
			}
			mu.Lock()
			if prod == productRAL {
				in.Radar, in.Stale["mrms-ral"] = g, stale
			} else {
				in.Flags = g
			}
			mu.Unlock()
		}(prod)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		var sn Inputs
		sn.Stale = map[string]bool{}
		p.gatherSnow(ctx, now, &sn)
		mu.Lock()
		in.Snodas, in.Snotel, in.SnotelTemps = sn.Snodas, sn.Snotel, sn.SnotelTemps
		for k, v := range sn.Stale {
			in.Stale[k] = v
		}
		mu.Unlock()
	}()
	wg.Add(1)
	go func() {
		defer wg.Done()
		sm := Inputs{Stale: map[string]bool{}}
		p.gatherSmoke(ctx, now, &sm)
		mu.Lock()
		in.Smoke = sm.Smoke
		for k, v := range sm.Stale {
			in.Stale[k] = v
		}
		mu.Unlock()
	}()
	wg.Add(1)
	go func() {
		defer wg.Done()
		sat := Inputs{Stale: map[string]bool{}}
		p.gatherSatellite(ctx, now, &sat)
		mu.Lock()
		in.Sat = sat.Sat
		for k, v := range sat.Stale {
			in.Stale[k] = v
		}
		mu.Unlock()
	}()
	wg.Add(1)
	go func() {
		defer wg.Done()
		fi := Inputs{Stale: map[string]bool{}}
		p.gatherFires(ctx, &fi)
		mu.Lock()
		in.Fires = fi.Fires
		for k, v := range fi.Stale {
			in.Stale[k] = v
		}
		mu.Unlock()
	}()
	wg.Add(1)
	go func() {
		defer wg.Done()
		wa := Inputs{Stale: map[string]bool{}}
		p.gatherWater(ctx, now, &wa)
		mu.Lock()
		in.Flow, in.Temps = wa.Flow, wa.Temps
		for k, v := range wa.Stale {
			in.Stale[k] = v
		}
		mu.Unlock()
	}()
	wg.Add(1)
	go func() {
		defer wg.Done()
		au := Inputs{Stale: map[string]bool{}}
		p.gatherAurora(ctx, now, &au)
		mu.Lock()
		in.Aurora = au.Aurora
		for k, v := range au.Stale {
			in.Stale[k] = v
		}
		mu.Unlock()
	}()
	wg.Wait()
	return in
}

func (p liveProvider) radar(ctx context.Context, prod string, now time.Time) (*RadarGrid, bool) {
	key := map[string]string{productRAL: "ral", productPF: "pflag"}[prod]
	lr, err := p.c.Get(ctx, srcList, key, listURL(prod, now))
	if err != nil {
		return nil, false
	}
	var le ListEntry
	if json.Unmarshal(lr.Body, &le) != nil {
		return nil, false
	}
	u, err := objectURL(le.Key)
	if err != nil {
		return nil, false
	}
	src := srcRadarRAL
	if prod == productPF {
		src = srcRadarPF
	}
	r, err := p.c.GetVersion(ctx, src, key, u, le.Key)
	if err != nil {
		return nil, false
	}
	var g RadarGrid
	if json.Unmarshal(r.Body, &g) != nil {
		return nil, false
	}
	return &g, lr.Stale || r.Version != le.Key
}

// cached is gather from the fetch layer's cache only (no upstream call).
func (p liveProvider) cached(now time.Time) Inputs {
	return p.gather(upstream.CacheOnly(context.Background()), now)
}

// cachedProvider is implemented by providers that can build from cached
// data alone.
type cachedProvider interface {
	cached(now time.Time) Inputs
}

type offProvider struct{}

func (offProvider) gather(context.Context, time.Time) Inputs { return Inputs{} }

// Service serves /api/weather. The snapshot is rebuilt at most every
// snapshotTTL, by one detached build at a time, started by a request that
// finds it stale; every request gets the cached bytes at once. It does not
// use gin-contrib/cache (see card f45d9838).
type Service struct {
	prov provider
	now  func() time.Time
	Mode string
	// fixtures mode (e2e): one service per recorded state, chosen by the
	// allow-listed ?state= query; nil in every other mode
	states map[string]*Service

	mu       sync.Mutex
	cur      encoded // the snapshot's bytes; cur.plain nil until the first
	status   string
	built    time.Time
	building chan struct{}
	budget   time.Duration // answerBudget; tests shorten it
	idle     time.Duration // idleBudget; tests shorten it

	// cold start (no snapshot yet): one request at a time builds the answer
	// from cached data, once per build; the warming answer is reused for a
	// second
	coldMu  sync.Mutex
	coldFor chan struct{}
	warm    []byte
	warmAt  time.Time
}

func newService(p provider, mode string) *Service {
	return &Service{prov: p, now: time.Now, Mode: mode, budget: answerBudget, idle: idleBudget}
}

// FromEnv builds the service from the environment:
//
//	WEATHER=live (default) | off | fixture:<one of fixtureStates or auroraStates>
//	        | fixtures (e2e: ?state=<one of those> picks it per request)
//	WEATHER_SNOW=off       no snow sources (SNODAS, SNOTEL) in live mode
//	WEATHER_INVERSION=off  no SNOTEL air temperatures, so no inversion
//	                       (WEATHER_SNOW=off turns it off too)
//	WEATHER_SMOKE=hms (default) | off   smoke aloft from NOAA HMS; any
//	                       other value turns smoke off (a ground air-quality
//	                       source such as AirNow would be a new value here)
//	WEATHER_GOES=gibs (default) | off   where the clouds are, from GOES-18
//	                       imagery via NASA GIBS; any other value turns it off
//	WEATHER_CLOUDS=off     no clouds as volumes (GOES-18 products and GFS from
//	                       NOAA's open buckets); the page keeps the sheet
//	WEATHER_FIRES=off      no satellite fire detections (NASA FIRMS)
//	WEATHER_FLOW=off       no river gauges (OWRD, USGS)
//	WEATHER_ICE=off        no season temperatures, so no lake ice
//	WEATHER_AURORA=swpc (default) | off   northern lights from NOAA SWPC;
//	                       any other value turns them off
//	WEATHER_CACHE_DIR      disk cache (default /config/upstream-cache when
//	                       /config exists, else memory only)
//
// Under `go test` the default is off, so no test can reach the network.
// userAgent identifies the site and its public contact (NWS requires it);
// without it live mode is refused.
func FromEnv(userAgent string) *Service {
	mode := os.Getenv("WEATHER")
	if mode == "" {
		mode = "live"
		if testing.Testing() {
			mode = "off"
		}
	}
	if strings.HasPrefix(mode, "fixture") {
		log.WithField("mode", mode).Warn("WEATHER FIXTURES ACTIVE: /api/weather serves recorded test data, not real weather")
	}
	switch {
	case mode == "fixtures":
		s := newService(offProvider{}, mode)
		s.states = map[string]*Service{}
		for _, name := range slices.Concat(fixtureStates, auroraStates) {
			p, err := fixtureProvider(name)
			if err != nil {
				log.WithField("error", err.Error()).Error("weather fixture")
				return newService(offProvider{}, "off")
			}
			s.states[name] = newService(p, "fixture:"+name)
		}
		return s
	case strings.HasPrefix(mode, "fixture:"):
		p, err := fixtureProvider(strings.TrimPrefix(mode, "fixture:"))
		if err != nil {
			log.WithField("error", err.Error()).Error("weather fixture")
			return newService(offProvider{}, "off")
		}
		return newService(p, mode)
	case mode == "live":
		if userAgent == "" {
			log.Warn("weather: no contact for the User-Agent; live weather off")
			return newService(offProvider{}, "off")
		}
		dir := upstream.CacheDir()
		c := upstream.NewClient(userAgent, dir)
		log.WithFields(log.Fields{"mode": mode, "persistent": dir != ""}).Info("weather")
		lp := liveProvider{c: c, inversion: os.Getenv("WEATHER_INVERSION") != "off"}
		if os.Getenv("WEATHER_SNOW") != "off" {
			lp.snow = &snowFetch{}
		}
		lp.fires = os.Getenv("WEATHER_FIRES") != "off"
		lp.flow = os.Getenv("WEATHER_FLOW") != "off"
		lp.ice = os.Getenv("WEATHER_ICE") != "off"
		switch sm := os.Getenv("WEATHER_SMOKE"); sm {
		case "", "hms":
			lp.smoke = true
		case "off":
		default:
			// "airnow" is reserved for a ground air-quality source; not built
			log.WithField("WEATHER_SMOKE", sm).Warn("weather: unknown smoke source; smoke off")
		}
		switch g := os.Getenv("WEATHER_GOES"); g {
		case "", "gibs":
			lp.goes = true
		case "off":
		default:
			log.WithField("WEATHER_GOES", g).Warn("weather: unknown satellite source; satellite off")
		}
		switch au := os.Getenv("WEATHER_AURORA"); au {
		case "", "swpc":
			lp.aurora = true
		case "off":
		default:
			log.WithField("WEATHER_AURORA", au).Warn("weather: unknown aurora source; northern lights off")
		}
		return newService(lp, mode)
	default:
		return newService(offProvider{}, "off")
	}
}

// buildTimeout bounds a cold rebuild (radar objects are about 1 MB).
const buildTimeout = 25 * time.Second

// answerBudget is the longest a request ever waits for upstream work. It
// applies only on a cold start (no snapshot in memory yet). With a snapshot
// in memory a request never waits at all: it gets the snapshot and, when the
// snapshot is older than snapshotTTL, starts one detached rebuild.
const answerBudget = 1500 * time.Millisecond

// idleAge and idleBudget: nothing rebuilds the snapshot without visitors, so
// after a quiet spell the one in memory can be an hour old, and the page
// keeps what it gets for five minutes (world.js WX_REFRESH_MS) and hides
// what is older than fifteen. A request that finds a snapshot older than
// idleAge therefore waits up to idleBudget for the rebuild it starts (after
// a quiet spell most sources are due, a few seconds) and gets the old
// snapshot only if that rebuild is still running.
const (
	idleAge    = 10 * time.Minute
	idleBudget = 5 * time.Second
)

// recordedProvider is implemented by providers that replay data recorded at
// a fixed moment (fixtures, and test wrappers around them). Their snapshots
// are built at that moment and never reported as live.
type recordedProvider interface {
	recorded() (name string, at time.Time)
}

func (f *fixture) recorded() (string, time.Time) { return f.name, f.at }

// warmingBody is the answer while the first snapshot is still being built.
func (s *Service) warmingBody(now time.Time) []byte {
	snap := Build(Inputs{}, now)
	snap.Reason = "warming"
	b, err := json.Marshal(snap)
	if err != nil { // cannot happen with these types
		b = []byte(`{"v":1,"status":"unavailable","reason":"warming"}`)
	}
	return b
}

// startBuild starts the one detached build. Caller holds s.mu and has seen
// s.building == nil. The build uses its own context (not the request's), so
// a visitor leaving does not cancel it, and it ends within buildTimeout.
func (s *Service) startBuild(now time.Time) chan struct{} {
	done := make(chan struct{})
	s.building = done
	go func() {
		var snap Snapshot
		func() {
			defer func() {
				if r := recover(); r != nil {
					log.WithField("panic", fmt.Sprint(r)).Error("weather build panicked")
					snap = Build(Inputs{}, now)
				}
			}()
			bctx, cancel := context.WithTimeout(context.Background(), buildTimeout)
			defer cancel()
			if rp, ok := s.prov.(recordedProvider); ok {
				// recorded data at its recorded time, never reported as live
				name, at := rp.recorded()
				snap = Build(s.prov.gather(bctx, at), at)
				snap.Fixture = name
				if snap.Status != "unavailable" {
					snap.Status = "fixture"
				}
			} else {
				snap = Build(s.prov.gather(bctx, now), now)
			}
		}()
		body, err := json.Marshal(snap)
		if err != nil { // cannot happen with these types
			body = []byte(`{"v":1,"status":"unavailable"}`)
		}
		// compressed once here, outside the lock, not per request
		enc := encode(body, weatherTag(body, now))
		s.mu.Lock()
		s.cur, s.status, s.built = enc, snap.Status, now
		s.building = nil
		close(done)
		s.mu.Unlock()
	}()
	return done
}

// etagStep bounds how long a snapshot's ETag may outlive its "now".
const etagStep = 5 * time.Minute

// weatherTag is a weak ETag of a snapshot body. It leaves out "now", which
// changes at every rebuild, and takes the etagStep the body was made in
// instead. A rebuild with the same data then keeps the tag, and the CDN and
// browsers revalidate with a 304 instead of fetching the body again, for at
// most etagStep. The page ages its data from "now", which a 304 leaves as it
// was, so the step bounds how stale that clock may get; it is less than the
// CDN's own s-maxage plus stale-while-revalidate.
func weatherTag(body []byte, made time.Time) string {
	h := sha256.New()
	if i, j, ok := nowSpan(body); ok {
		h.Write(body[:i])
		h.Write(body[j:])
	} else {
		h.Write(body)
	}
	fmt.Fprint(h, "@", made.Unix()/int64(etagStep/time.Second))
	return `W/"w` + hex.EncodeToString(h.Sum(nil)[:8]) + `"`
}

// nowSpan finds the value of the first "now" key of a snapshot body (v and
// status come before it).
func nowSpan(b []byte) (int, int, bool) {
	key := []byte(`"now":"`)
	i := bytes.Index(b, key)
	if i < 0 {
		return 0, 0, false
	}
	i += len(key)
	j := bytes.IndexByte(b[i:], '"')
	if j < 0 {
		return 0, 0, false
	}
	return i, i + j, true
}

// snapshot returns the current snapshot. With one in memory it returns at
// once (stale-while-revalidate), unless that one is older than idleAge: then
// it waits at most idleBudget for the rebuild. Without one it waits at most
// answerBudget and then returns the "warming" answer; the build carries on.
func (s *Service) snapshot(ctx context.Context) ([]byte, string, string) {
	e, st := s.current(ctx)
	return e.plain, e.etag, st
}

// current is snapshot with both encodings of the body.
func (s *Service) current(ctx context.Context) (encoded, string) {
	s.mu.Lock()
	now := s.now()
	if s.cur.plain != nil {
		age := now.Sub(s.built)
		if s.building == nil && age >= snapshotTTL {
			s.startBuild(now)
		}
		e, st := s.cur, s.status
		done, idle := s.building, s.idle
		s.mu.Unlock()
		if age < idleAge || done == nil {
			return e, st
		}
		return s.await(ctx, done, idle, func() (encoded, string) { return e, st })
	}
	done := s.building
	if done == nil {
		done = s.startBuild(now)
	}
	budget := s.budget
	s.mu.Unlock()
	return s.await(ctx, done, budget, func() (encoded, string) { return s.cold(now, done) })
}

// await waits up to budget for the build behind done and returns its
// snapshot, or late() when the budget runs out first.
func (s *Service) await(ctx context.Context, done chan struct{}, budget time.Duration, late func() (encoded, string)) (encoded, string) {
	timer := time.NewTimer(budget)
	defer timer.Stop()
	select {
	case <-done:
		s.mu.Lock()
		e, st := s.cur, s.status
		s.mu.Unlock()
		return e, st
	case <-timer.C:
		return late()
	case <-ctx.Done():
		return encoded{}, ""
	}
}

// cold answers a request that waited answerBudget for the first build. One
// such request at a time does the work: the first tries the cached data (once
// per build), the rest find its snapshot stored or reuse its warming answer.
// Without this every waiting visitor ran its own Build and marshal of about
// 1 MB.
func (s *Service) cold(now time.Time, build chan struct{}) (encoded, string) {
	s.coldMu.Lock()
	defer s.coldMu.Unlock()
	s.mu.Lock()
	e, st := s.cur, s.status
	s.mu.Unlock()
	if e.plain != nil {
		return e, st
	}
	if s.coldFor != build {
		s.coldFor = build
		if e, st, ok := s.fromCache(now); ok {
			return e, st
		}
	}
	if s.warm == nil || now.Sub(s.warmAt) >= time.Second || now.Before(s.warmAt) {
		s.warm, s.warmAt = s.warmingBody(now), now
	}
	return encoded{plain: s.warm}, statusWarming
}

// fromCache builds a snapshot from cached data alone, for a cold start whose
// build is still waiting on upstream (for example after a restart with a warm
// disk cache while upstream hangs): visitors get the stored data, marked
// stale, instead of "warming". It is kept in memory only if no build has
// finished meanwhile; the running build replaces it when it ends.
func (s *Service) fromCache(now time.Time) (encoded, string, bool) {
	cp, ok := s.prov.(cachedProvider)
	if !ok {
		return encoded{}, "", false
	}
	snap := Build(cp.cached(now), now)
	if snap.Status == "unavailable" {
		return encoded{}, "", false
	}
	body, err := json.Marshal(snap)
	if err != nil { // cannot happen with these types
		return encoded{}, "", false
	}
	enc := encode(body, weatherTag(body, now))
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur.plain == nil {
		s.cur, s.status, s.built = enc, snap.Status, now
	}
	return s.cur, s.status, true
}

// statusWarming marks the cold-start answer (never stored as a snapshot).
const statusWarming = "warming"

// Handler serves the snapshot with CDN-friendly caching headers.
func (s *Service) Handler(c *gin.Context) {
	if s.states != nil {
		st, ok := s.states[c.DefaultQuery("state", "clear")]
		if !ok {
			c.AbortWithStatus(http.StatusBadRequest)
			return
		}
		s = st
	}
	enc, status := s.current(c.Request.Context())
	if enc.plain == nil {
		c.AbortWithStatus(http.StatusServiceUnavailable)
		return
	}
	h := c.Writer.Header()
	if status == statusWarming {
		// Not data: neither browsers nor the CDN may keep it. Small, sent plain.
		h.Set("Cache-Control", "no-store")
		c.Data(http.StatusOK, "application/json; charset=utf-8", enc.plain)
		return
	}
	if status == "unavailable" {
		h.Set("Cache-Control", "public, max-age=30, s-maxage=60")
	} else {
		// Browsers keep it a minute, CloudFront four; both may serve a
		// slightly old copy while revalidating, or on our errors.
		h.Set("Cache-Control", "public, max-age=60, s-maxage=240, stale-while-revalidate=300, stale-if-error=3600")
	}
	enc.write(c, "application/json; charset=utf-8")
}

var errFixture = errors.New("weather: unknown fixture")
