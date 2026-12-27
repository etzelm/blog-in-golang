package grib2

import (
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// zone is a named part of the scene box used by the coverage study.
type zone struct {
	name           string
	lonMin, lonMax float64
	latMin, latMax float64
}

var zones = []zone{
	{"west of crest", -122.40, -122.00, 43.70, 44.45},
	{"crest", -122.00, -121.65, 43.70, 44.45},
	{"foothills (Sisters)", -121.65, -121.45, 43.70, 44.45},
	{"Bend/Redmond", -121.45, -121.00, 43.95, 44.35},
}

type studyTime struct {
	label, stamp string // stamp is yyyymmdd-hhmm prefix of the object names
}

var studyTimes = []studyTime{
	{"A 2026-12-26 22:35Z KRDM light rain", "20261226-2234"},
	{"B 2026-12-21 14:35Z KBDN light snow", "20261221-1434"},
	{"C 2026-12-20 04:15Z KBDN light rain", "20261220-0414"},
	{"D 2026-12-25 20:00Z dry (both clear)", "20261225-2000"},
}

func findStudyFile(t *testing.T, dir, product, stamp string) string {
	m, _ := filepath.Glob(filepath.Join(dir, "MRMS_"+product+"_"+stamp+"*.grib2.gz"))
	if len(m) != 1 {
		t.Fatalf("want one file for %s %s, got %v", product, stamp, m)
	}
	return m[0]
}

func zoneCells(g *Grid, z zone) (vals []float32) {
	for r := 0; r < g.Rows; r++ {
		lat := g.North - (float64(r)+0.5)*g.DLat
		if lat < z.latMin || lat >= z.latMax {
			continue
		}
		for c := 0; c < g.Cols; c++ {
			lon := g.West + (float64(c)+0.5)*g.DLon
			if lon >= z.lonMin && lon < z.lonMax {
				vals = append(vals, g.Values[r*g.Cols+c])
			}
		}
	}
	return vals
}

func minMedian(v []float32) (mn, md float32, n, dropped int) {
	var ok []float64
	for _, x := range v {
		if x >= 0 {
			ok = append(ok, float64(x))
		}
	}
	dropped = len(v) - len(ok)
	if len(ok) == 0 {
		return -1, -1, 0, dropped
	}
	sort.Float64s(ok)
	return float32(ok[0]), float32(ok[len(ok)/2]), len(ok), dropped
}

func maxAround(g *Grid, lat, lon, half float64) float32 {
	mx := float32(-1e9)
	for dy := -half; dy <= half+1e-9; dy += g.DLat {
		for dx := -half; dx <= half+1e-9; dx += g.DLon {
			if v, ok := g.At(lat+dy, lon+dx); ok && v > mx {
				mx = v
			}
		}
	}
	return mx
}

func rqiColor(v float64) color.RGBA {
	if v < 0 {
		return color.RGBA{40, 40, 40, 255}
	}
	// 0 red, 0.5 yellow, 1 green
	if v < 0.5 {
		return color.RGBA{230, uint8(60 + 360*v), 40, 255}
	}
	return color.RGBA{uint8(230 - 380*(v-0.5)), 200, 40, 255}
}

// TestCoverageStudy needs MRMS_STUDY_DIR (the fetched archive files) and
// MRMS_STUDY_OUT (where the report text and map go).
func TestCoverageStudy(t *testing.T) {
	dir := os.Getenv("MRMS_STUDY_DIR")
	out := os.Getenv("MRMS_STUDY_OUT")
	if dir == "" || out == "" {
		t.Skip("MRMS_STUDY_DIR / MRMS_STUDY_OUT not set")
	}
	var rep strings.Builder
	p := func(f string, a ...any) { fmt.Fprintf(&rep, f+"\n", a...) }
	sum := make([]float64, 75*145)
	all := make([][]float32, 0, len(studyTimes))
	for _, st := range studyTimes {
		rala := decodeFile(t, findStudyFile(t, dir, "ReflectivityAtLowestAltitude_00.50", st.stamp), ProductRALA, sceneBox)
		flag := decodeFile(t, findStudyFile(t, dir, "PrecipFlag_00.00", st.stamp), ProductPrecipFlag, sceneBox)
		rqi := decodeFile(t, findStudyFile(t, dir, "RadarQualityIndex_00.00", st.stamp), ProductRQI, sceneBox)
		all = append(all, rqi.Values)
		p("## %s (RALA %s, flag %s, RQI %s)", st.label, rala.RefTime.Format("15:04:05Z"), flag.RefTime.Format("15:04:05Z"), rqi.RefTime.Format("15:04:05Z"))
		echo, flagged := 0, 0
		for i := range rala.Values {
			if rala.Values[i] > -99 {
				echo++
			}
			if k := PrecipKind(flag.Values[i]); k != KindNone && k != KindNoCoverage && k != KindMissing {
				flagged++
			}
		}
		rqiHist := map[string]int{}
		for _, v := range rqi.Values {
			switch {
			case v == -3:
				rqiHist["-3 no coverage"]++
			case v == -1:
				rqiHist["-1 missing"]++
			case v < 0:
				rqiHist["other negative"]++
			case v == 0:
				rqiHist["0"]++
			case v < 0.25:
				rqiHist["(0,0.25)"]++
			case v < 0.5:
				rqiHist["[0.25,0.5)"]++
			case v < 0.75:
				rqiHist["[0.5,0.75)"]++
			default:
				rqiHist["[0.75,1]"]++
			}
		}
		p("box cells with RALA echo (> -99): %d of %d; PrecipFlag precipitating cells: %d; RQI histogram: %v", echo, len(rala.Values), flagged, rqiHist)
		p("| zone | RQI min | RQI median | valid cells | codes <0 | RALA echo cells |")
		p("|---|---|---|---|---|---|")
		for _, z := range zones {
			mn, md, n, dr := minMedian(zoneCells(rqi, z))
			e := 0
			for _, v := range zoneCells(rala, z) {
				if v > -99 {
					e++
				}
			}
			p("| %s | %.2f | %.2f | %d | %d | %d |", z.name, mn, md, n, dr, e)
		}
		p("| station | RQI | RALA at point | RALA max 0.05 deg | PrecipFlag (kind) |")
		p("|---|---|---|---|---|")
		for _, s := range stations {
			q, ok := rqi.At(s.lat, s.lon)
			if !ok {
				p("| %s | outside box | | | |", s.id)
				continue
			}
			r, _ := rala.At(s.lat, s.lon)
			f, _ := flag.At(s.lat, s.lon)
			p("| %s | %.2f | %v | %v | %v (%d) |", s.id, q, r, maxAround(rala, s.lat, s.lon, 0.05), f, PrecipKind(f))
		}
		p("")
		for i, v := range rqi.Values {
			if v >= 0 {
				sum[i] += float64(v)
			}
		}
	}
	// median map over the four times
	const scale = 6
	img := image.NewRGBA(image.Rect(0, 0, 145*scale, 75*scale))
	med := make([]float64, 75*145)
	for i := range med {
		var v []float64
		for _, a := range all {
			if a[i] >= 0 {
				v = append(v, float64(a[i]))
			}
		}
		med[i] = -1
		if len(v) > 0 {
			sort.Float64s(v)
			med[i] = (v[(len(v)-1)/2] + v[len(v)/2]) / 2
		}
	}
	for y := 0; y < 75*scale; y++ {
		for x := 0; x < 145*scale; x++ {
			img.SetRGBA(x, y, rqiColor(med[(y/scale)*145+x/scale]))
		}
	}
	line := func(lon float64) {
		x := int(math.Round((lon + 122.40) / 0.01 * scale))
		for y := 0; y < 75*scale; y += 4 {
			if x >= 0 && x < 145*scale {
				img.SetRGBA(x, y, color.RGBA{0, 0, 0, 255})
			}
		}
	}
	for _, z := range zones {
		line(z.lonMin)
	}
	marks := []color.RGBA{{255, 255, 255, 255}, {0, 0, 255, 255}, {255, 0, 255, 255}, {0, 255, 255, 255}, {0, 0, 0, 255}}
	for i, s := range stations {
		cx := int(math.Round((s.lon + 122.40) / 0.01 * scale))
		cy := int(math.Round((44.45 - s.lat) / 0.01 * scale))
		for d := -7; d <= 7; d++ {
			for w := -1; w <= 1; w++ {
				for _, pt := range [][2]int{{cx + d, cy + w}, {cx + w, cy + d}} {
					if pt[0] >= 0 && pt[0] < 145*scale && pt[1] >= 0 && pt[1] < 75*scale {
						c := marks[i]
						if i == 0 && (d < -4 || d > 4) {
							continue
						}
						img.SetRGBA(pt[0], pt[1], c)
					}
				}
			}
		}
	}
	// legend strip, 0 at the left to 1 at the right, along the bottom edge
	for x := 0; x < 145*scale; x++ {
		for y := 75*scale - 10; y < 75*scale; y++ {
			img.SetRGBA(x, y, rqiColor(float64(x)/float64(145*scale-1)))
		}
	}
	f, err := os.Create(filepath.Join(out, "rqi-median-map.png"))
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(f, img); err != nil {
		t.Fatal(err)
	}
	f.Close()
	if err := os.WriteFile(filepath.Join(out, "coverage-study.md"), []byte(rep.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Log("wrote study")
}
