package weather

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Fuzz targets for every parser that takes bytes from upstream. Each one
// must never panic, and when it accepts input the result must be inside the
// documented ranges. Seeds: the trimmed fixtures, untrimmed real answers
// from 2026-12-27 (testdata/samples), and edge cases. For a longer local
// run, or to add the large raw samples (the 200 kB grid), see FUZZING.md:
// WEATHER_FUZZ_SAMPLES points at a directory of extra seed files.

// extraSeeds adds the files of $WEATHER_FUZZ_SAMPLES matching a glob.
func extraSeeds(f *testing.F, glob string) {
	dir := os.Getenv("WEATHER_FUZZ_SAMPLES")
	if dir == "" {
		return
	}
	files, _ := filepath.Glob(filepath.Join(dir, glob))
	for _, p := range files {
		if b, err := os.ReadFile(p); err == nil && len(b) < 4<<20 {
			f.Add(b)
		}
	}
}

func seedFiles(f *testing.F, globs ...string) {
	for _, g := range globs {
		files, _ := filepath.Glob(g)
		for _, p := range files {
			b, err := os.ReadFile(p)
			if err != nil {
				f.Fatal(err)
			}
			f.Add(b)
		}
	}
}

func inRange(v *float64, lo, hi float64) bool {
	return v == nil || (!math.IsNaN(*v) && *v >= lo && *v <= hi)
}

func FuzzParseObs(f *testing.F) {
	seedFiles(f, "fixtures/obs-*.json", "testdata/samples/obs-*.json")
	extraSeeds(f, "obs-*.json")
	f.Add([]byte(`{}`))
	f.Add([]byte(`{"properties":{"station":"https://api.weather.gov/stations/KBDN","timestamp":"2026-12-27T00:35:00+00:00","temperature":{"unitCode":"wmoUnit:degC","value":1e999}}}`))
	f.Add([]byte(`{"properties":{"station":"https://api.weather.gov/stations/KBDN","timestamp":"2026-12-27T00:35:00+00:00","cloudLayers":[{"amount":"OVC","base":{"unitCode":"wmoUnit:m","value":null}}],"presentWeather":[{"intensity":"heavy","weather":"snow"}]}}`))
	f.Add([]byte(`null`))
	f.Add([]byte(`[]`))
	f.Fuzz(func(t *testing.T, b []byte) {
		o, err := parseObs(b)
		if err != nil {
			if o != nil {
				t.Fatal("value and error together")
			}
			return
		}
		if !reStationURL.MatchString("https://api.weather.gov/stations/"+o.Station) || o.Time.IsZero() || !reText.MatchString(o.Text) {
			t.Fatalf("identity fields: %+v", o)
		}
		for _, c := range []struct {
			v      *float64
			lo, hi float64
		}{{o.TempC, -60, 60}, {o.DewC, -80, 40}, {o.WindDir, 0, 360}, {o.WindKmh, 0, 360}, {o.GustKmh, 0, 360}, {o.VisM, 0, 200000}} {
			if !inRange(c.v, c.lo, c.hi) {
				t.Fatalf("value %v outside %v..%v in %+v", *c.v, c.lo, c.hi, o)
			}
		}
		if len(o.Clouds) > 8 || len(o.Present) > 8 {
			t.Fatalf("too many layers: %d %d", len(o.Clouds), len(o.Present))
		}
		for _, c := range o.Clouds {
			if !reAmount.MatchString(c.Amount) || !inRange(c.BaseM, 0, 30000) {
				t.Fatalf("cloud layer %+v", c)
			}
		}
		for _, p := range o.Present {
			if !reWord.MatchString(p.Weather) || (p.Intensity != "" && p.Intensity != "light" && p.Intensity != "heavy") {
				t.Fatalf("present weather %+v", p)
			}
		}
		// the stored form round trips, and building a snapshot from it is safe
		enc, err := decodeObs(b)
		if err != nil {
			t.Fatalf("parseObs accepted what decodeObs refuses: %v", err)
		}
		var back Obs
		if err := json.Unmarshal(enc, &back); err != nil {
			t.Fatal(err)
		}
		now := o.Time.Add(10 * time.Minute)
		s := Build(Inputs{Obs: map[string]*Obs{"KBDN": &back}, ObsStale: map[string]bool{}, Stale: map[string]bool{}}, now)
		if s.Bend != nil {
			if s.Bend.TempF != nil && (*s.Bend.TempF < -76 || *s.Bend.TempF > 140) {
				t.Fatalf("tempF %d", *s.Bend.TempF)
			}
			if s.Bend.WindMph != nil && (*s.Bend.WindMph < 0 || *s.Bend.WindMph > 224) {
				t.Fatalf("windMph %d", *s.Bend.WindMph)
			}
			if s.Bend.VisMi != nil && (*s.Bend.VisMi < 0 || *s.Bend.VisMi > 125) {
				t.Fatalf("visMi %v", *s.Bend.VisMi)
			}
		}
		if _, err := json.Marshal(s); err != nil {
			t.Fatal(err)
		}
	})
}

func FuzzParseGrid(f *testing.F) {
	seedFiles(f, "fixtures/grid-*.json")
	extraSeeds(f, "grid-*.json")
	f.Add([]byte(`{}`))
	f.Add([]byte(`{"properties":{"updateTime":"2026-12-27T00:00:00+00:00","elevation":{"unitCode":"wmoUnit:m","value":1100}}}`))
	f.Add([]byte(`{"properties":{"updateTime":"x"}}`))
	f.Fuzz(func(t *testing.T, b []byte) {
		g, err := parseGrid(b)
		if err != nil {
			if g != nil {
				t.Fatal("value and error together")
			}
			return
		}
		if g.Update.IsZero() || math.IsNaN(g.ElevM) {
			t.Fatalf("grid header %+v", g.Update)
		}
		for name, vals := range g.Layers {
			spec, ok := gridLayers[name]
			if !ok {
				t.Fatalf("unknown layer %q kept", name)
			}
			if len(vals) > 2000 {
				t.Fatalf("%s: %d values", name, len(vals))
			}
			for _, v := range vals {
				if math.IsNaN(v.Value) || v.Value < spec.lo || v.Value > spec.hi {
					t.Fatalf("%s value %v outside %v..%v", name, v.Value, spec.lo, spec.hi)
				}
				if v.To.Before(v.From) {
					t.Fatalf("%s: interval ends before it starts", name)
				}
			}
		}
		for _, w := range g.Weather {
			for _, it := range w.Items {
				if strings.ContainsAny(it, "<>\"'&\n") {
					t.Fatalf("weather word %q", it)
				}
			}
		}
		enc, err := decodeGrid(b)
		if err != nil {
			t.Fatalf("parseGrid accepted what decodeGrid refuses: %v", err)
		}
		var back Grid
		if err := json.Unmarshal(enc, &back); err != nil {
			t.Fatal(err)
		}
		now := g.Update.Add(time.Hour)
		back.At("skyCover", now)
		back.WeatherAt(now)
		s := Build(Inputs{Grid: &back, Obs: map[string]*Obs{}, ObsStale: map[string]bool{}, Stale: map[string]bool{}}, now)
		if s.Forecast != nil && s.Forecast.SkyCover != nil && (*s.Forecast.SkyCover < 0 || *s.Forecast.SkyCover > 100) {
			t.Fatalf("skyCover %v", *s.Forecast.SkyCover)
		}
		if _, err := json.Marshal(s); err != nil {
			t.Fatal(err)
		}
	})
}

func FuzzDecodeS3List(f *testing.F) {
	seedFiles(f, "testdata/s3-list-ral.xml")
	extraSeeds(f, "*.xml")
	f.Add([]byte(`<ListBucketResult><Contents><Key>CONUS/ReflectivityAtLowestAltitude_00.50/20261227/MRMS_ReflectivityAtLowestAltitude_00.50_20261227-010438.grib2.gz</Key></Contents></ListBucketResult>`))
	f.Add([]byte(`<ListBucketResult><Contents><Key>CONUS/PrecipFlag_00.00/20261227/MRMS_ReflectivityAtLowestAltitude_00.50_20261227-010438.grib2.gz</Key></Contents></ListBucketResult>`))
	f.Add([]byte(`<a><b></a>`))
	f.Add([]byte(strings.Repeat("<Contents>", 1000)))
	f.Fuzz(func(t *testing.T, b []byte) {
		out, err := decodeS3List(b)
		if err != nil {
			return
		}
		var le ListEntry
		if err := json.Unmarshal(out, &le); err != nil {
			t.Fatal(err)
		}
		if _, err := objectURL(le.Key); err != nil {
			t.Fatalf("accepted a key the URL builder refuses: %q", le.Key)
		}
		if le.Time.IsZero() || le.Time.Year() < 2000 || le.Time.Year() > 2099 {
			t.Fatalf("time %v", le.Time)
		}
		if !strings.HasSuffix(le.Key, ".grib2.gz") || strings.Contains(le.Key, "..") {
			t.Fatalf("key %q", le.Key)
		}
	})
}

func FuzzParseValidTime(f *testing.F) {
	for _, s := range []string{"2026-12-27T00:00:00+00:00/PT1H", "2026-12-27T00:00:00+00:00/P1DT6H", "2026-12-27T00:00:00Z/PT30M", "/", "x/y", "2026-12-27T00:00:00Z/P", "2026-12-27T00:00:00Z/PT", "2026-12-27T00:00:00Z/P99DT999H999M"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, s string) {
		from, to, err := parseValidTime(s)
		if err != nil {
			return
		}
		if to.Before(from) || to.Sub(from) > 100*24*time.Hour+1000*time.Hour+1000*time.Minute {
			t.Fatalf("%q -> %s .. %s", s, from, to)
		}
	})
}

// FuzzDecodeMRMS feeds gzipped bytes through the whole radar path (gzip,
// GRIB2, PNG, box cut, cell encoding).
func FuzzDecodeMRMS(f *testing.F) {
	seedFiles(f, "grib2/testdata/*.grib2.gz")
	extraSeeds(f, "*.grib2.gz")
	f.Add([]byte{})
	f.Add([]byte{0x1f, 0x8b, 0x08})
	f.Fuzz(func(t *testing.T, b []byte) {
		for _, prod := range []string{productRAL, productPF} {
			g, err := decodeMRMS(b, prod)
			if err != nil {
				continue
			}
			if g.Rows != BoxRows || g.Cols != BoxCols || len(g.Cells) != BoxRows*BoxCols {
				t.Fatalf("shape %dx%d with %d cells", g.Rows, g.Cols, len(g.Cells))
			}
			for _, c := range g.Cells {
				if prod == productRAL && c > 200 && c != CellNoCoverage && c != CellMissing {
					t.Fatalf("reflectivity cell %d", c)
				}
				if prod == productPF && c > KindHail && c != CellNoCoverage && c != CellMissing {
					t.Fatalf("precip kind cell %d", c)
				}
			}
		}
	})
}
