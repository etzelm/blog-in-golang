package weather

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/clouds"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// /api/clouds: the clouds around Bend as a small grid (package clouds), made
// from GOES-18's own cloud products in NOAA's public archive, the airport
// reports /api/weather already has, and NOAA's GFS forecast by altitude. Read
// only by visitors whose device draws volumes, and only on demand. The switch is
// WEATHER_CLOUDS. Terms: DATA-SOURCES.md.

const (
	hostGOES = "noaa-goes18.s3.amazonaws.com"
	hostGFS  = "noaa-gfs-bdp-pds.s3.amazonaws.com"
	urlSky   = "https://" + hostGOES + "/%s"
	// one product, one hour: at most 12 scans, each about 200 bytes of listing
	urlSkyList = "https://" + hostGOES + "/?list-type=2&prefix=%s/%04d/%03d/%02d/OR_%s-M6%s"
	urlGFS     = "https://" + hostGFS + "/%s"
	// a scan is in the archive 3 to 8 minutes after it starts
	skyLag = 10 * time.Minute
	// an older scan is not where the clouds are now (the browser carries it on
	// with the wind for 20 minutes and gives up after 40)
	maxSkyAge = 40 * time.Minute
	skyTTL    = 5 * time.Minute
)

var srcSkyList = &upstream.Source{
	Name: "goes-l2-list", Hosts: []string{hostGOES},
	// the satellite looks every 5 minutes
	MinInterval: 5 * time.Minute, MaxStale: maxSkyAge,
	Timeout: 8 * time.Second, MaxBytes: 256 << 10,
	HourlyCeiling: 14,
	Decode:        decodeSkyList,
}

// skySource reads one product's window by byte range: 4 to 14 requests and 0.2
// to 1.5 MB of files of 0.3 to 65 MB. A scan never changes once posted.
func skySource(name string, p clouds.Product) *upstream.Source {
	return &upstream.Source{
		Name: "goes-l2-" + name, Hosts: []string{hostGOES},
		MinInterval: 5 * time.Minute, MaxStale: maxSkyAge,
		Timeout: 20 * time.Second, MaxBytes: 8 << 20,
		HourlyCeiling: 14 * 20,
		Ranged: func(r *upstream.Ranger) ([]byte, error) {
			w, t, err := clouds.ReadProduct(r, p)
			if err != nil {
				return nil, err
			}
			return w.Pack(t), nil
		},
	}
}

var skySources = func() map[string]*upstream.Source {
	m := map[string]*upstream.Source{}
	for k, p := range clouds.Products {
		m[k] = skySource(k, p)
	}
	return m
}()

// GFS: four cycles a day, steps of three hours. A posted file never changes, so
// each is read once: its index, then 30 ranges, 2.8 MB.
var srcGFSIndex = &upstream.Source{
	Name: "gfs-index", Hosts: []string{hostGFS},
	MinInterval: 30 * time.Minute, MaxStale: 12 * time.Hour,
	Timeout: 8 * time.Second, MaxBytes: 512 << 10,
	HourlyCeiling: 4,
	Decode: func(b []byte) ([]byte, error) {
		if !bytes.Contains(b, []byte(":TMP:700 mb:")) {
			return nil, errors.New("gfs: not an index")
		}
		return b, nil
	},
}

type storedProfiles struct {
	Bend, Upwind *clouds.Profile
}

func gfsSource(idx []byte) *upstream.Source {
	return &upstream.Source{
		Name: "gfs", Hosts: []string{hostGFS},
		MinInterval: 30 * time.Minute, MaxStale: 12 * time.Hour,
		Timeout: 20 * time.Second, MaxBytes: 8 << 20,
		HourlyCeiling: 80,
		Ranged: func(r *upstream.Ranger) ([]byte, error) {
			bend, upwind, err := clouds.ReadProfiles(idx, r.ReadAt)
			if err != nil {
				return nil, err
			}
			return json.Marshal(storedProfiles{bend, upwind})
		},
	}
}

var reSkyKey = regexp.MustCompile(`^ABI-L2-[A-Z0-9]+/\d{4}/\d{3}/\d{2}/OR_ABI-L2-[A-Z0-9]+-M6(?:C\d{2})?_G18_s(\d{13})\d_e\d{14}_c\d{14}\.nc$`)

// decodeSkyList keeps the keys of the hour's scans by their start (to the
// second), oldest first.
func decodeSkyList(body []byte) ([]byte, error) {
	var r listResult
	if err := xml.NewDecoder(bytes.NewReader(body)).Decode(&r); err != nil {
		return nil, fmt.Errorf("s3 list: %w", err)
	}
	out := map[string]string{}
	for _, c := range r.Contents {
		if m := reSkyKey.FindStringSubmatch(c.Key); m != nil {
			out[m[1]] = c.Key
		}
	}
	if len(out) == 0 {
		return nil, errors.New("s3 list: no scans")
	}
	return json.Marshal(out)
}

func skyListURL(p clouds.Product, now time.Time) string {
	u := now.UTC().Add(-skyLag)
	return fmt.Sprintf(urlSkyList, p.Name, u.Year(), u.YearDay(), u.Hour(), p.Name, p.Band)
}

// newestScan is the newest scan start that every listed product has.
func newestScan(lists map[string]map[string]string) (string, bool) {
	best := ""
	for _, l := range lists {
		for s := range l {
			if s <= best {
				continue
			}
			all := true
			for _, o := range lists {
				if _, ok := o[s]; !ok {
					all = false
				}
			}
			if all {
				best = s
			}
		}
		break
	}
	return best, best != ""
}

// skyStations is what the two airports say, as package clouds wants it. A report
// older than two hours says nothing about now.
func skyStations(obs map[string]*Obs, now time.Time) []clouds.Station {
	var out []clouds.Station
	for _, id := range []string{"KBDN", "KRDM"} {
		o := obs[id]
		if o == nil || !o.CloudsRep || now.Sub(o.Time) > 2*time.Hour || o.Time.After(now.Add(maxFuture)) {
			continue
		}
		st := stationByID(id)
		s := clouds.Station{ID: id, Lat: st.Lat, Lon: st.Lon}
		clear := true
		for _, c := range o.Clouds {
			if f := coverFor[c.Amount]; f > 0 && c.BaseM != nil {
				s.Layers = append(s.Layers, clouds.Reported{Cover: f, BaseM: st.ElevM + *c.BaseM})
				clear = false
			}
		}
		if clear {
			s.ClearUpTo = st.ElevM + asosCeilometerM
		}
		out = append(out, s)
	}
	return out
}

// skyInput gathers one grid's inputs through the fetch layer.
func (p liveProvider) skyInput(ctx context.Context, now time.Time) (*clouds.Input, error) {
	alt := clouds.SunAlt(now, 44.06, -121.31)
	var mu sync.Mutex
	var wg sync.WaitGroup
	lists := map[string]map[string]string{}
	keys := []string{}
	for k := range clouds.Products {
		// no reflected light, no optical depth from it
		if (k == "vis" || k == "depth") && alt < 5 {
			continue
		}
		keys = append(keys, k)
	}
	obs := map[string]*Obs{}
	for _, id := range []string{"KBDN", "KRDM"} {
		wg.Go(func() {
			r, err := p.c.Get(ctx, srcObs, strings.ToLower(id), fmt.Sprintf(urlObs, id))
			var o Obs
			if err != nil || json.Unmarshal(r.Body, &o) != nil {
				return
			}
			mu.Lock()
			obs[id] = &o
			mu.Unlock()
		})
	}
	for _, k := range keys {
		wg.Go(func() {
			r, err := p.c.Get(ctx, srcSkyList, k, skyListURL(clouds.Products[k], now))
			var m map[string]string
			if err != nil || json.Unmarshal(r.Body, &m) != nil {
				return
			}
			mu.Lock()
			lists[k] = m
			mu.Unlock()
		})
	}
	var air, upwind *clouds.Profile
	wg.Go(func() {
		a, u, err := p.skyAir(ctx, now)
		if err != nil {
			log.WithField("error", err.Error()).Warn("clouds: forecast")
			return
		}
		mu.Lock()
		air, upwind = a, u
		mu.Unlock()
	})
	wg.Wait()
	if len(lists) < len(keys) || air == nil {
		return nil, errors.New("clouds: a source is missing")
	}
	start, ok := newestScan(lists)
	if !ok {
		return nil, errors.New("clouds: no scan with every product")
	}
	scan := &clouds.Scan{}
	var failed error
	for _, k := range keys {
		wg.Go(func() {
			key := lists[k][start]
			r, err := p.c.GetVersion(ctx, skySources[k], "box", fmt.Sprintf(urlSky, key), key)
			var w *clouds.Raster
			var t time.Time
			if err == nil && r.Version != key {
				// another scan's window: products of two moments don't fit together
				err = errors.New("clouds: only an older scan of " + k)
			}
			if err == nil {
				w, t, err = clouds.Unpack(r.Body)
			}
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				failed = err
				return
			}
			scan.Set(k, w)
			if k == "top" {
				scan.Time = t
			}
		})
	}
	wg.Wait()
	if failed != nil {
		return nil, failed
	}
	if age := now.Sub(scan.Time); age > maxSkyAge || age < -maxFuture {
		return nil, fmt.Errorf("clouds: the scan is %s old", age.Round(time.Minute))
	}
	return &clouds.Input{Scan: scan, Stations: skyStations(obs, now), Air: air, Upwind: upwind, SunAlt: alt}, nil
}

// skyAir is the forecast profile for now, over Bend and west of the crest.
func (p liveProvider) skyAir(ctx context.Context, now time.Time) (bend, upwind *clouds.Profile, err error) {
	cycle, a, b := clouds.GFSAt(now)
	var got [2]storedProfiles
	for i, step := range []int{a, b} {
		key := clouds.GFSKey(cycle, step)
		slot := []string{"before", "after"}[i]
		idx, err := p.c.GetVersion(ctx, srcGFSIndex, slot, fmt.Sprintf(urlGFS, key+".idx"), key)
		if err != nil {
			return nil, nil, err
		}
		// the index goes with the file it was read for
		r, err := p.c.GetVersion(ctx, gfsSource(idx.Body), slot, fmt.Sprintf(urlGFS, idx.Version), idx.Version)
		if err != nil {
			return nil, nil, err
		}
		if err := json.Unmarshal(r.Body, &got[i]); err != nil || !got[i].Bend.Ok() || !got[i].Upwind.Ok() {
			return nil, nil, errors.New("clouds: unusable stored forecast")
		}
	}
	return clouds.Blend(got[0].Bend, got[1].Bend, now), clouds.Blend(got[0].Upwind, got[1].Upwind, now), nil
}

// Sky serves /api/clouds: the last grid from memory at once, one detached
// rebuild at a time when it is older than skyTTL.
type Sky struct {
	make func(ctx context.Context, now time.Time) ([]byte, error)
	now  func() time.Time

	mu       sync.Mutex
	body     []byte
	etag     string
	built    time.Time // of body
	tried    time.Time
	building chan struct{}
}

// Sky is the cloud grid of this service's provider; nil when it has none (not
// live, or WEATHER_CLOUDS=off).
func (s *Service) Sky() *Sky {
	switch p := s.prov.(type) {
	case liveProvider:
		if os.Getenv("WEATHER_CLOUDS") == "off" {
			return nil
		}
		return newSky(p.grid, s.now)
	default:
		return nil
	}
}

func newSky(f func(context.Context, time.Time) ([]byte, error), now func() time.Time) *Sky {
	return &Sky{make: f, now: now}
}

func (p liveProvider) grid(ctx context.Context, now time.Time) ([]byte, error) {
	in, err := p.skyInput(ctx, now)
	if err != nil {
		return nil, err
	}
	return clouds.Compose(*in).Encode(in.Air.Valid)
}

func (s *Sky) build(now time.Time) chan struct{} {
	done := make(chan struct{})
	s.building, s.tried = done, now
	go func() {
		var body []byte
		err := errors.New("clouds: build panicked")
		func() {
			defer func() {
				if r := recover(); r != nil {
					log.WithField("panic", fmt.Sprint(r)).Error("clouds build panicked")
				}
			}()
			ctx, cancel := context.WithTimeout(context.Background(), buildTimeout)
			defer cancel()
			body, err = s.make(ctx, now)
		}()
		if err != nil {
			log.WithField("error", err.Error()).Warn("clouds")
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if err == nil {
			sum := sha256.Sum256(body)
			s.body, s.etag, s.built = body, `"c`+hex.EncodeToString(sum[:8])+`"`, now
		} else if now.Sub(s.built) > maxSkyAge {
			s.body = nil
		}
		s.building = nil
		close(done)
	}()
	return done
}

func (s *Sky) grid(ctx context.Context) ([]byte, string) {
	s.mu.Lock()
	now := s.now()
	if s.building == nil && now.Sub(s.tried) >= skyTTL {
		s.build(now)
	}
	body, etag, wait := s.body, s.etag, s.building
	s.mu.Unlock()
	if body != nil || wait == nil {
		return body, etag
	}
	t := time.NewTimer(answerBudget)
	defer t.Stop()
	select {
	case <-wait:
	case <-t.C:
	case <-ctx.Done():
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.body, s.etag
}

// Handler answers with the grid, or 204 when there is none: the page then keeps
// its flat sheet of cloud.
func (s *Sky) Handler(c *gin.Context) {
	h := c.Writer.Header()
	var body []byte
	etag := ""
	if s != nil {
		body, etag = s.grid(c.Request.Context())
	}
	if body == nil {
		h.Set("Cache-Control", "no-store")
		c.Status(http.StatusNoContent)
		return
	}
	h.Set("Cache-Control", "public, max-age=60, s-maxage=240, stale-while-revalidate=300, stale-if-error=1200")
	h.Set("ETag", etag)
	h.Set("Vary", "Accept-Encoding")
	if match := c.GetHeader("If-None-Match"); match != "" && strings.Contains(match, etag) {
		c.Status(http.StatusNotModified)
		return
	}
	c.Data(http.StatusOK, "application/octet-stream", body)
}
