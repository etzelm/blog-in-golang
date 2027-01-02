package weather

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/flow"
)

// waterRT answers the water sources from the recorded fixtures.
type waterRT struct {
	mu    sync.Mutex
	urls  []string
	wrong bool // every OWRD answer is for another station
	bad   bool // every answer is junk
}

func (r *waterRT) RoundTrip(req *http.Request) (*http.Response, error) {
	r.mu.Lock()
	r.urls = append(r.urls, req.URL.String())
	r.mu.Unlock()
	var name string
	switch req.URL.Host {
	case hostOWRD:
		id := req.URL.Query().Get("station_nbr")
		if r.wrong {
			id = "14064500"
		}
		name = "owrd-" + id + ".tsv"
	case hostUSGS:
		name = "usgs-flow-20261227.json"
	case hostAWDB:
		name = "snotel-tavg-20261225.json"
	}
	b, err := fixtureFS.ReadFile("fixtures/" + name)
	if err != nil || r.bad {
		b = []byte("<html>no</html>")
	}
	return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(b))), Request: req}, nil
}

// every gauge but Clear Lake, which sent nothing in the recorded half hour
const recorded = 10

var waterNow = time.Date(2026, 12, 27, 0, 47, 0, 0, time.UTC)

func gatherW(t *testing.T, rt *waterRT, flowOn, ice bool) Inputs {
	t.Helper()
	p := liveProvider{c: upstream.NewClientWith(smokeUA, "", rt, func() time.Time { return waterNow }), flow: flowOn, ice: ice}
	in := Inputs{Stale: map[string]bool{}}
	p.gatherWater(context.Background(), waterNow, &in)
	return in
}

func TestGatherWater(t *testing.T) {
	rt := &waterRT{}
	in := gatherW(t, rt, true, true)
	if len(in.Flow) != recorded || in.Temps == nil || len(in.Temps.C) != 86 {
		t.Fatalf("flow %d temps %+v", len(in.Flow), in.Temps)
	}
	// 8 OWRD gauges, one USGS call, one temperature call; nothing more
	if len(rt.urls) != 10 {
		t.Errorf("%d calls: %v", len(rt.urls), rt.urls)
	}
	for _, u := range rt.urls {
		if strings.Contains(u, hostAWDB) && !(strings.Contains(u, "beginDate=2026-10-01") && strings.Contains(u, "endDate=2026-12-25")) {
			t.Error(u)
		}
		if strings.Contains(u, hostOWRD) && !strings.Contains(u, "start_date=12/24/2026&end_date=12/27/2026") {
			t.Error(u)
		}
		if strings.Contains(u, hostUSGS) && !strings.Contains(u, "USGS-14091500,USGS-14158500,USGS-14158850") {
			t.Error(u)
		}
	}

	off := &waterRT{}
	if in := gatherW(t, off, false, false); len(off.urls) != 0 || in.Flow != nil || in.Temps != nil {
		t.Errorf("switched off: %v", off.urls)
	}
	// an answer for another station is not used for the one asked
	if in := gatherW(t, &waterRT{wrong: true}, true, false); len(in.Flow) != 3 {
		t.Errorf("wrong station: %d", len(in.Flow))
	}
	if in := gatherW(t, &waterRT{bad: true}, true, true); len(in.Flow) != 0 || in.Temps != nil {
		t.Errorf("junk: %+v", in)
	}
}

func TestFlowFrom(t *testing.T) {
	in := gatherW(t, &waterRT{}, true, false)
	out := flowFrom(in, waterNow)
	if out == nil || len(out.Gauges) != recorded || out.Credit == "" {
		t.Fatalf("%+v", out)
	}
	b := out.Gauges[1]
	if b.ID != "14064500" || b.CFS != 464 || b.Median != 555 || b.Pct != 16 || b.River != "Deschutes River" || b.Agency != flow.OWRD {
		t.Errorf("Benham Falls %+v", b)
	}
	// too old or from the future: left out
	if flowFrom(in, waterNow.Add(24*time.Hour)) != nil || flowFrom(in, waterNow.Add(-24*time.Hour)) != nil || flowFrom(Inputs{}, waterNow) != nil {
		t.Error("age bounds")
	}
}

func TestLakeTempFrom(t *testing.T) {
	in := gatherW(t, &waterRT{}, false, true)
	out := lakeTempFrom(in, waterNow)
	if out == nil || out.From != "2026-10-01" || out.RefM != 1500 || out.N != 9 || out.Credit == "" || len(out.Depths) != len(flow.Depths) || out.Depths["Paulina Lake 1932"] != 49.7 {
		t.Fatalf("%+v", out)
	}
	for _, at := range []time.Time{
		waterNow.Add(10 * 24 * time.Hour),  // the record stops too long ago
		waterNow.Add(-10 * 24 * time.Hour), // the record ends after today
		waterNow.AddDate(1, 0, 0),          // another season
	} {
		if lakeTempFrom(in, at) != nil {
			t.Error(at)
		}
	}
	if lakeTempFrom(Inputs{}, waterNow) != nil || lakeTempFrom(Inputs{Temps: &flow.Series{From: "x"}}, waterNow) != nil {
		t.Error("empty")
	}
}

func TestWaterFixtures(t *testing.T) {
	build := func(name string) Snapshot {
		p, err := fixtureProvider(name)
		if err != nil {
			t.Fatal(err)
		}
		_, at := p.(recordedProvider).recorded()
		return Build(p.gather(context.Background(), at), at)
	}
	open, frozen, clear := build("water-open"), build("water-frozen"), build("clear")
	if clear.Flow != nil || clear.LakeTemp != nil {
		t.Error("clear carries water")
	}
	if open.Flow == nil || len(open.Flow.Gauges) != recorded || open.LakeTemp == nil || frozen.Flow == nil || frozen.LakeTemp == nil {
		t.Fatalf("water states: %+v %+v", open.Flow, frozen.Flow)
	}
	if o, f := open.Flow.Gauges[1], frozen.Flow.Gauges[1]; f.CFS != o.CFS*frozenFlow || f.Pct <= o.Pct {
		t.Errorf("flows %+v %+v", o, f)
	}
	i := len(open.LakeTemp.C) - 1
	if d := *open.LakeTemp.C[i] - *frozen.LakeTemp.C[i]; d < 9.99 || d > 10.01 {
		t.Errorf("cold %v", d)
	}
	b, err := json.Marshal(frozen)
	if err != nil || len(b) > 64<<10 {
		t.Errorf("snapshot %d bytes %v", len(b), err)
	}
}
