package weather

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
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

type liveProvider struct{ c *upstream.Client }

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

type offProvider struct{}

func (offProvider) gather(context.Context, time.Time) Inputs { return Inputs{} }

// Service serves /api/weather. The snapshot is rebuilt at most every
// snapshotTTL, by one request at a time; everyone else gets the cached
// bytes. It does not use gin-contrib/cache (see card f45d9838).
type Service struct {
	prov provider
	now  func() time.Time
	Mode string
	// fixtures mode (e2e): one service per recorded state, chosen by the
	// allow-listed ?state= query; nil in every other mode
	states map[string]*Service

	mu       sync.Mutex
	body     []byte
	etag     string
	status   string
	built    time.Time
	building chan struct{}
}

func newService(p provider, mode string) *Service {
	return &Service{prov: p, now: time.Now, Mode: mode}
}

// FromEnv builds the service from the environment:
//
//	WEATHER=live (default) | off | fixture:<clear|rain|overcast|unavailable>
//	        | fixtures (e2e: ?state=<one of those> picks it per request)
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
		for _, name := range []string{"clear", "rain", "overcast", "unavailable"} {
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
		dir := os.Getenv("WEATHER_CACHE_DIR")
		if dir == "" {
			if fi, err := os.Stat("/config"); err == nil && fi.IsDir() {
				dir = "/config/upstream-cache"
			}
		}
		c := upstream.NewClient(userAgent, dir)
		log.WithFields(log.Fields{"mode": mode, "persistent": dir != ""}).Info("weather")
		return newService(liveProvider{c: c}, mode)
	default:
		return newService(offProvider{}, "off")
	}
}

// buildTimeout bounds a cold rebuild (radar objects are about 1 MB).
const buildTimeout = 25 * time.Second

func (s *Service) snapshot(ctx context.Context) ([]byte, string, string) {
	for {
		s.mu.Lock()
		now := s.now()
		if s.body != nil && now.Sub(s.built) < snapshotTTL {
			b, e, st := s.body, s.etag, s.status
			s.mu.Unlock()
			return b, e, st
		}
		if s.building != nil {
			wait := s.building
			// Serve the previous snapshot while one request rebuilds.
			if s.body != nil {
				b, e, st := s.body, s.etag, s.status
				s.mu.Unlock()
				return b, e, st
			}
			s.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return nil, "", ""
			}
		}
		done := make(chan struct{})
		s.building = done
		s.mu.Unlock()

		bctx, cancel := context.WithTimeout(context.Background(), buildTimeout)
		var snap Snapshot
		if f, ok := s.prov.(*fixture); ok {
			// recorded data at its recorded time, never reported as live
			snap = Build(f.gather(bctx, f.recorded), f.recorded)
			snap.Fixture = f.name
			if snap.Status != "unavailable" {
				snap.Status = "fixture"
			}
		} else {
			snap = Build(s.prov.gather(bctx, now), now)
		}
		cancel()
		body, err := json.Marshal(snap)
		if err != nil { // cannot happen with these types
			body = []byte(`{"v":1,"status":"unavailable"}`)
		}
		sum := sha256.Sum256(body)

		s.mu.Lock()
		s.body, s.etag, s.status, s.built = body, `"w`+hex.EncodeToString(sum[:8])+`"`, snap.Status, now
		s.building = nil
		close(done)
		s.mu.Unlock()
	}
}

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
	body, etag, status := s.snapshot(c.Request.Context())
	if body == nil {
		c.AbortWithStatus(http.StatusServiceUnavailable)
		return
	}
	h := c.Writer.Header()
	if status == "unavailable" {
		h.Set("Cache-Control", "public, max-age=30, s-maxage=60")
	} else {
		// Browsers keep it a minute, CloudFront four; both may serve a
		// slightly old copy while revalidating, or on our errors.
		h.Set("Cache-Control", "public, max-age=60, s-maxage=240, stale-while-revalidate=300, stale-if-error=3600")
	}
	h.Set("ETag", etag)
	h.Set("Vary", "Accept-Encoding")
	if match := c.GetHeader("If-None-Match"); match != "" && strings.Contains(match, etag) {
		c.Status(http.StatusNotModified)
		return
	}
	c.Data(http.StatusOK, "application/json; charset=utf-8", body)
}

var errFixture = errors.New("weather: unknown fixture")
