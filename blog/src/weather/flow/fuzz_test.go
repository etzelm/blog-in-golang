package flow

import "testing"

func FuzzParseOWRD(f *testing.F) {
	f.Add([]byte(head + "14064500\t12-27-2026 19:30\t456\tRAW\n"))
	f.Add([]byte("<html>"))
	f.Fuzz(func(t *testing.T, b []byte) {
		r, ok, err := ParseOWRD(b)
		if ok && (err != nil || !goodCFS(r.CFS) || r.Time.IsZero()) {
			t.Fatalf("%+v %v", r, err)
		}
	})
}

func FuzzParseUSGS(f *testing.F) {
	f.Add([]byte(`{"type":"FeatureCollection","features":[` + feature("USGS-14091500", "2026-12-27T00:00:00Z", "1230", "ft^3/s", "null") + `]}`))
	f.Fuzz(func(t *testing.T, b []byte) {
		rs, _ := ParseUSGS(b)
		if len(rs) > len(IDs(USGS)) {
			t.Fatal(len(rs))
		}
		for _, r := range rs {
			if !goodCFS(r.CFS) {
				t.Fatal(r.CFS)
			}
		}
	})
}

func FuzzParseTemps(f *testing.F) {
	f.Add([]byte(`[{"stationTriplet":"545:OR:SNTL","data":[{"stationElement":{"elementCode":"TAVG","storedUnitCode":"degF"},"values":[{"date":"2026-10-01","value":40}]}]}]`))
	f.Fuzz(func(t *testing.T, b []byte) {
		s, err := ParseTemps(b)
		if err != nil {
			return
		}
		if len(s.C) < 1 || len(s.C) > maxDays {
			t.Fatal(len(s.C))
		}
	})
}
