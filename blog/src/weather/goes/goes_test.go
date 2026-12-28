package goes

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"testing"
)

// Entries of GIBS colormap v1.3 Clean_Longwave_Infrared_Window_Band (bin
// midpoints), fetched 2026-12-27: the known answers for temperature().
var colormap = []struct {
	r, g, b float64
	c       float64
}{
	{255, 0, 0, -60.6}, {255, 128, 0, -55.6}, {255, 255, 0, -50.6}, {128, 255, 0, -45.6}, {0, 255, 0, -40.6},
	{0, 128, 58, -34.6}, {0, 42, 96, -30.6}, {0, 0, 115, -29.85}, {0, 64, 150, -26.85}, {0, 128, 185, -24.35},
	{0, 255, 255, -19.35}, {197, 197, 197, -18.85}, {174, 174, 174, -9.85}, {148, 148, 148, 0.15},
	{122, 122, 122, 10.15}, {70, 70, 70, 30.15}, {26, 26, 26, 47.15},
}

func TestTemperatureKnownColours(t *testing.T) {
	for _, e := range colormap {
		got, ok := temperature(e.r, e.g, e.b)
		if !ok || math.Abs(got-e.c) > 1 {
			t.Errorf("rgb %v,%v,%v: %.2f %v, want %.2f", e.r, e.g, e.b, got, ok, e.c)
		}
	}
	if _, ok := temperature(230, 102, 188); ok {
		t.Error("magenta (colder than the ramp) read as a temperature")
	}
}

func picture(w, h int, c color.RGBA) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.SetRGBA(x, y, c)
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		panic(err)
	}
	return b.Bytes()
}

func TestDecodeImage(t *testing.T) {
	// the real image of the box, 2026-12-28 04:40Z: high cloud everywhere
	b, err := os.ReadFile("testdata/band13.png")
	if err != nil {
		t.Fatal(err)
	}
	bt, err := DecodeImage(b)
	if err != nil {
		t.Fatal(err)
	}
	lo, hi, none := 255, -255, 0
	for _, v := range bt {
		if v == 0 {
			none++
			continue
		}
		lo, hi = min(lo, int(v)-Offset), max(hi, int(v)-Offset)
	}
	if none > Cells/100 || lo < -52 || hi > -28 {
		t.Fatalf("range %d..%d C, %d without data", lo, hi, none)
	}
	for name, bad := range map[string][]byte{
		"empty":       picture(Cols, Rows, color.RGBA{}),
		"wrong size":  picture(10, 10, color.RGBA{148, 148, 148, 255}),
		"not a png":   []byte("<ServiceException/>"),
		"cut":         b[:len(b)/2],
		"off palette": picture(Cols, Rows, color.RGBA{255, 0, 255, 255}),
		"huge":        make([]byte, maxImage+1),
	} {
		if _, err := DecodeImage(bad); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

// scene is an image where every pixel is at the given temperature.
func scene(c float64) []byte {
	bt := make([]byte, Cells)
	for i := range bt {
		bt[i] = byte(math.Round(c) + Offset)
	}
	return bt
}

func TestClassify(t *testing.T) {
	// 15 C at sea level: the ground at the lowest pixel (380 m) is about
	// 12.5 C and at the highest (2756 m) about -2.9 C
	cold, err := Classify(scene(-40), 15)
	if err != nil || cold.Mean != 1 || cold.TopM == nil {
		t.Fatal(cold.Mean, err)
	}
	// standard atmosphere: -40 C is (15+40)/0.0065 = 8462 m
	if math.Abs(*cold.TopM-8461.5) > 1 {
		t.Fatal(*cold.TopM)
	}
	warm, err := Classify(scene(14), 15)
	if err != nil || warm.Mean != 0 || warm.TopM != nil {
		t.Fatal(warm.Mean, err)
	}
	// -8 C: clear over the peaks, cloud over the low ground
	mid, _ := Classify(scene(-8), 15)
	lowest, highest := 0, 0
	for i := range Cells {
		if Elevation(i) < Elevation(lowest) {
			lowest = i
		}
		if Elevation(i) > Elevation(highest) {
			highest = i
		}
	}
	if mid.Cover[highest] != 0 || mid.Cover[lowest] < 150 {
		t.Fatal(Elevation(highest), mid.Cover[highest], Elevation(lowest), mid.Cover[lowest])
	}
	gap := scene(-40)
	gap[0] = 0
	if c, _ := Classify(gap, 15); c.Cover[0] != 0 || c.Mean != 1 {
		t.Fatal("a pixel without data counted")
	}
	if c, err := Classify(make([]byte, Cells), 15); err != nil || c.Mean != 0 {
		t.Fatal(c.Mean, err)
	}
	for _, sea := range []float64{math.NaN(), -90, 90} {
		if _, err := Classify(scene(0), sea); err == nil {
			t.Fatal("accepted", sea)
		}
	}
	if _, err := Classify(nil, 15); err == nil {
		t.Fatal("accepted no pixels")
	}
}

func TestAround(t *testing.T) {
	cover := make([]byte, Cells)
	cover[0] = 255
	if v, ok := Around(cover, North-0.001, West+0.001, 0); !ok || v != 1 {
		t.Fatal(v, ok)
	}
	if v, ok := Around(cover, North-0.001, West+0.001, 1); !ok || v != 0.25 {
		t.Fatal(v, ok)
	}
	for _, p := range [][2]float64{{45, -121}, {44, -130}, {43, -121}, {44, -100}} {
		if _, ok := Around(cover, p[0], p[1], 1); ok {
			t.Fatal("outside", p)
		}
	}
}

func FuzzGOESImage(f *testing.F) {
	b, err := os.ReadFile("testdata/band13.png")
	if err != nil {
		f.Fatal(err)
	}
	f.Add(b)
	f.Add(picture(Cols, Rows, color.RGBA{148, 148, 148, 255}))
	f.Add([]byte("\x89PNG\r\n\x1a\n"))
	f.Fuzz(func(t *testing.T, body []byte) {
		bt, err := DecodeImage(body)
		if err != nil {
			return
		}
		c, err := Classify(bt, 10)
		if err != nil || len(c.Cover) != Cells || !(c.Mean >= 0 && c.Mean <= 1) {
			t.Fatal(c.Mean, err)
		}
	})
}
