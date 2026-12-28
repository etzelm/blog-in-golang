package terrain

// Night lights: monthly VIIRS Day/Night Band radiance composites (Earth
// Observation Group, NOAA NCEI), from the World Bank "Light Every Night" open
// bucket, no login. FetchLights range-reads only our box out of each global
// BigTIFF; BuildLights takes the per pixel median of the months and writes
// public/terrain/lights.bin (format LGT1, see EncodeLights).

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const lightsUA = "blog-in-golang-dev (+https://github.com/etzelm/blog-in-golang)"

// LightsMonths are the composites used: October has long nights, little snow
// and, unlike late summer, few wildfires here.
var LightsMonths = []string{"202210", "202310", "202410"}

// LightsURL is the radiance composite of one month (nW/cm2/sr, 15 arc-second),
// stray light excluded. The bucket names that "ecm-slexcl" up to 2023 and
// "ecmcfg" after. The months used all have 31 days.
func LightsURL(month string) string {
	cfg := "ecm-slexcl"
	if month >= "202401" {
		cfg = "ecmcfg"
	}
	return "https://globalnightlight.s3.amazonaws.com/composites/npp_" + month + "_ops/DNB_npp_" +
		month + "01-" + month + "31_global_" + cfg + "_v10_ops.avg_rade9.tif"
}

// LightsBox is wider than the terrain: towns just outside it still light the sky.
var LightsBox = Box{West: -122.20, East: -120.65, South: 43.55, North: 44.75}

// LightsCrop is a cut of one composite: north to south rows, West and North
// are the outer edges of the first pixel.
type LightsCrop struct {
	W, H              int
	West, North, Cell float64
	Data              []float32
}

const (
	lgtMagic = "LGTC"
	// radiance at and below this is background (airglow, snow, noise) and is
	// stored as dark
	LightsFloor = 0.6
	lightsL0    = 1.0
	// Bend, the calibration town: 2020 Census population of the city, and the
	// GNIS point; its radiance within lightsBendKm stands for those people
	BendPop       = 99178
	bendLat       = 44.0582
	bendLon       = -121.3153
	lightsBendKm  = 9.0
	kmPerDegree   = 111.195
	lightsHeader  = 48
	cropHeaderLen = 36
)

type rangeGet func(off, n int64) ([]byte, error)

func httpRange(c *http.Client, url string) rangeGet {
	return func(off, n int64) ([]byte, error) {
		req, err := http.NewRequest(http.MethodGet, url, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", lightsUA)
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", off, off+n-1))
		resp, err := c.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusPartialContent {
			return nil, fmt.Errorf("lights: %s answered %s to a range request", url, resp.Status)
		}
		b, err := io.ReadAll(io.LimitReader(resp.Body, n+1))
		if err == nil && int64(len(b)) != n {
			err = fmt.Errorf("lights: %s: %d bytes, want %d", url, len(b), n)
		}
		return b, err
	}
}

// cropBigTIFF cuts box out of a tiled, single band float32 little endian
// BigTIFF, reading only the header, the tags and the tiles it needs.
func cropBigTIFF(get rangeGet, box Box) (*LightsCrop, error) {
	head, err := get(0, 16)
	if err != nil {
		return nil, err
	}
	le := binary.LittleEndian
	if string(head[:4]) != "II+\x00" {
		return nil, errors.New("lights: not a little endian BigTIFF")
	}
	ifd := int64(le.Uint64(head[8:]))
	cnt, err := get(ifd, 8)
	if err != nil {
		return nil, err
	}
	n := int64(le.Uint64(cnt))
	if n < 1 || n > 100 {
		return nil, errors.New("lights: bad tag count")
	}
	dir, err := get(ifd+8, n*20)
	if err != nil {
		return nil, err
	}
	val, at := map[uint16]uint64{}, map[uint16]int64{}
	for i := int64(0); i < n; i++ {
		e := dir[i*20:]
		tag := le.Uint16(e)
		val[tag] = le.Uint64(e[12:])
		at[tag] = int64(le.Uint64(e[12:]))
	}
	width, height := int(val[256]), int(val[257])
	tw, th := int(val[322]), int(val[323])
	comp := uint16(val[259])
	if uint16(val[258]) != 32 || uint16(val[339]) != 3 || uint16(val[317]) > 1 || tw < 1 || th < 1 || tw > 4096 || th > 4096 || width < 1 {
		return nil, errors.New("lights: unexpected TIFF layout")
	}
	scale, err := get(at[33550], 24)
	if err != nil {
		return nil, err
	}
	tie, err := get(at[33922], 48)
	if err != nil {
		return nil, err
	}
	f := func(b []byte, i int) float64 { return math.Float64frombits(le.Uint64(b[8*i:])) }
	cell := f(scale, 0)
	west, north := f(tie, 3)-f(tie, 0)*cell, f(tie, 4)+f(tie, 1)*cell
	if !(cell > 0) {
		return nil, errors.New("lights: bad pixel size")
	}
	c0, c1 := int(math.Floor((box.West-west)/cell)), int(math.Ceil((box.East-west)/cell))
	r0, r1 := int(math.Floor((north-box.North)/cell)), int(math.Ceil((north-box.South)/cell))
	if c0 < 0 || r0 < 0 || c1 > width || r1 > height || c1 <= c0 || r1 <= r0 {
		return nil, errors.New("lights: box outside the raster")
	}
	crop := &LightsCrop{W: c1 - c0, H: r1 - r0, West: west + float64(c0)*cell, North: north - float64(r0)*cell, Cell: cell}
	crop.Data = make([]float32, crop.W*crop.H)
	across := (width + tw - 1) / tw
	for ty := r0 / th; ty <= (r1-1)/th; ty++ {
		first := int64(ty*across + c0/tw)
		count := int64((c1-1)/tw - c0/tw + 1)
		offs, err := get(at[324]+first*8, count*8)
		if err != nil {
			return nil, err
		}
		// byte counts are LONG (4) or LONG8 (16), told by the entry type
		size := int64(4)
		for i := int64(0); i < n; i++ {
			if e := dir[i*20:]; le.Uint16(e) == 325 && le.Uint16(e[2:]) == 16 {
				size = 8
			}
		}
		lens, err := get(at[325]+first*size, count*size)
		if err != nil {
			return nil, err
		}
		for k := int64(0); k < count; k++ {
			length := int64(le.Uint32(lens[k*size:]))
			if size == 8 {
				length = int64(le.Uint64(lens[k*size:]))
			}
			if length < 1 || length > int64(tw*th*8) {
				return nil, errors.New("lights: bad tile length")
			}
			raw, err := get(int64(le.Uint64(offs[k*8:])), length)
			if err != nil {
				return nil, err
			}
			px, err := decompress(comp, raw, tw*th*4)
			if err != nil {
				return nil, err
			}
			if len(px) < tw*th*4 {
				return nil, errors.New("lights: short tile")
			}
			x0 := (c0/tw + int(k)) * tw
			for y := max(r0, ty*th); y < min(r1, (ty+1)*th); y++ {
				for x := max(c0, x0); x < min(c1, x0+tw); x++ {
					v := math.Float32frombits(le.Uint32(px[((y-ty*th)*tw+(x-x0))*4:]))
					crop.Data[(y-r0)*crop.W+x-c0] = v
				}
			}
		}
	}
	return crop, nil
}

// Encode is the saved form of a crop (the build's input).
func (c *LightsCrop) Encode() []byte {
	b := bytes.NewBufferString(lgtMagic)
	for _, v := range []any{uint32(c.W), uint32(c.H), c.West, c.North, c.Cell, c.Data} {
		_ = binary.Write(b, binary.LittleEndian, v) // a Buffer does not fail
	}
	return b.Bytes()
}

// DecodeLightsCrop reads Encode's form.
func DecodeLightsCrop(b []byte) (*LightsCrop, error) {
	le := binary.LittleEndian
	if len(b) < cropHeaderLen || string(b[:4]) != lgtMagic {
		return nil, errors.New("lights: not a saved crop")
	}
	f := func(o int) float64 { return math.Float64frombits(le.Uint64(b[o:])) }
	c := &LightsCrop{W: int(le.Uint32(b[4:])), H: int(le.Uint32(b[8:])), West: f(12), North: f(20), Cell: f(28)}
	if c.W < 1 || c.H < 1 || c.W > 4096 || c.H > 4096 || len(b) != cropHeaderLen+4*c.W*c.H {
		return nil, errors.New("lights: wrong crop length")
	}
	c.Data = make([]float32, c.W*c.H)
	for i := range c.Data {
		c.Data[i] = math.Float32frombits(le.Uint32(b[cropHeaderLen+4*i:]))
	}
	return c, nil
}

// FetchLights saves the box of each month's composite as <dir>/<month>.lgtc.
func FetchLights(c *http.Client, months []string, urlOf func(string) string, box Box, dir string, now time.Time, log io.Writer) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for _, m := range months {
		crop, err := cropBigTIFF(httpRange(c, urlOf(m)), box)
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(dir, m+".lgtc"), crop.Encode(), 0o644); err != nil {
			return err
		}
		fmt.Fprintf(log, "%s %s: %d x %d cells from %s\n", now.UTC().Format("2006-01-02"), m, crop.W, crop.H, urlOf(m))
	}
	return nil
}

// EncodeLights writes LGT1, little endian: magic, u16 version, u16 width, u16
// height, u16 0, f64 west edge, f64 north edge, f64 cell (degrees), f32 l0,
// f32 max radiance, f32 people per nW/cm2/sr of a cell, then one byte per cell,
// north to south: 0 dark, else radiance = l0 (e^(v ln(1+max/l0)/255) - 1).
func EncodeLights(c *LightsCrop) ([]byte, float64, error) {
	var top, bend float64
	for j := 0; j < c.H; j++ {
		lat := c.North - (float64(j)+0.5)*c.Cell
		for i := 0; i < c.W; i++ {
			v := float64(c.Data[j*c.W+i])
			if !(v > LightsFloor) {
				continue
			}
			top = max(top, v)
			lon := c.West + (float64(i)+0.5)*c.Cell
			if math.Hypot((lon-bendLon)*kmPerDegree*math.Cos(bendLat*math.Pi/180), (lat-bendLat)*kmPerDegree) <= lightsBendKm {
				bend += v
			}
		}
	}
	if bend <= 0 || c.W > 0xffff || c.H > 0xffff {
		return nil, 0, errors.New("lights: no light at Bend, or too large")
	}
	per := BendPop / bend
	b := bytes.NewBufferString("LGT1")
	for _, v := range []any{uint16(1), uint16(c.W), uint16(c.H), uint16(0), c.West, c.North, c.Cell, float32(lightsL0), float32(top), float32(per)} {
		_ = binary.Write(b, binary.LittleEndian, v)
	}
	k := 255 / math.Log1p(top/lightsL0)
	for _, x := range c.Data {
		v := float64(x)
		q := byte(0)
		if v > LightsFloor {
			q = byte(max(1, math.Round(math.Log1p(min(v, top)/lightsL0)*k)))
		}
		b.WriteByte(q)
	}
	return b.Bytes(), per, nil
}

// medianCrops is the per pixel median: a fire or a snowy month drops out.
func medianCrops(cs []*LightsCrop) (*LightsCrop, error) {
	if len(cs) == 0 {
		return nil, errors.New("lights: no saved crops")
	}
	out := *cs[0]
	out.Data = make([]float32, len(cs[0].Data))
	v := make([]float32, len(cs))
	for _, c := range cs[1:] {
		if c.W != out.W || c.H != out.H || c.West != out.West || c.North != out.North || c.Cell != out.Cell {
			return nil, errors.New("lights: crops do not line up")
		}
	}
	for i := range out.Data {
		for k, c := range cs {
			v[k] = c.Data[i]
		}
		slices.Sort(v)
		out.Data[i] = (v[(len(v)-1)/2] + v[len(v)/2]) / 2
	}
	return &out, nil
}

// BuildLights turns the crops saved in src into the asset at out.
func BuildLights(src, out string, log io.Writer) error {
	names, err := filepath.Glob(filepath.Join(src, "*.lgtc"))
	if err != nil {
		return err
	}
	var cs []*LightsCrop
	for _, name := range names {
		b, err := os.ReadFile(name)
		if err != nil {
			return err
		}
		c, err := DecodeLightsCrop(b)
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		cs = append(cs, c)
	}
	m, err := medianCrops(cs)
	if err != nil {
		return err
	}
	b, per, err := EncodeLights(m)
	if err != nil {
		return err
	}
	lit := len(b) - lightsHeader - strings.Count(string(b[lightsHeader:]), "\x00")
	fmt.Fprintf(log, "lights: %d months, %d x %d cells, %d lit, %.3f people per nW/cm2/sr, %d bytes\n", len(cs), m.W, m.H, lit, per, len(b))
	return os.WriteFile(out, b, 0o644)
}
