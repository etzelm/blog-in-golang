package terrain

import (
	"bytes"
	"encoding/binary"
	"encoding/csv"
	"fmt"
	"image/jpeg"
	"io"
	"math"
	"os"
	"path/filepath"
	"strconv"
)

// Land cover classes of the asset. blog/public/js/terrain/landcover.js reads
// their colours from the asset, so only the order and the names live here.
const (
	LandNone = iota
	LandWater
	LandUrban
	LandLava
	LandRock
	LandIce
	LandPonderosa
	LandConifer
	LandJuniper
	LandSagebrush
	LandShrub
	LandGrass
	LandCrops
	LandWetland
	LandDryGrass
	landClasses
)

// LandNames names the classes, by class id.
var LandNames = [landClasses]string{"none", "water", "urban", "lava", "rock", "ice", "ponderosa", "mixed conifer", "juniper", "sagebrush", "shrub", "grass", "crops and pasture", "wetland", "dry grass"}

// landCanopy is the share of the ground hidden by tree or shrub crowns seen
// from above, used where the browser lays snow. A drawing choice by class, not
// a measurement.
var landCanopy = [landClasses]float64{LandPonderosa: 0.7, LandConifer: 1, LandJuniper: 0.35, LandShrub: 0.1, LandWetland: 0.3}

// LANDFIRE 2024 existing vegetation type codes (evt.csv VALUE) used here.
const (
	evtJuniper     = 7017 // Columbia Plateau Western Juniper Woodland and Savanna
	evtPonderosa   = 7053 // Northern Rocky Mountain Ponderosa Pine Woodland and Savanna
	evtVolcanic    = 9160 // North Pacific Active Volcanic Rock and Cinder Land
	evtAlpineScree = 7734 // North Pacific Alpine and Subalpine Bedrock and Scree
)

// dryGrass are the types that make NLCD grassland dry steppe or cheatgrass
// rather than green mountain meadow: Columbia Plateau steppe (7123), Great
// Basin introduced annual grassland (9308), ruderal grassland (9828) and the
// two sagebrush steppes (7125, 7126).
var dryGrass = map[int32]bool{7123: true, 7125: true, 7126: true, 9308: true, 9828: true}

// lavaScreeBelowM: bare ground that LANDFIRE calls alpine bedrock and scree
// but that lies below the alpine zone is, in this box, young basalt (Belknap).
const lavaScreeBelowM = 2100

// classify maps one NLCD class and the LANDFIRE type under it to a land
// class. sage reports that the type is a sagebrush type. It returns LandNone
// for "developed, open space" (roads through forest, verges) over a type that
// is itself developed: such a pixel does not vote.
func classify(nlcd, evt int32, sage bool, heightM float64) int {
	if nlcd == 11 {
		return LandWater
	}
	if evt == evtVolcanic {
		return LandLava
	}
	switch nlcd {
	case 12:
		return LandIce
	case 22, 23, 24:
		return LandUrban
	case 31:
		if evt == evtAlpineScree && heightM < lavaScreeBelowM {
			return LandLava
		}
		return LandRock
	case 41, 42, 43:
		switch evt {
		case evtPonderosa:
			return LandPonderosa
		case evtJuniper:
			return LandJuniper
		}
		return LandConifer
	case 52:
		if evt == evtJuniper {
			return LandJuniper
		}
		if sage {
			return LandSagebrush
		}
		return LandShrub
	case 71:
		if dryGrass[evt] {
			return LandDryGrass
		}
		return LandGrass
	case 81, 82:
		return LandCrops
	case 90, 95:
		return LandWetland
	case 21:
		switch {
		case evt == evtJuniper:
			return LandJuniper
		case evt == evtPonderosa:
			return LandPonderosa
		case sage:
			return LandSagebrush
		}
	}
	return LandNone
}

// LandCoverOptions configures BuildLandCover.
type LandCoverOptions struct {
	Src, Out   string
	Wide, Core string // terrain grids the classes are resampled to
	Log        io.Writer
}

// DefaultLandCoverOptions returns the settings for the committed asset.
func DefaultLandCoverOptions() LandCoverOptions {
	return LandCoverOptions{
		Out:  "public/terrain/landcover.bin",
		Wide: "public/terrain/terrain-wide.bin",
		Core: "public/terrain/terrain-core.bin",
		Log:  io.Discard,
	}
}

type landSource struct {
	nlcd, evt *classRaster
	sage      map[int32]bool
}

// readSage returns the LANDFIRE codes whose name says sagebrush.
func readSage(path string) (map[int32]bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	recs, err := csv.NewReader(f).ReadAll()
	if err != nil {
		return nil, fmt.Errorf("landcover: %s: %w", filepath.Base(path), err)
	}
	out := map[int32]bool{}
	for _, r := range recs {
		if len(r) < 2 {
			continue
		}
		if v, err := strconv.ParseInt(r[0], 10, 32); err == nil && bytes.Contains(bytes.ToLower([]byte(r[1])), []byte("sagebrush")) {
			out[int32(v)] = true
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("landcover: %s names no sagebrush type", filepath.Base(path))
	}
	return out, nil
}

func (s *landSource) class(nlcd int32, lat, lon, heightM float64) int {
	evt, _ := s.evt.at(lat, lon)
	return classify(nlcd, evt, s.sage[evt], heightM)
}

// layer gives every vertex cell of the grid the class most of the NLCD pixels
// inside it have. A cell without a vote takes its centre pixel, and failing
// that the class of its west or north neighbour.
func (s *landSource) layer(g *Grid) []byte {
	p := g.Proj()
	votes := make([][landClasses]uint16, g.W*g.H)
	n := s.nlcd
	for j := 0; j < n.H; j++ {
		lat := n.North - (float64(j)+0.5)*n.DLat
		_, y := p.XY(lat, p.Lon0)
		r := int(math.Round((g.Y0M - y) / g.CellM))
		if r < 0 || r >= g.H {
			continue
		}
		for i := 0; i < n.W; i++ {
			lon := n.West + (float64(i)+0.5)*n.DLon
			x, _ := p.XY(lat, lon)
			c := int(math.Round((x - g.X0M) / g.CellM))
			if c < 0 || c >= g.W {
				continue
			}
			votes[r*g.W+c][s.class(n.Data[j*n.W+i], lat, lon, g.At(c, r))]++
		}
	}
	out := make([]byte, g.W*g.H)
	for i := range out {
		best := LandNone
		for k := LandWater; k < landClasses; k++ {
			if votes[i][k] > 0 && (best == LandNone || votes[i][k] > votes[i][best]) {
				best = k
			}
		}
		if best == LandNone {
			c, r := i%g.W, i/g.W
			lat, lon := p.LatLon(g.X0M+float64(c)*g.CellM, g.Y0M-float64(r)*g.CellM)
			if v, ok := n.at(lat, lon); ok {
				best = s.class(v, lat, lon, g.At(c, r))
			}
			if best == LandNone && c > 0 {
				best = int(out[i-1])
			}
			if best == LandNone && r > 0 {
				best = int(out[i-g.W])
			}
		}
		out[i] = byte(best)
	}
	return out
}

// palette is the median colour of each class in the orthoimage, which covers
// box [west, north, east, south] with square pixels in degrees. A class the
// image never shows stays black.
func (s *landSource) palette(img io.Reader, wide *Grid) ([landClasses][3]byte, error) {
	var out [landClasses][3]byte
	m, err := jpeg.Decode(img)
	if err != nil {
		return out, fmt.Errorf("landcover: imagery: %w", err)
	}
	var hist [landClasses][3][256]int
	var count [landClasses]int
	b := m.Bounds()
	n := s.nlcd
	dLon := n.DLon * float64(n.W) / float64(b.Dx())
	dLat := n.DLat * float64(n.H) / float64(b.Dy())
	p := wide.Proj()
	for j := 0; j < b.Dy(); j++ {
		lat := n.North - (float64(j)+0.5)*dLat
		for i := 0; i < b.Dx(); i++ {
			lon := n.West + (float64(i)+0.5)*dLon
			v, ok := n.at(lat, lon)
			if !ok {
				continue
			}
			x, y := p.XY(lat, lon)
			c := min(max(int(math.Round((x-wide.X0M)/wide.CellM)), 0), wide.W-1)
			r := min(max(int(math.Round((wide.Y0M-y)/wide.CellM)), 0), wide.H-1)
			k := s.class(v, lat, lon, wide.At(c, r))
			cr, cg, cb, _ := m.At(b.Min.X+i, b.Min.Y+j).RGBA()
			for ch, val := range [3]uint32{cr, cg, cb} {
				hist[k][ch][val>>8]++
			}
			count[k]++
		}
	}
	for k := range out {
		for ch := 0; ch < 3; ch++ {
			acc := 0
			for v, h := range hist[k][ch] {
				acc += h
				if count[k] > 0 && acc*2 >= count[k] {
					out[k][ch] = byte(v)
					break
				}
			}
		}
	}
	return out, nil
}

// EncodeLandCover writes format LCV1, little endian: "LCV1", uint8 class
// count, uint8 layer count; per class r, g, b, canopy (0..255); per layer
// uint16 width and height, float32 x and y of cell (0, 0) and cell size (local
// metres, as the terrain grid it matches), then width*height class bytes, rows
// north to south.
func EncodeLandCover(pal [][3]byte, canopy []float64, grids []*Grid, layers [][]byte) []byte {
	var b bytes.Buffer
	b.WriteString("LCV1")
	b.WriteByte(byte(len(pal)))
	b.WriteByte(byte(len(grids)))
	for i, c := range pal {
		b.Write([]byte{c[0], c[1], c[2], byte(math.Round(canopy[i] * 255))})
	}
	for i, g := range grids {
		for _, v := range []any{uint16(g.W), uint16(g.H), float32(g.X0M), float32(g.Y0M), float32(g.CellM), layers[i]} {
			binary.Write(&b, binary.LittleEndian, v)
		}
	}
	return b.Bytes()
}

// BuildLandCover turns the saved answers in o.Src into the asset.
func BuildLandCover(o LandCoverOptions) error {
	var grids []*Grid
	for _, path := range []string{o.Wide, o.Core} {
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		g, err := Decode(b)
		if err != nil {
			return fmt.Errorf("landcover: %s: %w", path, err)
		}
		grids = append(grids, g)
	}
	s := &landSource{}
	for name, dst := range map[string]**classRaster{"nlcd.tif": &s.nlcd, "evt.tif": &s.evt} {
		b, err := os.ReadFile(filepath.Join(o.Src, name))
		if err != nil {
			return err
		}
		if *dst, err = decodeClassTIFF(b); err != nil {
			return fmt.Errorf("landcover: %s: %w", name, err)
		}
	}
	var err error
	if s.sage, err = readSage(filepath.Join(o.Src, "evt.csv")); err != nil {
		return err
	}
	img, err := os.Open(filepath.Join(o.Src, "imagery.jpg"))
	if err != nil {
		return err
	}
	defer img.Close()
	pal, err := s.palette(img, grids[0])
	if err != nil {
		return err
	}
	var layers [][]byte
	var count [landClasses]int
	for _, g := range grids {
		l := s.layer(g)
		for _, k := range l {
			count[k]++
		}
		layers = append(layers, l)
	}
	for k, n := range count {
		fmt.Fprintf(o.Log, "landcover: %-18s cells %6d  rgb %3d %3d %3d\n", LandNames[k], n, pal[k][0], pal[k][1], pal[k][2])
	}
	out := EncodeLandCover(pal[:], landCanopy[:], grids, layers)
	fmt.Fprintf(o.Log, "landcover: %d bytes, %d gzipped\n", len(out), gzipSize(out))
	return os.WriteFile(o.Out, out, 0o644)
}
