package terrain

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"
	"os"
	"path/filepath"
	"testing"
)

// the source picture: black, with a soft patch where the galactic position
// l, b appears and one single-pixel star
func panorama(l, b float64) *image.Gray {
	const w, h = 360, 180
	img := image.NewGray(image.Rect(0, 0, w, h))
	cx, cy := PanoramaPlace(l, b, w, h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if math.Hypot(float64(x)+0.5-cx, float64(y)+0.5-cy) < 8 {
				img.SetGray(x, y, color.Gray{Y: 200})
			}
		}
	}
	img.SetGray(20, 30, color.Gray{Y: 255})
	return img
}

func TestPanoramaPlaceIsTheMeasuredRotation(t *testing.T) {
	// the Large Magellanic Cloud sits at column 1377/6000*360 in the photograph,
	// not where a true galactic plate carree would put it
	x, y := PanoramaPlace(280.47, -32.89, 6000, 3000)
	l, b := 180-x*360/6000+360, 90-y*180/3000
	if math.Abs(l-277.9) > 0.6 || math.Abs(b+31.6) > 0.6 {
		t.Fatalf("LMC appears at l=%.2f b=%.2f, want about 277.9 -31.6", l, b)
	}
}

func TestBuildMilkyWay(t *testing.T) {
	dir := t.TempDir()
	src, out := filepath.Join(dir, "p.png"), filepath.Join(dir, "m.bin")
	var buf bytes.Buffer
	if err := png.Encode(&buf, panorama(90, 0)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(src, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := BuildMilkyWay(MilkyWayOptions{Src: src, Out: out, W: 72, H: 36, Log: io.Discard}); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 8+72*36 || string(got[:4]) != "MWY2" || got[4] != 72 || got[6] != 36 {
		t.Fatalf("bad header or length: %d bytes, %q", len(got), got[:8])
	}
	// undo the steps: each cell is stored from the mean of those left and above
	for i := 8; i < len(got); i++ {
		left, above := 0, 0
		if (i-8)%72 > 0 {
			left = int(got[i-1])
		}
		if i >= 8+72 {
			above = int(got[i-72])
		}
		got[i] += byte((left + above) / 2)
	}
	at := func(l, b float64) byte {
		return got[8+int((90-b)/5)*72+int(math.Mod(180-l+360, 360)/5)]
	}
	// the patch lands at its true place and the lone star is gone
	if at(91, -1) < 200 || at(270, 0) != 0 {
		t.Errorf("patch = %d, opposite = %d", at(91, -1), at(270, 0))
	}
	lit := 0
	for _, v := range got[8:] {
		if v > 0 {
			lit++
		}
	}
	if lit > 40 {
		t.Errorf("%d cells lit; the star should have been removed", lit)
	}
}

func TestBuildMilkyWayErrors(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.png")
	if err := os.WriteFile(bad, []byte("no"), 0o600); err != nil {
		t.Fatal(err)
	}
	good := filepath.Join(dir, "good.png")
	var buf bytes.Buffer
	if err := png.Encode(&buf, panorama(90, 0)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(good, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, o := range map[string]MilkyWayOptions{
		"missing": {Src: filepath.Join(dir, "none"), W: 72, H: 36},
		"corrupt": {Src: bad, W: 72, H: 36},
		"size":    {Src: good, W: 2, H: 1},
		"output":  {Src: good, Out: filepath.Join(dir, "no", "such"), W: 72, H: 36},
	} {
		o.Log = io.Discard
		if err := BuildMilkyWay(o); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
	if _, err := MilkyWayMap(image.NewGray(image.Rect(0, 0, 360, 180)), 72, 36); err == nil {
		t.Error("a black picture must fail")
	}
}
