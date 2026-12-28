package aurora

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func read(t testing.TB, name string) []byte {
	b, err := os.ReadFile("../fixtures/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// grid is a full view filled with one value per latitude.
func grid(prob func(lat int) float64, skip int) []byte {
	cs := [][]float64{{100, 50, 90}} // outside the view: ignored
	for lon := lonWest; lon <= lonEast; lon++ {
		for lat := MinLat; lat <= MaxLat; lat++ {
			cs = append(cs, []float64{float64(lon), float64(lat), prob(lat)})
		}
	}
	b, _ := json.Marshal(map[string]any{"Observation Time": "2026-12-28T05:02:00Z", "Forecast Time": "2026-12-28T06:06:00Z", "coordinates": cs[:len(cs)-skip]})
	return b
}

func TestParseKpRecordedStorm(t *testing.T) {
	rows, err := ParseKp(read(t, "kp-20240511.json"))
	if err != nil {
		t.Fatal(err)
	}
	// GFZ: Kp 8.333 for 06:00 to 09:00 UTC on 2024-05-11
	for _, at := range []time.Time{time.Date(2024, 5, 11, 6, 0, 0, 0, time.UTC), time.Date(2024, 5, 11, 8, 59, 59, 0, time.UTC)} {
		if r, ok := At(rows, at); !ok || r.Kp != 8.33 || r.Kp < MinKp {
			t.Fatalf("%v: %+v %v", at, r, ok)
		}
	}
	if _, ok := At(rows, time.Date(2024, 5, 9, 0, 0, 0, 0, time.UTC)); ok {
		t.Fatal("a moment with no window")
	}
}

func TestParseKpRejects(t *testing.T) {
	ok := `{"time_tag":"2026-12-21T00:00:00","kp":7,"observed":"estimated"}`
	if _, err := ParseKp([]byte("[" + ok + "]")); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{``, `{}`, `[]`, `null`, `<html>`,
		"[" + strings.Replace(ok, `"kp":7`, `"kp":9.5`, 1) + "]",
		"[" + strings.Replace(ok, `"kp":7`, `"kp":-1`, 1) + "]",
		"[" + strings.Replace(ok, `"kp":7`, `"kp":null`, 1) + "]",
		"[" + strings.Replace(ok, `estimated`, `guess`, 1) + "]",
		"[" + strings.Replace(ok, `2026-`, `1800-`, 1) + "]",
		"[" + strings.Replace(ok, `T00:00:00`, ``, 1) + "]",
		"[" + strings.Repeat(ok+",", 500) + ok + "]",
	} {
		if r, err := ParseKp([]byte(bad)); err == nil {
			t.Errorf("accepted %.60q: %+v", bad, r)
		}
	}
}

func TestViewLine(t *testing.T) {
	// quiet: a little at the very edge is below the floor
	o, err := ParseOvation(grid(func(lat int) float64 { return float64(lat - MinLat) }, 0))
	if err != nil {
		t.Fatal(err)
	}
	if p, _, ok := o.View(); ok {
		t.Fatalf("quiet grid visible: %d", p)
	}
	o, err = ParseOvation(grid(func(lat int) float64 {
		if lat >= 50 {
			return float64(lat)
		}
		return 0
	}, 0))
	if err != nil {
		t.Fatal(err)
	}
	if p, edge, ok := o.View(); !ok || p != 53 || edge != 50 {
		t.Fatalf("view %d %d %v", p, edge, ok)
	}
}

func TestParseOvationStormFixtureAndRejects(t *testing.T) {
	o, err := ParseOvation(read(t, "ovation-storm.json"))
	if err != nil {
		t.Fatal(err)
	}
	if p, edge, ok := o.View(); !ok || p != 67 || edge != 48 {
		t.Fatalf("view %d %d %v", p, edge, ok)
	}
	zero := func(int) float64 { return 0 }
	good := string(grid(zero, 0))
	for _, bad := range []string{``, `[]`, `{}`,
		string(grid(zero, 1)), // a cell of the view is missing
		string(grid(func(int) float64 { return 101 }, 0)),
		string(grid(func(int) float64 { return -1 }, 0)),
		strings.Replace(good, `[100,50,90]`, `[100,50]`, 1),
		strings.Replace(good, `[100,50,90]`, `[100.5,50,90]`, 1),
		strings.Replace(good, `[100,50,90]`, `[100,91,90]`, 1),
		strings.Replace(good, `2026-12-28T06`, `1800-12-28T06`, 1),
	} {
		if o, err := ParseOvation([]byte(bad)); err == nil {
			t.Errorf("accepted %.80q: %+v", bad, o)
		}
	}
}

func FuzzParseKp(f *testing.F) {
	f.Add(read(f, "kp-20240511.json"))
	f.Add([]byte(`[{"time_tag":"2026-12-21T00:00:00","kp":1e999,"observed":"observed"}]`))
	f.Add([]byte(`null`))
	f.Fuzz(func(t *testing.T, b []byte) {
		rows, err := ParseKp(b)
		if err != nil {
			return
		}
		if len(rows) == 0 || len(rows) > 500 {
			t.Fatalf("rows %d", len(rows))
		}
		for _, r := range rows {
			if !(r.Kp >= 0 && r.Kp <= 9) || r.Start.Year() < 2000 || r.Start.Year() > 2099 {
				t.Fatalf("row %+v", r)
			}
		}
	})
}

func FuzzParseOvation(f *testing.F) {
	f.Add(read(f, "ovation-storm.json"))
	f.Add([]byte(`{"coordinates":[[1,2,3]]}`))
	f.Add([]byte(`null`))
	f.Fuzz(func(t *testing.T, b []byte) {
		o, err := ParseOvation(b)
		if err != nil {
			if o != nil {
				t.Fatal("value and error together")
			}
			return
		}
		if len(o.Prob) != MaxLat-MinLat+1 {
			t.Fatalf("latitudes %d", len(o.Prob))
		}
		p, edge, ok := o.View()
		if ok && (p < MinProb || p > 100 || edge < MinLat || edge > MaxLat) {
			t.Fatalf("view %d %d", p, edge)
		}
	})
}
