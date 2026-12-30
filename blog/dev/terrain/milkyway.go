package terrain

// Milky Way step: an all-sky photograph in galactic coordinates (ESO/S. Brunier,
// eso0932a, CC BY 4.0) in, a small brightness map for the home page sky out.
//
// The source is plate carree: galactic longitude 0 in the middle column and
// growing to the left, latitude +90 in the top row. Stars are removed (the page
// draws them from the star catalogue) and only the diffuse light is kept.
//
// The photograph is not exactly in galactic coordinates: 19 bright stars and
// galaxies sit 1.5 to 4 degrees from their catalogue places, and one rotation of
// 3.8 degrees brings them all within 0.5 (rms 0.27). PanoramaRotation is that
// fit; every output cell is sampled where the rotation puts it in the picture.
//
// File format MWY2 (little endian):
//
//	0  4   magic "MWY2"
//	4  2   width w
//	6  2   height h
//	8  wh  one byte a cell, rows from b = +90 down, the same layout as the source;
//	       the display brightness of the diffuse light above the sky floor,
//	       255 at its 99.9th percentile. Stored as the difference (mod 256) from
//	       the mean, rounded down, of the cells left and above (0 off the map),
//	       which gzip packs a quarter smaller

import (
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg" // the source photograph
	_ "image/png"  // test images
	"io"
	"math"
	"os"
	"sort"
)

// PanoramaRotation turns a true galactic unit vector (x to l = 0, y to
// l = 90, z to the north pole) into the direction the photograph shows it at.
var PanoramaRotation = [3][3]float64{
	{0.997987, 0.056756, -0.028304},
	{-0.056245, 0.998245, 0.018525},
	{0.029306, -0.016896, 0.999428},
}

// PanoramaPlace returns where in the source picture (column, row, in pixels of
// a sw x sh picture) the galactic position l, b (degrees) appears.
func PanoramaPlace(l, b float64, sw, sh int) (float64, float64) {
	const rad = math.Pi / 180
	d := [3]float64{math.Cos(b*rad) * math.Cos(l*rad), math.Cos(b*rad) * math.Sin(l*rad), math.Sin(b * rad)}
	var p [3]float64
	for r := range p {
		p[r] = PanoramaRotation[r][0]*d[0] + PanoramaRotation[r][1]*d[1] + PanoramaRotation[r][2]*d[2]
	}
	x := math.Mod(0.5-math.Atan2(p[1], p[0])/(2*math.Pi)+1, 1) * float64(sw)
	y := (0.5 - math.Asin(math.Max(-1, math.Min(1, p[2])))/math.Pi) * float64(sh)
	return x, y
}

// MilkyWayOptions configures BuildMilkyWay.
type MilkyWayOptions struct {
	Src, Out string
	W, H     int
	Log      io.Writer
}

// BuildMilkyWay reads the panorama and writes the MWY2 file.
func BuildMilkyWay(o MilkyWayOptions) error {
	f, err := os.Open(o.Src)
	if err != nil {
		return err
	}
	defer f.Close()
	img, _, err := image.Decode(f)
	if err != nil {
		return fmt.Errorf("decode %s: %w", o.Src, err)
	}
	m, err := MilkyWayMap(img, o.W, o.H)
	if err != nil {
		return err
	}
	out := EncodeMilkyWay(m, o.W, o.H)
	if err := os.WriteFile(o.Out, out, 0o644); err != nil {
		return err
	}
	fmt.Fprintf(o.Log, "milkyway: %dx%d cells, %d bytes\n", o.W, o.H, len(out))
	return nil
}

// MilkyWayMap reduces the panorama to w x h cells of diffuse brightness.
func MilkyWayMap(img image.Image, w, h int) ([]byte, error) {
	sw, sh := img.Bounds().Dx(), img.Bounds().Dy()
	if w < 8 || h < 4 || w > 4096 || h > 2048 || sw < w || sh < h {
		return nil, errors.New("milkyway: bad map or source size")
	}
	// the median of each cell, sampled where the picture shows it (4 to a
	// source pixel step): stars cover less than half of a cell, so they go
	cells := make([]float64, w*h)
	nx, ny := max(2, sw/w), max(2, sh/h)
	px := make([]float64, 0, nx*ny)
	for j := 0; j < h; j++ {
		for i := 0; i < w; i++ {
			px = px[:0]
			for v := 0; v < ny; v++ {
				b := 90 - (float64(j)+(float64(v)+0.5)/float64(ny))*180/float64(h)
				for u := 0; u < nx; u++ {
					l := 180 - (float64(i)+(float64(u)+0.5)/float64(nx))*360/float64(w)
					x, y := PanoramaPlace(l, b, sw, sh)
					r, g, bl, _ := img.At(img.Bounds().Min.X+min(sw-1, int(x)), img.Bounds().Min.Y+min(sh-1, max(0, int(y)))).RGBA()
					px = append(px, (0.2126*float64(r)+0.7152*float64(g)+0.0722*float64(bl))/65535)
				}
			}
			cells[j*w+i] = median(px)
		}
	}
	lat := func(j int) float64 { return 90 - (float64(j)+0.5)*180/float64(h) }
	// the sky floor of the photograph: the median more than 60 degrees from the plane
	var high []float64
	for j := 0; j < h; j++ {
		if math.Abs(lat(j)) > 60 {
			high = append(high, cells[j*w:(j+1)*w]...)
		}
	}
	floor := median(high)
	at := func(a []float64, i, j int) float64 {
		return a[min(h-1, max(0, j))*w+((i%w)+w)%w]
	}
	// bright stars and planets with halos: a second median, wider away from the plane
	clean := make([]float64, w*h)
	for j := 0; j < h; j++ {
		r := 1
		if math.Abs(lat(j)) > 12 {
			r = 2
		}
		for i := 0; i < w; i++ {
			px = px[:0]
			for dj := -r; dj <= r; dj++ {
				for di := -r; di <= r; di++ {
					px = append(px, at(cells, i+di, j+dj))
				}
			}
			clean[j*w+i] = math.Max(0, median(px)-floor)
		}
	}
	// one binomial pass takes the grain off
	soft := make([]float64, w*h)
	for j := 0; j < h; j++ {
		for i := 0; i < w; i++ {
			s := 0.0
			for dj := -1; dj <= 1; dj++ {
				for di := -1; di <= 1; di++ {
					s += at(clean, i+di, j+dj) * float64((2-di*di)*(2-dj*dj))
				}
			}
			soft[j*w+i] = s / 16
		}
	}
	sorted := append([]float64(nil), soft...)
	sort.Float64s(sorted)
	top := sorted[int(0.999*float64(len(sorted)-1))]
	if top <= 0 {
		return nil, errors.New("milkyway: the source has no light above its floor")
	}
	out := make([]byte, w*h)
	for i, v := range soft {
		out[i] = byte(math.Round(255 * math.Min(1, v/top)))
	}
	return out, nil
}

// median sorts a and returns its middle value.
func median(a []float64) float64 {
	sort.Float64s(a)
	return a[len(a)/2]
}

// EncodeMilkyWay writes the MWY2 layout.
func EncodeMilkyWay(m []byte, w, h int) []byte {
	out := make([]byte, 8, 8+len(m))
	copy(out, "MWY2")
	binary.LittleEndian.PutUint16(out[4:], uint16(w))
	binary.LittleEndian.PutUint16(out[6:], uint16(h))
	for i, v := range m {
		left, above := 0, 0
		if i%w > 0 {
			left = int(m[i-1])
		}
		if i >= w {
			above = int(m[i-w])
		}
		out = append(out, v-byte((left+above)/2))
	}
	return out
}
