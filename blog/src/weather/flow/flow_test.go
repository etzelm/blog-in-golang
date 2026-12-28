package flow

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"
)

const head = "station_nbr\trecord_date\tinstananteous_flow_cfs\tpublished_status\tdownload_date\n"

func TestParseOWRD(t *testing.T) {
	body := head + "14064500\t12-27-2026 19:30\t456   \tRAW\r\n14064500\t12-27-2026 19:15\t471\tRAW\nshort\n" +
		"14064500\t12-27-2026 19:45\t\tRAW\n14064500\t12-27-2026 20:00\t-1\tRAW\n14064500\t12-27-2026 20:15\t9e9\tRAW\n14064500\tsoon\t5\tRAW\n"
	r, ok, err := ParseOWRD([]byte(body))
	want := Reading{"14064500", 456, time.Date(2026, 12, 28, 3, 30, 0, 0, time.UTC)}
	if err != nil || !ok || r != want {
		t.Fatalf("got %+v %v %v", r, ok, err)
	}
	if _, ok, err := ParseOWRD([]byte(head)); ok || err != nil {
		t.Errorf("idle gauge: %v %v", ok, err)
	}
	for _, bad := range []string{"", "<html>error</html>", "station_nbr\trecord_date\tmean_daily_flow_ft\n", head + strings.Repeat("x\n", maxRows+5)} {
		if _, _, err := ParseOWRD([]byte(bad)); err == nil {
			t.Errorf("accepted %.30q", bad)
		}
	}
}

func feature(id, ts, v, unit, q string) string {
	return fmt.Sprintf(`{"properties":{"monitoring_location_id":%q,"time":%q,"value":%q,"unit_of_measure":%q,"qualifier":%s}}`, id, ts, v, unit, q)
}

func TestParseUSGS(t *testing.T) {
	a, u := "2026-12-27T00:00:00+00:00", "ft^3/s"
	body := `{"type":"FeatureCollection","features":[` + strings.Join([]string{
		feature("USGS-14158850", a, "1030", u, "null"),
		feature("USGS-14091500", a, "1230", u, "null"),
		feature("USGS-14091500", "2026-12-26T23:00:00+00:00", "9", u, "null"),
		feature("USGS-14158500", a, "428", u, `["ICE"]`),
		feature("USGS-14158500", a, "428", "m^3/s", "null"),
		feature("USGS-14158500", a, "-999999", u, "null"),
		feature("USGS-14158500", a, "x", u, "null"),
		feature("USGS-14158500", "yesterday", "4", u, "null"),
		feature("USGS-99999999", a, "4", u, "null"),
	}, ",") + `]}`
	rs, err := ParseUSGS([]byte(body))
	if err != nil || len(rs) != 2 || rs[0].ID != "14091500" || rs[0].CFS != 1230 || rs[1].CFS != 1030 {
		t.Fatalf("got %+v %v", rs, err)
	}
	for _, bad := range []string{"", "{}", `{"type":"FeatureCollection","features":[` + strings.Repeat("{},", 64) + "{}]}"} {
		if _, err := ParseUSGS([]byte(bad)); err == nil {
			t.Errorf("accepted %.30q", bad)
		}
	}
}

func TestRank(t *testing.T) {
	m := [5]float64{10, 20, 40, 80, 160}
	for q, want := range map[float64]float64{-1: 0, 0: 0, 5: 5, 10: 10, 15: 17.5, 40: 50, 60: 62.5, 160: 90, 240: 95, 10000: 100} {
		if got := Rank(m, q); math.Abs(got-want) > 1e-9 {
			t.Errorf("Rank(%v) = %v, want %v", q, got, want)
		}
	}
	if Rank([5]float64{}, 0) != 10 || Rank([5]float64{}, 1) != 100 {
		t.Error("a dry month")
	}
}

// every gauge has a range, ascending, in every month
func TestNorms(t *testing.T) {
	seen := map[string]bool{}
	for _, g := range Gauges {
		n, ok := Norms[g.ID]
		if !ok || n.Years < 5 || seen[g.ID] {
			t.Fatalf("%s: %+v", g.ID, n)
		}
		seen[g.ID] = true
		for m, p := range n.Months {
			for i := 1; i < len(p); i++ {
				if p[i] < p[i-1] || p[0] <= 0 {
					t.Errorf("%s month %d: %v", g.ID, m+1, p)
				}
			}
		}
	}
	defer func() {
		if recover() == nil {
			t.Error("a broken table must not load")
		}
	}()
	mustNorms([]byte("{"))
}

func station(triplet, code, unit string, days map[string]any) map[string]any {
	var vs []map[string]any
	for d, v := range days {
		vs = append(vs, map[string]any{"date": d, "value": v})
	}
	return map[string]any{"stationTriplet": triplet, "data": []any{map[string]any{"stationElement": map[string]any{"elementCode": code, "storedUnitCode": unit}, "values": vs}}}
}

func TestParseTemps(t *testing.T) {
	// three sites at 32 F on 1 October, one more on the 3rd
	days := map[string]any{"2026-10-01": 32.0, "2026-10-03": 50.0, "2026-10-02": nil, "2026-10-04": 500.0, "bad": 1.0, "1999-01-01": 1.0}
	ids := []string{"545:OR:SNTL", "815:OR:SNTL", "619:OR:SNTL"}
	var sts []any
	for _, id := range ids {
		sts = append(sts, station(id, "TAVG", "degF", days))
	}
	sts = append(sts, station(ids[0], "TAVG", "degF", days), station("1:XX:SNTL", "TAVG", "degF", days),
		station("526:OR:SNTL", "SNWD", "degF", days), station("552:OR:SNTL", "TAVG", "degC", days),
		station("733:OR:SNTL", "TAVG", "degF", map[string]any{"2026-10-03": 50.0}))
	b, _ := json.Marshal(sts)
	s, err := ParseTemps(b)
	if err != nil || s.From != "2026-10-01" || len(s.C) != 3 || s.RefM != RefM || s.N != 4 {
		t.Fatalf("got %+v %v", s, err)
	}
	// the median of the three sites at 0 C moved to 1,500 m is Irish Taylor
	if s.C[0] == nil || *s.C[0] != 1.2 || s.C[1] != nil || s.C[2] == nil {
		t.Errorf("values %v %v %v", s.C[0], s.C[1], s.C[2])
	}
	old, _ := json.Marshal([]any{station(ids[0], "TAVG", "degF", map[string]any{"2024-10-01": 1.0, "2026-10-01": 1.0})})
	for _, bad := range []string{"", "[]", "[" + strings.Repeat("{},", 64) + "{}]", string(old)} {
		if _, err := ParseTemps([]byte(bad)); err == nil {
			t.Errorf("accepted %.30q", bad)
		}
	}
}

func TestSeasonStart(t *testing.T) {
	for in, want := range map[string]string{"2026-10-01": "2026-10-01", "2026-09-30": "2025-10-01", "2027-03-01": "2026-10-01"} {
		d, _ := time.Parse("2006-01-02", in)
		if got := SeasonStart(d).Format("2006-01-02"); got != want {
			t.Errorf("%s: %s", in, got)
		}
	}
}
