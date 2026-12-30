package main

import (
	"bytes"
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// writeTIFF writes a minimal uncompressed one-strip float32 GeoTIFF.
func writeTIFF(t *testing.T, path string, w, h int, lon, lat, pd float64, f func(lat, lon float64) float64) {
	t.Helper()
	le := binary.LittleEndian
	out := make([]byte, 8, 8+4*w*h+400)
	for j := 0; j < h; j++ {
		for i := 0; i < w; i++ {
			v := float32(f(lat-(float64(j)+0.5)*pd, lon+(float64(i)+0.5)*pd))
			out = le.AppendUint32(out, math.Float32bits(v))
		}
	}
	dbl := func(v ...float64) []byte {
		var b []byte
		for _, x := range v {
			b = le.AppendUint64(b, math.Float64bits(x))
		}
		return b
	}
	scaleOff := len(out)
	out = append(out, dbl(pd, pd, 0)...)
	tieOff := len(out)
	out = append(out, dbl(0, 0, 0, lon, lat, 0)...)
	type ent struct {
		tag, typ uint16
		val      uint32
	}
	ents := []ent{
		{256, 4, uint32(w)}, {257, 4, uint32(h)}, {258, 3, 32}, {259, 3, 1}, {273, 4, 8}, {277, 3, 1},
		{278, 4, uint32(h)}, {279, 4, uint32(4 * w * h)}, {284, 3, 1}, {339, 3, 3},
	}
	ifd := le.AppendUint16(nil, uint16(len(ents)+2))
	put := func(tag, typ uint16, count, val uint32) {
		ifd = le.AppendUint16(ifd, tag)
		ifd = le.AppendUint16(ifd, typ)
		ifd = le.AppendUint32(ifd, count)
		ifd = le.AppendUint32(ifd, val)
	}
	for _, e := range ents {
		put(e.tag, e.typ, 1, e.val)
	}
	put(33550, 12, 3, uint32(scaleOff))
	put(33922, 12, 6, uint32(tieOff))
	ifd = le.AppendUint32(ifd, 0)
	copy(out, "II")
	le.PutUint16(out[2:], 42)
	le.PutUint32(out[4:], uint32(len(out)))
	out = append(out, ifd...)
	if err := os.WriteFile(path, out, 0o644); err != nil {
		t.Fatal(err)
	}
}

const gnisHeader = "feature_id|feature_name|feature_class|state_name|state_numeric|county_name|prim_lat_dec|prim_long_dec\n"

func TestRun(t *testing.T) {
	dir := t.TempDir()
	dem := filepath.Join(dir, "dem.tif")
	// Gentle ramp with a bump so that summits and contours exist; it covers the default box.
	writeTIFF(t, dem, 820, 400, -122.01, 44.26, 0.001, func(lat, lon float64) float64 {
		return 1000 + 800*(lon+122) + 300*math.Exp(-math.Hypot(lat-44.1, lon+121.7)*20)
	})
	var rows strings.Builder
	rows.WriteString(gnisHeader)
	for i, f := range []struct {
		name, class string
		lat, lon    float64
	}{
		{"South Sister", "Summit", 44.10, -121.77}, {"Middle Sister", "Summit", 44.15, -121.78},
		{"North Sister", "Summit", 44.17, -121.77}, {"Broken Top", "Summit", 44.08, -121.70},
		{"Mount Bachelor", "Summit", 43.98, -121.69}, {"Tumalo Mountain", "Summit", 44.005, -121.64},
		{"Pilot Butte", "Summit", 44.06, -121.28}, {"Bend", "Populated Place", 44.058, -121.315},
	} {
		rows.WriteString(strings.Join([]string{string(rune('1' + i)), f.name, f.class, "Oregon", "41", "Deschutes",
			ff(f.lat), ff(f.lon)}, "|") + "\n")
	}
	gnis := filepath.Join(dir, "names.txt")
	os.WriteFile(gnis, []byte(rows.String()), 0o644)

	var stdout, stderr bytes.Buffer
	out := filepath.Join(dir, "out")
	if code := run([]string{"-dem", dem, "-gnis", gnis, "-out", out, "-cell", "300", "-small-cell", "600"}, &stdout, &stderr); code != 0 {
		t.Fatalf("exit %d: %s", code, stderr.String())
	}
	for _, n := range []string{"terrain-main.bin", "terrain-small.bin", "peaks.json", "skyline.json", "skyline.svg", "contours.svg"} {
		if st, err := os.Stat(filepath.Join(out, n)); err != nil || st.Size() == 0 {
			t.Errorf("%s missing or empty", n)
		}
		if !strings.Contains(stdout.String(), n) {
			t.Errorf("%s not in the log", n)
		}
	}
}

func ff(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

func TestRunUsage(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := run(nil, &stdout, &stderr); code != 2 || !strings.Contains(stderr.String(), "required") {
		t.Fatalf("no args: %d %q", code, stderr.String())
	}
	stderr.Reset()
	if code := run([]string{"-nope"}, &stdout, &stderr); code != 2 {
		t.Fatalf("bad flag: %d", code)
	}
	stderr.Reset()
	if code := run([]string{"-dem", "/nonexistent/a.tif", "-gnis", "/nonexistent/n.txt"}, &stdout, &stderr); code != 1 || stderr.Len() == 0 {
		t.Fatalf("missing files: %d %q", code, stderr.String())
	}
}

func TestRunGridFlags(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := run([]string{"-dem", "a", "-gnis", "b", "-grid", "bad"}, &stdout, &stderr); code != 2 {
		t.Fatalf("bad grid: %d", code)
	}
	stderr.Reset()
	if code := run([]string{"-dem", "a", "-gnis", "b", "-lon0", "-121.6"}, &stdout, &stderr); code != 2 || !strings.Contains(stderr.String(), "together") {
		t.Fatalf("lone lon0: %d %q", code, stderr.String())
	}
}

func TestRunMultiGrid(t *testing.T) {
	dir := t.TempDir()
	dem := filepath.Join(dir, "dem.tif")
	f := func(lat, lon float64) float64 {
		return 1000 + 800*(lon+122) + 300*math.Exp(-math.Hypot(lat-44.1, lon+121.7)*20)
	}
	writeTIFF(t, dem, 820, 400, -122.01, 44.26, 0.001, f)
	extra := filepath.Join(dir, "extra.tif")
	writeTIFF(t, extra, 300, 400, -122.31, 44.26, 0.001, f)
	var rows strings.Builder
	rows.WriteString(gnisHeader)
	for i, p := range []struct {
		name, class string
		lat, lon    float64
	}{
		{"South Sister", "Summit", 44.10, -121.77}, {"Middle Sister", "Summit", 44.15, -121.78},
		{"North Sister", "Summit", 44.17, -121.77}, {"Broken Top", "Summit", 44.08, -121.70},
		{"Mount Bachelor", "Summit", 43.98, -121.69}, {"Tumalo Mountain", "Summit", 44.005, -121.64},
		{"Pilot Butte", "Summit", 44.06, -121.28}, {"Bend", "Populated Place", 44.058, -121.315},
	} {
		rows.WriteString(strings.Join([]string{string(rune('1' + i)), p.name, p.class, "Oregon", "41", "Deschutes", ff(p.lat), ff(p.lon)}, "|") + "\n")
	}
	gnis := filepath.Join(dir, "names.txt")
	os.WriteFile(gnis, []byte(rows.String()), 0o644)
	var stdout, stderr bytes.Buffer
	out := filepath.Join(dir, "out")
	args := []string{"-dem", dem, "-grid-dem", extra, "-gnis", gnis, "-out", out, "-cell", "300", "-small-cell", "600",
		"-lon0", "-121.62", "-lat0", "44.07", "-grid", "wide:-122.2,43.95,-121.3,44.2:500", "-grid", "core:-121.8,44.05,-121.6,44.15:100:2"}
	if code := run(args, &stdout, &stderr); code != 0 {
		t.Fatalf("exit %d: %s", code, stderr.String())
	}
	for _, n := range []string{"terrain-wide.bin", "terrain-core.bin"} {
		if st, err := os.Stat(filepath.Join(out, n)); err != nil || st.Size() == 0 {
			t.Errorf("%s missing", n)
		}
	}
	if !strings.Contains(stdout.String(), "step 2 m") {
		t.Errorf("log: %s", stdout.String())
	}
}

func TestRunFineFlags(t *testing.T) {
	dir := t.TempDir()
	f := func(lat, lon float64) float64 {
		return 1000 + 800*(lon+122) + 300*math.Exp(-math.Hypot(lat-44.1, lon+121.7)*20)
	}
	dem, fine := filepath.Join(dir, "USGS_1_n45w122.tif"), filepath.Join(dir, "USGS_13_n45w122.tif")
	writeTIFF(t, dem, 820, 400, -122.01, 44.26, 0.001, f)
	writeTIFF(t, fine, 1640, 800, -122.01, 44.26, 0.0005, f)
	var rows strings.Builder
	rows.WriteString(gnisHeader)
	for i, p := range []struct {
		name, class string
		lat, lon    float64
	}{
		{"South Sister", "Summit", 44.10, -121.77}, {"Middle Sister", "Summit", 44.15, -121.78},
		{"North Sister", "Summit", 44.17, -121.77}, {"Broken Top", "Summit", 44.08, -121.70},
		{"Mount Bachelor", "Summit", 43.98, -121.69}, {"Tumalo Mountain", "Summit", 44.005, -121.64},
		{"Pilot Butte", "Summit", 44.06, -121.28}, {"Bend", "Populated Place", 44.058, -121.315},
	} {
		rows.WriteString(strings.Join([]string{string(rune('1' + i)), p.name, p.class, "Oregon", "41", "Deschutes", ff(p.lat), ff(p.lon)}, "|") + "\n")
	}
	gnis := filepath.Join(dir, "names.txt")
	os.WriteFile(gnis, []byte(rows.String()), 0o644)
	stub := filepath.Join(dir, "ffmpeg")
	os.WriteFile(stub, []byte("#!/bin/sh\ncat >/dev/null\nprintf STUB\n"), 0o755)
	out := filepath.Join(dir, "out")
	args := []string{"-dem", dem, "-fine-dem", fine, "-gnis", gnis, "-out", out, "-cell", "300", "-small-cell", "600", "-ray-step", "20",
		"-lon0", "-121.62", "-lat0", "44.07", "-grid", "core:-121.8,44.05,-121.6,44.15:100",
		"-fine-grid", "core-fine:-121.8,44.05,-121.6,44.15:30", "-detail", "core", "-ffmpeg", stub}
	var stdout, stderr bytes.Buffer
	if code := run(args, &stdout, &stderr); code != 0 {
		t.Fatalf("exit %d: %s", code, stderr.String())
	}
	for _, n := range []string{"terrain-core.bin", "terrain-core-fine.bin", "detail/terrain-detail-t3.jpg", "detail/terrain-detail-t2.jpg", "detail/detail.json"} {
		if st, err := os.Stat(filepath.Join(out, n)); err != nil || st.Size() == 0 {
			t.Errorf("%s missing", n)
		}
	}
	if b, _ := os.ReadFile(filepath.Join(out, "detail", "terrain-detail-t2.jpg")); string(b) != "STUB" {
		t.Errorf("t2 = %q", b)
	}
	stderr.Reset()
	if code := run([]string{"-dem", dem, "-gnis", gnis, "-out", out, "-fine-grid", "bad"}, &stdout, &stderr); code != 2 {
		t.Fatalf("bad fine grid: %d", code)
	}
	if code := run([]string{"-dem", dem, "-gnis", gnis, "-out", out, "-detail", "core"}, &stdout, &stderr); code != 1 {
		t.Fatalf("detail without fine tiles: %d", code)
	}
}
