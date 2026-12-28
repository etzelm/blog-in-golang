// Command goeselev writes src/weather/goes/elev.bin: the mean ground height
// of each GOES cloud pixel, from the site's committed wide terrain grid.
//
// Usage (from blog/): go run ./dev/cmd/goeselev
package main

import (
	"encoding/binary"
	"errors"
	"log"
	"math"
	"os"

	"github.com/etzelm/blog-in-golang/src/weather/goes"
)

const (
	in     = "public/terrain/terrain-wide.bin"
	out    = "src/weather/goes/elev.bin"
	header = 56
	radius = 6371008.8 // metres, the terrain grids' local frame
)

// build reads a TRN1 grid (layout: public/js/terrain/format.js) and averages
// it over each pixel of the cloud grid.
func build(b []byte) ([]byte, error) {
	le := binary.LittleEndian
	if len(b) < header || string(b[:4]) != "TRN1" {
		return nil, errors.New("not a TRN1 grid")
	}
	w, h := int(le.Uint16(b[6:])), int(le.Uint16(b[8:]))
	if len(b) != header+w*h*2 {
		return nil, errors.New("wrong length")
	}
	f32 := func(o int) float64 { return float64(math.Float32frombits(le.Uint32(b[o:]))) }
	cell, minM, stepM := f32(12), f32(16), f32(20)
	lon0, lat0 := math.Float64frombits(le.Uint64(b[32:])), math.Float64frombits(le.Uint64(b[40:]))
	x0, y0 := f32(48), f32(52)
	q := make([]uint16, w*h)
	for i := range q {
		d := le.Uint16(b[header+i*2:])
		switch {
		case i%w > 0:
			d += q[i-1]
		case i > 0:
			d += q[i-w]
		}
		q[i] = d
	}
	var sum [goes.Cells]float64
	var n [goes.Cells]int
	k := math.Pi / 180 * radius
	for r := range h {
		lat := lat0 + (y0-float64(r)*cell)/k
		for c := range w {
			lon := lon0 + (x0+float64(c)*cell)/(k*math.Cos(lat0*math.Pi/180))
			y := int(math.Floor((goes.North - lat) / (goes.North - goes.South) * goes.Rows))
			x := int(math.Floor((lon - goes.West) / (goes.East - goes.West) * goes.Cols))
			if x < 0 || y < 0 || x >= goes.Cols || y >= goes.Rows {
				continue
			}
			sum[y*goes.Cols+x] += minM + float64(q[r*w+c])*stepM
			n[y*goes.Cols+x]++
		}
	}
	res := make([]byte, goes.Cells*2)
	for i := range sum {
		if n[i] == 0 {
			return nil, errors.New("the terrain grid does not cover the box")
		}
		le.PutUint16(res[i*2:], uint16(int16(math.Round(sum[i]/float64(n[i])))))
	}
	return res, nil
}

func main() {
	b, err := os.ReadFile(in)
	if err == nil {
		b, err = build(b)
	}
	if err == nil {
		err = os.WriteFile(out, b, 0o644)
	}
	if err != nil {
		log.Fatal(err)
	}
}
