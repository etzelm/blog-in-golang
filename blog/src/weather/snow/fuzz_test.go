package snow

import (
	"archive/tar"
	"testing"
	"time"
)

// Fuzz targets for the three parsers. Seeds are small.

func FuzzSnodasTar(f *testing.F) {
	small := []member{
		{"us_ssmv11050lL00T0024TTNATS2026122705DP000.txt.gz", []byte("t")},
		{"us_ssmv11050lL00T0024TTNATS2026122705DP000.dat.gz", junk(700, 1)},
		{depthMember, []byte("depth")},
	}
	tb := buildTar(f, small, tar.FormatGNU)
	f.Add(tb, int64(0))
	f.Add(tb[:700], int64(0))
	f.Add(tb[100:], int64(100))
	f.Add(tb[:512], int64(512*3+1))
	f.Add(make([]byte, 2048), int64(0))
	f.Add([]byte{}, int64(0))
	f.Add(buildTar(f, []member{{"a", nil}, {"b", nil}}, tar.FormatUSTAR), int64(-5))
	f.Fuzz(func(t *testing.T, data []byte, base int64) {
		for _, h := range Scan(data, base) {
			if h.Name == "" || h.Size < 0 || h.Size > maxMember {
				t.Fatalf("bad header %+v", h)
			}
		}
		for _, match := range []func(string) bool{IsDepth, func(string) bool { return true }, func(string) bool { return false }} {
			r := &sliceReader{b: data}
			h, d, err := Find(r, match)
			if r.reads > 2*maxMembers+2 {
				t.Fatalf("%d reads", r.reads)
			}
			if err == nil && (int64(len(d)) != h.Size || h.Name == "") {
				t.Fatalf("header %+v with %d bytes", h, len(d))
			}
		}
	})
}

func FuzzSnodasDepth(f *testing.F) {
	f.Add(gz(nil))
	f.Add(gz([]byte("short")))
	f.Add(gz(make([]byte, GridCols*2)))
	f.Add(gz(make([]byte, GridCols*2*3)))
	f.Add([]byte("not gzip"))
	f.Add([]byte{})
	f.Add(gz(junk(GridCols*2+1, 3))[:20])
	f.Fuzz(func(t *testing.T, data []byte) {
		b, err := DecodeBox(data, time.Time{})
		if err != nil {
			return
		}
		if len(b.MM) != BoxRows*BoxCols {
			t.Fatalf("%d cells", len(b.MM))
		}
		for _, v := range b.MM {
			if v < -1 || v > maxDepthMM {
				t.Fatalf("cell %d out of range", v)
			}
		}
	})
}

func FuzzParseSnotel(f *testing.F) {
	f.Add(arr(stJSON(Sites[0].Triplet, "SNWD", "in", pt{"2026-12-26 16:00", fp(6)}, pt{"2026-12-26 15:00", nil})))
	f.Add(arr(stJSON(Sites[1].Triplet, "SNWD", "in", pt{"2026-12-26 16:00", fp(400)}), stJSON("x", "SNWD", "in")))
	f.Add([]byte(`[]`))
	f.Add([]byte(`null`))
	f.Add([]byte(`[{"stationTriplet":"552:OR:SNTL","data":[{"stationElement":{"elementCode":"SNWD","storedUnitCode":"in"},"values":[{"date":"2026-12-26 16:00","value":1e999}]}]}]`))
	f.Add([]byte(`{`))
	f.Fuzz(func(t *testing.T, body []byte) {
		rs, err := ParseSnotel(body, nowT)
		if err != nil {
			return
		}
		known := map[string]bool{}
		for _, s := range Sites {
			known[s.Triplet] = true
		}
		seen := map[string]bool{}
		for i, r := range rs {
			if !known[r.Triplet] || seen[r.Triplet] {
				t.Fatalf("station %s", r.Triplet)
			}
			seen[r.Triplet] = true
			if r.MM < 0 || r.MM > 10160 {
				t.Fatalf("mm %d", r.MM)
			}
			if nowT.Sub(r.Time) > MaxReadingAge || r.Time.After(nowT.Add(10*time.Minute)) {
				t.Fatalf("time %v", r.Time)
			}
			if i > 0 && rs[i-1].ElevM > r.ElevM {
				t.Fatal("not sorted")
			}
		}
	})
}
