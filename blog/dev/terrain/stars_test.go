package terrain

import (
	"bytes"
	"compress/gzip"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func sampleStars(t *testing.T) []Star {
	t.Helper()
	f, err := os.Open("testdata/bsc5p_sample.tdat")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	s, err := ParseBSC5(f)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func byHR(s []Star, hr int) (Star, bool) {
	for _, x := range s {
		if x.HR == hr {
			return x, true
		}
	}
	return Star{}, false
}

func TestParseSample(t *testing.T) {
	s := sampleStars(t)
	// nine rows: HR 92 and HR 95 are not stars and are dropped
	if len(s) != 7 {
		t.Fatalf("got %d stars, want 7", len(s))
	}
	if _, ok := byHR(s, 92); ok {
		t.Error("HR 92 (not a star) was kept")
	}
	if x, _ := byHR(s, 5606); x.HasB {
		t.Error("HR 5606 has no B-V in the catalogue")
	}
}

// Named stars against published J2000 positions and V magnitudes (SIMBAD,
// Hipparcos based; the catalogue agrees to a few arcseconds). Tolerances are
// 0.02 degrees in position and 0.05 in magnitude.
func TestNamedStars(t *testing.T) {
	s := sampleStars(t)
	want := []struct {
		hr      int
		name    string
		ra, dec float64 // degrees
		v       float64
		bv      float64
	}{
		{2491, "Sirius", 101.2871, -16.7161, -1.46, 0.00},
		{7001, "Vega", 279.2347, 38.7837, 0.03, 0.00},
		{424, "Polaris", 37.9546, 89.2641, 1.98, 0.60},
		{2061, "Betelgeuse", 88.7929, 7.4071, 0.50, 1.85}, // variable: 0.50 is the catalogue mean
		{1713, "Rigel", 78.6345, -8.2016, 0.12, -0.03},
	}
	for _, w := range want {
		x, ok := byHR(s, w.hr)
		if !ok {
			t.Fatalf("%s (HR %d) missing", w.name, w.hr)
		}
		if math.Abs(x.RA-w.ra) > 0.02 || math.Abs(x.Dec-w.dec) > 0.02 {
			t.Errorf("%s: ra %.4f dec %.4f, want %.4f %.4f", w.name, x.RA, x.Dec, w.ra, w.dec)
		}
		if math.Abs(x.V-w.v) > 0.05 {
			t.Errorf("%s: V %.2f, want %.2f", w.name, x.V, w.v)
		}
		if math.Abs(x.BV-w.bv) > 0.1 {
			t.Errorf("%s: B-V %.2f, want %.2f", w.name, x.BV, w.bv)
		}
	}
}

func TestEncodeRoundTrip(t *testing.T) {
	s := sampleStars(t)
	b, err := EncodeStars(s, 6.0)
	if err != nil {
		t.Fatal(err)
	}
	if string(b[:4]) != "STR1" || b[6] != 60 {
		t.Fatalf("header %q cut %d", b[:4], b[6])
	}
	got, err := DecodeStars(b)
	if err != nil {
		t.Fatal(err)
	}
	// HR 8294 (V above 6) is cut: 6 stars, brightest (Sirius) first
	if len(got) != 6 {
		t.Fatalf("kept %d, want 6", len(got))
	}
	if math.Abs(got[0].V-(-1.46)) > 0.03 || math.Abs(got[0].RA-101.2871) > 0.01 || math.Abs(got[0].Dec-(-16.7161)) > 0.01 {
		t.Errorf("first star %+v is not Sirius", got[0])
	}
	for i := 1; i < len(got); i++ {
		if got[i].V < got[i-1].V-0.03 {
			t.Errorf("not sorted at %d", i)
		}
	}
	for _, g := range got {
		if g.BV < -0.5 || g.BV > 2.1 {
			t.Errorf("B-V %.2f out of range", g.BV)
		}
	}
}

func TestEncodeEdges(t *testing.T) {
	// RA just under 360 rounds to 65536 and must wrap to 0; negative RA wraps
	b, err := EncodeStars([]Star{{HR: 1, RA: 359.9999, Dec: -90, V: 1}, {HR: 2, RA: -10, Dec: 90, V: 1, BV: 9, HasB: true}, {HR: 3, RA: 0, Dec: 0, V: -9}}, 6)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := DecodeStars(b)
	// V -9 clamps to byte 0 and sorts first
	if got[0].V != -2 {
		t.Errorf("clamped V %v", got[0].V)
	}
	if got[1].RA != 0 || got[1].Dec != -90 {
		t.Errorf("wrap: %+v", got[1])
	}
	if math.Abs(got[2].RA-350) > 0.01 || math.Abs(got[2].BV-1.95) > 1e-9 {
		t.Errorf("negative RA / clamped BV: %+v", got[2])
	}
	if _, err := EncodeStars(make([]Star, 70000), 6); err == nil {
		t.Error("too many stars should fail")
	}
}

func TestDecodeErrors(t *testing.T) {
	if _, err := DecodeStars([]byte("nope")); err == nil {
		t.Error("short input")
	}
	b, _ := EncodeStars([]Star{{V: 1}}, 6)
	if _, err := DecodeStars(b[:len(b)-1]); err == nil {
		t.Error("truncated input")
	}
}

func TestParseErrors(t *testing.T) {
	if _, err := ParseBSC5(strings.NewReader("<DATA>\n1|2\n<END>\n")); err == nil {
		t.Error("no column line")
	}
	head := "line[1] = hr ra dec vmag bv_color alt_name\n<DATA>\n"
	for name, row := range map[string]string{
		"short":  "1|2\n",
		"bad ra": "1|x|2|3|4|a\n",
		"bad de": "1|1|x|3|4|a\n",
		"bad v":  "1|1|2|x|4|a\n",
		"bad bv": "1|1|2|3|x|a\n",
	} {
		if _, err := ParseBSC5(strings.NewReader(head + row)); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
	// a row without V (or position) is skipped, not an error; text after <END> is ignored
	s, err := ParseBSC5(strings.NewReader(head + "5|10|20||0.5|a\n6|10|20|3.0|0.5|b\n<END>\n7|1|1|1|1|c\n"))
	if err != nil || len(s) != 1 || s[0].HR != 6 {
		t.Errorf("skip rows: %v %+v", err, s)
	}
	s, _ = ParseBSC5(strings.NewReader(head + "5|10||2|0.5|a\n"))
	if len(s) != 0 {
		t.Error("row without Dec kept")
	}
}

func TestBuildStars(t *testing.T) {
	dir := t.TempDir()
	raw, _ := os.ReadFile("testdata/bsc5p_sample.tdat")
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	zw.Write(raw)
	zw.Close()
	for name, src := range map[string][]byte{"plain.tdat": raw, "z.tdat.gz": gz.Bytes()} {
		in := filepath.Join(dir, name)
		os.WriteFile(in, src, 0o644)
		out := filepath.Join(dir, name+".bin")
		var log bytes.Buffer
		if err := BuildStars(StarsOptions{Src: in, Out: out, Cut: 5.5, Log: &log}); err != nil {
			t.Fatal(err)
		}
		b, _ := os.ReadFile(out)
		s, _ := DecodeStars(b)
		if len(s) < 5 || !strings.Contains(log.String(), "source sha256") {
			t.Errorf("%s: %d stars, log %q", name, len(s), log.String())
		}
	}
	if err := BuildStars(StarsOptions{Src: filepath.Join(dir, "missing"), Out: filepath.Join(dir, "x")}); err == nil {
		t.Error("missing source")
	}
	os.WriteFile(filepath.Join(dir, "bad.gz"), []byte{0x1f, 0x8b, 1, 2, 3}, 0o644)
	if err := BuildStars(StarsOptions{Src: filepath.Join(dir, "bad.gz"), Out: filepath.Join(dir, "x")}); err == nil {
		t.Error("bad gzip")
	}
	os.WriteFile(filepath.Join(dir, "empty.tdat"), []byte("nothing"), 0o644)
	if err := BuildStars(StarsOptions{Src: filepath.Join(dir, "empty.tdat"), Out: filepath.Join(dir, "x")}); err == nil {
		t.Error("no catalogue in file")
	}
	if err := BuildStars(StarsOptions{Src: filepath.Join(dir, "plain.tdat"), Out: filepath.Join(dir, "nodir", "x"), Cut: 6}); err == nil {
		t.Error("unwritable output")
	}
}
