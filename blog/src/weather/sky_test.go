package weather

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/clouds"
	"github.com/gin-gonic/gin"
)

const skyListing = `<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
<Contents><Key>ABI-L2-CODC/2026/362/22/OR_ABI-L2-CODC-M6_G18_s20263622241182_e20263622243555_c20263622246014.nc</Key></Contents>
<Contents><Key>ABI-L2-CODC/2026/362/22/OR_ABI-L2-CODC-M6_G18_s20263622246182_e20263622248555_c20263622251014.nc</Key></Contents>
<Contents><Key>ABI-L2-CODC/2026/362/22/other.txt</Key></Contents></ListBucketResult>`

func TestSkyList(t *testing.T) {
	b, err := decodeSkyList([]byte(skyListing))
	var m map[string]string
	if err != nil || json.Unmarshal(b, &m) != nil || len(m) != 2 || !strings.Contains(m["2026362224618"], "_s20263622246182_") {
		t.Fatalf("%s %v", b, err)
	}
	for _, bad := range []string{"", "<html>", `<ListBucketResult></ListBucketResult>`} {
		if _, err := decodeSkyList([]byte(bad)); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	// ten minutes into an hour the hour before is still the one with scans
	at := time.Date(2026, 12, 28, 22, 5, 0, 0, time.UTC)
	if u := skyListURL(clouds.Products["ir"], at); !strings.HasSuffix(u, "prefix=ABI-L2-CMIPC/2026/362/21/OR_ABI-L2-CMIPC-M6C13") {
		t.Error(u)
	}
}

func TestNewestScanNeedsEveryProduct(t *testing.T) {
	l := map[string]map[string]string{"a": {"1": "", "2": "", "3": ""}, "b": {"1": "", "2": ""}}
	if s, ok := newestScan(l); s != "2" || !ok {
		t.Error(s, ok)
	}
	l["c"] = map[string]string{"9": ""}
	if s, ok := newestScan(l); ok {
		t.Error("no common scan, got", s)
	}
}

func TestSkyStations(t *testing.T) {
	now := time.Date(2026, 12, 28, 22, 46, 0, 0, time.UTC)
	base := 1981.0
	obs := map[string]*Obs{
		"KBDN": {Time: now.Add(-11 * time.Minute), CloudsRep: true, Clouds: []CloudLayer{{Amount: "OVC", BaseM: &base}}},
		"KRDM": {Time: now, CloudsRep: true, Clouds: []CloudLayer{{Amount: "CLR"}}},
	}
	s := skyStations(obs, now)
	if len(s) != 2 || s[0].Layers[0].BaseM != 3036 || s[0].ClearUpTo != 0 || s[1].ClearUpTo != 938+3658 {
		t.Errorf("%+v", s)
	}
	obs["KBDN"].Time = now.Add(-3 * time.Hour)
	obs["KRDM"].CloudsRep = false
	if s := skyStations(obs, now); len(s) != 0 {
		t.Errorf("old or silent reports were used: %+v", s)
	}
}

func skyGet(s *Sky, match string) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, r := gin.CreateTestContext(w)
	r.GET("/api/clouds", s.Handler)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/clouds", nil)
	if match != "" {
		c.Request.Header.Set("If-None-Match", match)
	}
	r.ServeHTTP(w, c.Request)
	return w
}

func TestSkyHandler(t *testing.T) {
	if w := skyGet(nil, ""); w.Code != http.StatusNoContent || w.Header().Get("Cache-Control") != "no-store" {
		t.Error("switched off:", w.Code)
	}
	now := time.Date(2026, 12, 28, 22, 0, 0, 0, time.UTC)
	calls := 0
	out, fail := []byte("CLD1grid"), error(nil)
	s := newSky(func(context.Context, time.Time) ([]byte, error) {
		calls++
		if out == nil && fail == nil {
			panic("bad data")
		}
		return out, fail
	}, func() time.Time { return now })
	w := skyGet(s, "")
	if w.Code != 200 || w.Body.String() != "CLD1grid" || !strings.Contains(w.Header().Get("Cache-Control"), "s-maxage=240") {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := skyGet(s, w.Header().Get("ETag")); w.Code != http.StatusNotModified || calls != 1 {
		t.Error("revalidation:", w.Code, calls)
	}
	wait := func() {
		s.mu.Lock()
		b := s.building
		s.mu.Unlock()
		if b != nil {
			<-b
		}
	}
	// a failing or panicking rebuild keeps the last grid until it is too old
	fail = errors.New("a source is down")
	for _, step := range []struct {
		after time.Duration
		code  int
	}{{6 * time.Minute, 200}, {6 * time.Minute, 200}, {28 * time.Minute, 200}, {time.Minute, 204}} {
		now = now.Add(step.after)
		if w := skyGet(s, ""); w.Code != step.code {
			t.Errorf("after %s: %d, want %d", step.after, w.Code, step.code)
		}
		wait()
		out, fail = nil, nil
	}
}

// body is a grid as Encode writes it, of a scan at t.
func body(t time.Time) []byte {
	h, _ := json.Marshal(clouds.Head{Time: t})
	b := binary.LittleEndian.AppendUint32([]byte("CLD1"), uint32(len(h)))
	return append(append(b, h...), "cells"...)
}

// The first reader after a quiet spell is not sent back in time: the scan's own
// age counts, not the age of the answer.
func TestSkyAfterAQuietSpell(t *testing.T) {
	now := time.Date(2026, 12, 28, 18, 0, 0, 0, time.UTC)
	var hold chan struct{}
	s := newSky(func(_ context.Context, at time.Time) ([]byte, error) {
		if hold != nil {
			<-hold
		}
		return body(at.Add(-8 * time.Minute)), nil
	}, func() time.Time { return now })
	if w := skyGet(s, ""); w.Code != 200 {
		t.Fatal(w.Code)
	}
	// 32 minutes later the scan is 40 minutes old: the last moment it is of use
	hold = make(chan struct{})
	now = now.Add(32 * time.Minute)
	if w := skyGet(s, ""); w.Code != 200 {
		t.Error("a scan of 40 minutes:", w.Code)
	}
	now = now.Add(time.Minute)
	if w := skyGet(s, ""); w.Code != 204 {
		t.Error("a scan of 41 minutes, the next one still on its way:", w.Code)
	}
	close(hold)
	if w := skyGet(s, ""); w.Code != 200 || !scanTime(w.Body.Bytes(), now).Equal(time.Date(2026, 12, 28, 18, 24, 0, 0, time.UTC)) {
		t.Error("the new scan:", w.Code, w.Body.String())
	}
	for _, b := range [][]byte{nil, []byte("CLD1grid"), []byte("CLD1\xff\xff\xff\xffgrid"), body(time.Time{})} {
		if !scanTime(b, now).Equal(now) {
			t.Errorf("%q has a time", b)
		}
	}
}

// One failed request for the forecast must not cost half an hour of clouds.
func TestForecastIsAskedAgainSoon(t *testing.T) {
	now := time.Date(2026, 12, 28, 18, 0, 0, 0, time.UTC)
	calls := 0
	p := liveProvider{c: upstream.NewClientWith("test (test@example.com)", "", rtFunc(func(*http.Request) (*http.Response, error) {
		calls++
		return nil, errors.New("down")
	}), func() time.Time { return now })}
	for i := range 2 {
		if _, _, err := p.skyAir(context.Background(), now); err == nil || calls != i+1 {
			t.Errorf("try %d: %v, %d calls", i+1, err, calls)
		}
		now = now.Add(6 * time.Minute)
	}
	// a rebuild every five minutes finds the scan of those five minutes
	for _, s := range []*upstream.Source{srcSkyList, skySources["top"]} {
		if s.MinInterval >= skyTTL {
			t.Errorf("%s: %s between calls, %s between grids", s.Name, s.MinInterval, skyTTL)
		}
	}
}

// A decoder that panics costs its part, never the server.
func TestDecoderPanicIsAnError(t *testing.T) {
	broken := liveProvider{} // no client: every use panics
	if _, _, err := broken.skyBox(context.Background(), "top", "k"); err == nil {
		t.Error("skyBox")
	}
	if _, _, err := broken.skyAir(context.Background(), time.Now()); err == nil {
		t.Error("skyAir")
	}
	var idx strings.Builder
	for i, v := range []string{"HGT", "TMP", "RH", "UGRD", "VGRD"} {
		for j, l := range []int{1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100} {
			n := j*5 + i
			fmt.Fprintf(&idx, "%d:%d:d=2026122812:%s:%d mb:9 hour fcst:\n", n+1, n*1000, v, l)
		}
	}
	for name, s := range map[string]*upstream.Source{"scan": skySources["top"], "forecast": gfsSource([]byte(idx.String()))} {
		if _, err := s.Ranged(nil); err == nil || !strings.Contains(err.Error(), "panicked") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestSkyOnlyWhenLive(t *testing.T) {
	if s := newService(offProvider{}, "off").Sky(); s != nil {
		t.Error("off")
	}
	lp := liveProvider{c: upstream.NewClientWith("test (test@example.com)", "", rtFunc(func(*http.Request) (*http.Response, error) { return nil, errors.New("down") }), time.Now)}
	s := newService(lp, "live").Sky()
	if s == nil {
		t.Fatal("live has clouds")
	}
	// at night, without the two products that need daylight; the log says which
	if _, err := s.make(context.Background(), time.Date(2026, 12, 31, 4, 5, 0, 0, time.UTC)); err == nil || err.Error() != "clouds: no answer for the forecast, the list of ir, the list of phase, the list of prob, the list of top" {
		t.Error("no source answered:", err)
	}
	t.Setenv("WEATHER_CLOUDS", "off")
	if newService(lp, "live").Sky() != nil {
		t.Error("WEATHER_CLOUDS=off")
	}
}
