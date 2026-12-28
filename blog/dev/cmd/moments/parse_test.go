package main

import (
	"math"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather"
	"github.com/etzelm/blog-in-golang/src/weather/aurora"
	"github.com/etzelm/blog-in-golang/src/weather/smoke"
)

func TestParseASOS(t *testing.T) {
	b, err := os.ReadFile("testdata/synthetic/asos-BDN.csv")
	if err != nil {
		t.Fatal(err)
	}
	os, err := parseASOS(b, "BDN")
	if err != nil {
		t.Fatal(err)
	}
	o := os[len(os)-1]
	if o.Station != "KBDN" || !o.Time.Equal(time.Date(2026, 12, 21, 23, 55, 0, 0, time.UTC)) || *o.TempC != 1 || *o.VisM != 402 || *o.WindKmh != 0 || o.GustKmh != nil {
		t.Errorf("%+v", o)
	}
	if len(o.Clouds) != 1 || o.Clouds[0].Amount != "VV" || *o.Clouds[0].BaseM != 61 || !o.CloudsRep || o.Present[0].Weather != "fog" {
		t.Errorf("%+v", o)
	}
	head := strings.SplitN(string(b), "\n", 2)[0]
	good := "BDN,2024-05-11 00:55,50,M,M,5.00,M,10.00,M,M,M,M,M,M,M,M,M"
	os, err = parseASOS([]byte(head+"\n"+good+"\n"+strings.Replace(good, "50", "51", 1)+"\n"), "BDN")
	if err != nil || len(os) != 1 || *os[0].TempC != 10.6 || os[0].CloudsRep || os[0].WindDir != nil {
		t.Errorf("%+v, %v", os, err)
	}
	for _, bad := range []string{
		"", "ERROR: no such station", strings.Replace(head, "vsby", "x", 1),
		head + "\n" + strings.Replace(good, "BDN", "RDM", 1),
		head + "\n" + strings.Replace(good, "00:55", "25:55", 1),
		head + "\n" + strings.Replace(good, "50", "500", 1),
		head + "\n" + strings.Replace(good, "50", "NaN", 1),
		head + "\n" + strings.Replace(good, "50", "", 1),
		head + "\n" + strings.Replace(good, "10.00,M", "10.00,XYZ", 1),
		head + "\n" + good[:len(good)-1] + "fog",
		head + "\n" + good + ",1",
		head + "\n" + good + "\n" + strings.Replace(good, "00:55", "00:35", 1),
	} {
		if _, err := parseASOS([]byte(bad), "BDN"); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestParseGHCNh(t *testing.T) {
	head := "STATION|DATE|temperature|temperature_Quality_Code|dew_point_temperature|wind_direction|wind_speed|wind_gust|wind_gust_Quality_Code|visibility|pres_wx_AU1|pres_wx_AU2|pres_wx_AU3|sky_cover_layer_1|sky_cover_layer_2|sky_cover_baseht_layer_1|sky_cover_baseht_layer_2|sky_cover_baseht_layer_1_Quality_Code"
	row := "X|2026-12-20T18:55:00|1.0|1|1.0|999|2.57|30|3|0.402|FG:2|||FEW:02|OVC:08|61|122|"
	at := func(old, new string) string { return strings.Replace(row, old, new, 1) }
	os, err := parseGHCNh([]byte(head+"\n"+
		at("18:55", "18:15")+"\n"+
		strings.Replace(at("18:55", "18:35"), "0.402|FG:2", "|", 1)+"\n"+ // the sensor was out
		at("0.402", "6.437")+"\n"+ // fog with sight for 4 miles
		at("18:55", "19:15")+"\n"+
		strings.Replace(at("18:55", "19:15"), "1.0|1|", "2.0|1|", 1)+"\n"+ // corrected
		strings.Replace(at("18:55", "19:35"), "FEW:02|OVC:08", "|", 1)+"\n"), "BDN")
	if err != nil || len(os) != 4 {
		t.Fatalf("%d reports, %v", len(os), err)
	}
	o := os[0]
	if o.Station != "KBDN" || !o.Time.Equal(time.Date(2026, 12, 20, 18, 15, 0, 0, time.UTC)) || *o.TempC != 1 || *o.WindKmh != 9.3 || o.WindDir != nil || o.GustKmh != nil || *o.VisM != 402 {
		t.Errorf("%+v", o)
	}
	if !o.CloudsRep || len(o.Clouds) != 2 || o.Clouds[1].Amount != "OVC" || *o.Clouds[1].BaseM != 122 || len(o.Present) != 1 || o.Present[0].Weather != "fog" {
		t.Errorf("%+v", o)
	}
	if os[1].VisM != nil || len(os[1].Present) != 1 {
		t.Errorf("fog with sight for miles: %+v", os[1])
	}
	if *os[2].TempC != 2 || os[3].CloudsRep {
		t.Errorf("%+v, %+v", os[2], os[3])
	}
	for _, bad := range []string{
		"", strings.Replace(head, "|visibility", "|x", 1) + "\n" + row,
		head + "\n" + row + "|1", head + "\n" + at("18:55", "25:55"), head + "\n" + at("|1.0|1|", "|100|1|"),
		head + "\n" + at("0.402", "NaN"), head + "\n" + at("FG:2", "XYZ:1"), head + "\n" + row + "\n" + at("18:55", "18:35"),
		head + strings.Repeat("\n"+row, ghcnhMax+1),
	} {
		if _, err := parseGHCNh([]byte(bad), "BDN"); err == nil {
			t.Errorf("accepted %.300q", bad)
		}
	}
}

func TestPresent(t *testing.T) {
	for code, want := range map[string]string{
		"-RA": "light rain", "+SN": "heavy snow", "FZFG": " fog", "BR": " fog_mist", "-FZDZ": "light freezing_drizzle", "BLSN": " blowing_snow",
		"TSRA": " thunderstorms, rain", "RASN": " rain, snow", "VCSH": "", "VCFG": "", "HZ": " haze", "UP": " unknown",
	} {
		ps, err := present(code)
		var got []string
		in := ""
		for _, p := range ps {
			got, in = append(got, p.Weather), p.Intensity
		}
		s := strings.Join(got, ", ")
		if s != "" {
			s = in + " " + s
		}
		if err != nil || s != want {
			t.Errorf("%s: %q, want %q (%v)", code, s, want, err)
		}
	}
	for _, bad := range []string{"", "-", "XX", "RAX", "ra"} {
		if _, err := present(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestAuroraRule(t *testing.T) {
	// Bend stands at about 50 degrees magnetic latitude
	if m := magLat(44.0582, bendLon); math.Abs(m-50) > 1 {
		t.Errorf("Bend at %.1f", m)
	}
	if edgeMag(0) != 66 || edgeMag(9) != 48 {
		t.Error("NOAA's two ends")
	}
	if lat := edgeLat(7); math.Abs(magLat(lat, bendLon)-52) > 0.01 || lat < 45 || lat > 47 {
		t.Errorf("Kp 7 at %.2f", lat)
	}
	if edgeLat(9) != aurora.MinLat || edgeLat(0) != aurora.MaxLat {
		t.Error("held inside the view")
	}
	// without the hold: past Bend in a great storm, as at 48 degrees magnetic
	if lat := ovalEdge(9); math.Abs(magLat(lat, bendLon)-48) > 0.01 || lat < 41 || lat > 43 || ovalEdge(7) != edgeLat(7) {
		t.Errorf("Kp 9 at %.2f", lat)
	}
	at := time.Date(2024, 5, 11, 1, 0, 0, 0, time.UTC)
	for kp, want := range map[float64][2]int{9: {60, 44}, 8.33: {46, 44}, 7: {17, 47}} {
		if p, edge, ok := ovalFromKp(kp, at).View(); !ok || p != want[0] || edge != want[1] {
			t.Errorf("Kp %v: %d %% from %d N, %v", kp, p, edge, ok)
		}
	}
}

func TestClip(t *testing.T) {
	keep := weather.SmokeKeep()
	big := [][2]float64{{-140, 30}, {-90, 30}, {-90, 55}, {-140, 55}}
	small := [][2]float64{{-121.6, 43.9}, {-121, 43.9}, {-121, 44.3}}
	in := func(r [][2]float64, lat, lon float64) bool {
		p := smoke.Polygon{Outer: r}
		return p.Contains(lat, lon)
	}
	if c := clip(big, keep); len(c) != 4 || !in(c, 44, -121.3) || in(c, 47, -121.3) {
		t.Errorf("%v", c)
	}
	if c := clip(small, keep); len(c) != 3 || !in(c, 43.95, -121.1) || in(c, 44.25, -121.5) {
		t.Errorf("%v", c)
	}
	if c := clip([][2]float64{{-90, 30}, {-80, 30}, {-80, 40}}, keep); len(c) != 0 {
		t.Errorf("%v", c)
	}
}

func TestTexts(t *testing.T) {
	for deg, want := range map[float64]string{0: "north", 360: "north", 100: "east", 225: "southwest", 337: "northwest"} {
		if compass(deg) != want {
			t.Errorf("%v: %s", deg, compass(deg))
		}
	}
	if trim(0.25) != "0.25" || trim(7) != "7" || trim(2.5) != "2.5" {
		t.Error("miles")
	}
	base := 61.0
	for want, cs := range map[string][]weather.CloudLayer{
		"no cloud below 12,000 feet, which is as high as it can see": {{Amount: "CLR"}},
		"a few clouds": {{Amount: "FEW"}},
		"an overcast sky with the lowest cloud at 200 feet above the ground": {{Amount: "FEW", BaseM: &base}, {Amount: "OVC"}},
	} {
		if got := skyText(&weather.Obs{Clouds: cs}); got != want {
			t.Errorf("%q", got)
		}
	}
}
