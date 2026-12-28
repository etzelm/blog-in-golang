package weather

import (
	"context"
	"encoding/json"
	"errors"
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
	}{{6 * time.Minute, 200}, {6 * time.Minute, 200}, {40 * time.Minute, 200}, {time.Minute, 204}} {
		now = now.Add(step.after)
		if w := skyGet(s, ""); w.Code != step.code {
			t.Errorf("after %s: %d, want %d", step.after, w.Code, step.code)
		}
		wait()
		out, fail = nil, nil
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
	if _, err := s.make(context.Background(), time.Now()); err == nil {
		t.Error("no source answered, still a grid")
	}
	t.Setenv("WEATHER_CLOUDS", "off")
	if newService(lp, "live").Sky() != nil {
		t.Error("WEATHER_CLOUDS=off")
	}
}
