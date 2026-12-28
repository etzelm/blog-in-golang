// Package goes reads GOES-18 (GOES-West) 10.3 um infrared imagery of the
// terrain box as served by NASA GIBS, and turns it into a cloud cover grid.
//
// GIBS colours each pixel by brightness temperature (colormap
// Clean_Longwave_Infrared_Window_Band v1.3). We turn the colour back into a
// temperature and call a pixel cloud when it is clearly colder than the
// ground under it. Infrared works day and night and is not fooled by snow
// cover the way visible imagery is, but low cloud or fog whose top is about
// as warm as the ground is invisible to it.
package goes

import (
	"bytes"
	_ "embed"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math"
	"slices"
)

// The grid: the radar box cut into Cols x Rows pixels (about 1.6 x 2.2 km,
// near the 2 km the instrument resolves).
const (
	Cols  = 73
	Rows  = 38
	North = 44.45
	South = 43.70
	West  = -122.40
	East  = -120.95
)

// Cells is the number of pixels in the grid.
const Cells = Cols * Rows

// Temperatures are stored as one byte: degrees C + Offset; 0 is no data.
const Offset = 100

// Lapse is the standard atmosphere's cooling with height, K per metre.
const Lapse = 0.0065

// A pixel this much colder than the expected ground starts to count as
// cloud (slack for night cooling of the ground, snow and calibration), and
// this much colder is fully covered.
const (
	ClearK  = 8.0
	OpaqueK = 24.0
)

var errFormat = errors.New("goes: unexpected data")

type stop struct {
	t       float64
	r, g, b float64
}

// ramp is the colormap as a path through colour space: between these points
// GIBS changes colour linearly with temperature (bin midpoints). Colder than
// -70 C the map turns grey and magenta, which this box does not see outside
// severe storms; those pixels are not told apart.
var ramp = []stop{
	{-69.6, 26, 0, 0},
	{-60.6, 255, 0, 0},
	{-50.6, 255, 255, 0},
	{-40.6, 0, 255, 0},
	{-30.6, 0, 42, 96},
	{-29.85, 0, 0, 115},
	{-29.35, 0, 0, 125},
	{-19.35, 0, 255, 255},
	{-18.85, 197, 197, 197},
	{56.95, 1, 1, 1},
}

// farSq is the largest squared RGB distance from the ramp still read as a
// temperature (resampling blends neighbouring colours).
const farSq = 48 * 48

// temperature maps a colour to degrees C by the nearest point of the ramp.
func temperature(r, g, b float64) (float64, bool) {
	best, at := math.Inf(1), 0.0
	for i := 1; i < len(ramp); i++ {
		p, q := ramp[i-1], ramp[i]
		dr, dg, db := q.r-p.r, q.g-p.g, q.b-p.b
		k := ((r-p.r)*dr + (g-p.g)*dg + (b-p.b)*db) / (dr*dr + dg*dg + db*db)
		k = math.Max(0, math.Min(1, k))
		er, eg, eb := r-p.r-k*dr, g-p.g-k*dg, b-p.b-k*db
		if d := er*er + eg*eg + eb*eb; d < best {
			best, at = d, p.t+k*(q.t-p.t)
		}
	}
	return at, best <= farSq
}

// maxImage bounds the PNG (ours are about 5 KB).
const maxImage = 64 << 10

// DecodeImage turns the GIBS PNG of the box into temperature bytes, north
// row first. It refuses a wrong size and an image that is mostly without
// data (GIBS answers a time it does not have with an empty image).
func DecodeImage(body []byte) ([]byte, error) {
	if len(body) > maxImage {
		return nil, errFormat
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("goes: %w", err)
	}
	if cfg.Width != Cols || cfg.Height != Rows {
		return nil, errFormat
	}
	img, err := png.Decode(bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("goes: %w", err)
	}
	return temperatures(img)
}

func temperatures(img image.Image) ([]byte, error) {
	out := make([]byte, Cells)
	n := 0
	b := img.Bounds()
	for y := range Rows {
		for x := range Cols {
			r, g, bl, a := img.At(b.Min.X+x, b.Min.Y+y).RGBA()
			if a != 0xffff {
				continue
			}
			t, ok := temperature(float64(r>>8), float64(g>>8), float64(bl>>8))
			if !ok {
				continue
			}
			out[y*Cols+x] = byte(math.Round(t) + Offset)
			n++
		}
	}
	if n < Cells*9/10 {
		return nil, errFormat
	}
	return out, nil
}

// elevBin is the mean ground height of each pixel, metres, int16
// little-endian, north row first: made by blog/dev/cmd/goeselev from the
// site's own wide terrain grid.
//
//go:embed elev.bin
var elevBin []byte

// Elevation is the mean ground height in metres of pixel i.
func Elevation(i int) float64 {
	return float64(int16(binary.LittleEndian.Uint16(elevBin[i*2:])))
}

// Clouds is the cover grid made from one image.
type Clouds struct {
	Cover []byte   // 0..255 per pixel, north row first
	Mean  float64  // 0..1 over the pixels with data
	TopM  *float64 // median height of the cloudy pixels above sea level, metres; nil with little cloud
}

// Classify compares each pixel with the ground expected under it. seaC is the
// air temperature reduced to sea level (from the surface stations).
func Classify(bt []byte, seaC float64) (Clouds, error) {
	if len(bt) != Cells || math.IsNaN(seaC) || seaC < -60 || seaC > 70 {
		return Clouds{}, errFormat
	}
	out := Clouds{Cover: make([]byte, Cells)}
	sum, n := 0.0, 0
	tops := []float64{}
	for i, v := range bt {
		if v == 0 {
			continue
		}
		t := float64(v) - Offset
		cold := seaC - Lapse*Elevation(i) - t
		k := math.Max(0, math.Min(1, (cold-ClearK)/(OpaqueK-ClearK)))
		out.Cover[i] = byte(math.Round(k * 255))
		sum += k
		n++
		if k >= 0.5 {
			// the height where the standard atmosphere is this cold
			tops = append(tops, (seaC-t)/Lapse)
		}
	}
	if n > 0 {
		out.Mean = sum / float64(n)
	}
	if len(tops) >= Cells/50 {
		slices.Sort(tops)
		m := tops[len(tops)/2]
		out.TopM = &m
	}
	return out, nil
}

// Around is the mean cover (0..1) of the pixels within r pixels of a point;
// false when the point is outside the box.
func Around(cover []byte, lat, lon float64, r int) (float64, bool) {
	row := int(math.Floor((North - lat) / (North - South) * Rows))
	col := int(math.Floor((lon - West) / (East - West) * Cols))
	if len(cover) != Cells || row < 0 || col < 0 || row >= Rows || col >= Cols {
		return 0, false
	}
	sum, n := 0, 0
	for y := max(0, row-r); y <= min(Rows-1, row+r); y++ {
		for x := max(0, col-r); x <= min(Cols-1, col+r); x++ {
			sum += int(cover[y*Cols+x])
			n++
		}
	}
	return float64(sum) / float64(n) / 255, true
}
