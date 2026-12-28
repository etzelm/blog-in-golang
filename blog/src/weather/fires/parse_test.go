package fires

import (
	"os"
	"strings"
	"testing"
	"time"
)

func all(float64, float64) bool { return true }

func read(t testing.TB, name string) []byte {
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

const viirsHead = "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight\n"
const modisHead = "latitude,longitude,brightness,scan,track,acq_date,acq_time,satellite,confidence,version,bright_t31,frp,daynight\n"

func TestParseRecordedFiles(t *testing.T) {
	v, err := Parse(read(t, "noaa20-24h.csv"), all)
	if err != nil || len(v) == 0 {
		t.Fatalf("%d %v", len(v), err)
	}
	want := Detection{Lat: 18.98889, Lon: -72.24275, Scan: 0.38, Track: 0.58, Time: time.Date(2026, 12, 26, 5, 57, 0, 0, time.UTC), Nominal: VIIRS, FRP: 1.4}
	if v[0] != want {
		t.Fatalf("%+v", v[0])
	}
	m, err := Parse(read(t, "modis-24h.csv"), all)
	if err != nil || len(m) == 0 || m[0].Nominal != MODIS || m[0].Scan != 1.17 {
		t.Fatalf("%v %v", m, err)
	}
}

func TestParseConfidenceAndPlace(t *testing.T) {
	row := func(lat, conf string) string {
		return lat + ",-121.5,300,0.4,0.4,2024-09-10,7,N," + conf + ",2,280,1,D\n"
	}
	body := viirsHead + row("44", "low") + row("44", "l") + row("44", "n") + row("44", "nominal") + row("44", "h") + row("44", "high") + row("10", "high")
	ds, err := Parse([]byte(body), func(lat, _ float64) bool { return lat > 40 })
	if err != nil || len(ds) != 4 {
		t.Fatalf("%d %v", len(ds), err)
	}
	// a three or four digit time is HHMM; "7" is 00:07
	if got := ds[0].Time; got.Hour() != 0 || got.Minute() != 7 {
		t.Fatal(got)
	}
	m := func(conf string) string { return "44,-121.5,300,1,1,2024-09-10,1836,T," + conf + ",6,280,1,D\n" }
	ds, err = Parse([]byte(modisHead+m("0")+m("29")+m("30")+m("100")), all)
	if err != nil || len(ds) != 2 {
		t.Fatalf("%d %v", len(ds), err)
	}
}

func TestParseHeaderOnlyIsNoFire(t *testing.T) {
	ds, err := Parse([]byte(viirsHead), all)
	if err != nil || ds == nil || len(ds) != 0 {
		t.Fatalf("%v %v", ds, err)
	}
}

func TestParseRejects(t *testing.T) {
	good := "44,-121.5,300,0.4,0.4,2024-09-10,1836,N,nominal,2,280,1,D\n"
	bad := []string{
		"", "<html></html>", "a,b,c\n1,2,3\n",
		"latitude,longitude,scan,track,acq_date,acq_time,confidence\n", // neither sensor
		viirsHead + "1,2\n",
		viirsHead + strings.Replace(good, "44,", "91,", 1),
		viirsHead + strings.Replace(good, "44,", "NaN,", 1),
		viirsHead + strings.Replace(good, "-121.5", "x", 1),
		viirsHead + strings.Replace(good, "0.4,0.4", "0,0.4", 1),
		viirsHead + strings.Replace(good, "0.4,0.4", "0.4,11", 1),
		viirsHead + strings.Replace(good, "1836", "", 1),
		viirsHead + strings.Replace(good, "1836", "-1", 1),
		viirsHead + strings.Replace(good, "1836", "2460", 1),
		viirsHead + strings.Replace(good, "2024-09-10", "1999-09-10", 1),
		viirsHead + strings.Replace(good, "nominal", "maybe", 1),
		modisHead + strings.Replace(good, "nominal", "101", 1),
		viirsHead + good + "\"unterminated",
		viirsHead + strings.Repeat(good, MaxRows+1),
	}
	for i, b := range bad {
		if ds, err := Parse([]byte(b), all); err == nil || ds != nil {
			t.Errorf("case %d accepted (%d)", i, len(ds))
		}
	}
}

func FuzzParseFIRMS(f *testing.F) {
	f.Add(read(f, "noaa20-24h.csv"))
	f.Add(read(f, "modis-24h.csv"))
	f.Add([]byte(viirsHead))
	f.Add([]byte(viirsHead + "1e999,0,0,0,0,x,0,0,0,0,0,0,0\n"))
	f.Add([]byte("latitude,latitude\n"))
	f.Fuzz(func(t *testing.T, b []byte) {
		ds, err := Parse(b, all)
		if err != nil {
			if ds != nil {
				t.Fatal("value and error together")
			}
			return
		}
		for _, d := range ds {
			if !(d.Lat >= -90 && d.Lat <= 90 && d.Lon >= -180 && d.Lon <= 180) || !(d.Scan >= 0.1 && d.Scan <= 10 && d.Track >= 0.1 && d.Track <= 10) || d.Time.Year() < 2000 || d.Time.Year() > 2099 || (d.Nominal != VIIRS && d.Nominal != MODIS) {
				t.Fatalf("%+v", d)
			}
		}
	})
}
