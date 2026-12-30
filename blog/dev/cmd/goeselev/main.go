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

	"github.com/etzelm/blog-in-golang/dev/terrain"
	"github.com/etzelm/blog-in-golang/src/weather/goes"
)

const (
	in     = "public/terrain/terrain-wide.bin"
	out    = "src/weather/goes/elev.bin"
	radius = 6371008.8 // metres, the terrain grids' local frame
)

// build reads a TRN1 grid (layout: public/js/terrain/format.js) and averages
// it over each pixel of the cloud grid.
func build(b []byte) ([]byte, error) {
	g, err := terrain.Decode(b)
	if err != nil {
		return nil, err
	}
	w, h, cell, lon0, lat0, x0, y0 := g.W, g.H, g.CellM, g.Lon0, g.Lat0, g.X0M, g.Y0M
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
			sum[y*goes.Cols+x] += float64(g.Z[r*w+c])
			n[y*goes.Cols+x]++
		}
	}
	res := make([]byte, goes.Cells*2)
	for i := range sum {
		if n[i] == 0 {
			return nil, errors.New("the terrain grid does not cover the box")
		}
		binary.LittleEndian.PutUint16(res[i*2:], uint16(int16(math.Round(sum[i]/float64(n[i])))))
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
