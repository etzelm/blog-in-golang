package terrain

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"os"
	"strconv"
	"strings"
)

// Raster is a single-band float32 georeferenced image in geographic degrees.
// Pixel (i, j) covers lon OriginLon+i*PixelDeg .. +1 pixel and lat
// OriginLat-j*PixelDeg .. -1 pixel (PixelIsArea, OriginLon/Lat is the outer
// corner of pixel (0, 0)). Data is row-major, north to south.
type Raster struct {
	W, H      int
	OriginLon float64
	OriginLat float64
	PixelDeg  float64
	NoData    float32
	HasNoData bool
	Data      []float32
}

// At returns the value of pixel (i, j) and whether it holds data.
func (r *Raster) At(i, j int) (float32, bool) {
	v := r.Data[j*r.W+i]
	if v != v || (r.HasNoData && v == r.NoData) {
		return 0, false
	}
	return v, true
}

// covers reports whether the point lies inside the raster footprint.
func (r *Raster) covers(lat, lon float64) bool {
	fx := (lon - r.OriginLon) / r.PixelDeg
	fy := (r.OriginLat - lat) / r.PixelDeg
	return fx >= 0 && fx < float64(r.W) && fy >= 0 && fy < float64(r.H)
}

type ifdEntry struct {
	typ   uint16
	count uint32
	data  []byte
}

const (
	tagWidth       = 256
	tagHeight      = 257
	tagBits        = 258
	tagCompression = 259
	tagStripOffs   = 273
	tagSamples     = 277
	tagRowsPerStr  = 278
	tagStripCounts = 279
	tagPlanar      = 284
	tagPredictor   = 317
	tagTileW       = 322
	tagTileH       = 323
	tagTileOffs    = 324
	tagTileCounts  = 325
	tagSampleFmt   = 339
	tagPixelScale  = 33550
	tagTiepoint    = 33922
	tagNoData      = 42113
)

var typeSize = map[uint16]int{1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8}

type tiffFile struct {
	b       []byte
	bo      binary.ByteOrder
	entries map[uint16]ifdEntry
}

func (t *tiffFile) uints(tag uint16) ([]uint64, bool, error) {
	e, ok := t.entries[tag]
	if !ok {
		return nil, false, nil
	}
	out := make([]uint64, e.count)
	switch e.typ {
	case 3:
		for i := range out {
			out[i] = uint64(t.bo.Uint16(e.data[2*i:]))
		}
	case 4:
		for i := range out {
			out[i] = uint64(t.bo.Uint32(e.data[4*i:]))
		}
	default:
		return nil, true, fmt.Errorf("terrain: tiff tag %d has type %d, want SHORT or LONG", tag, e.typ)
	}
	return out, true, nil
}

func (t *tiffFile) uint1(tag uint16, def uint64) (uint64, error) {
	v, ok, err := t.uints(tag)
	if err != nil {
		return 0, err
	}
	if !ok {
		return def, nil
	}
	if len(v) != 1 {
		return 0, fmt.Errorf("terrain: tiff tag %d has %d values, want 1", tag, len(v))
	}
	return v[0], nil
}

func (t *tiffFile) doubles(tag uint16, n int) ([]float64, error) {
	e, ok := t.entries[tag]
	if !ok {
		return nil, fmt.Errorf("terrain: tiff has no georeferencing tag %d", tag)
	}
	if e.typ != 12 || int(e.count) < n {
		return nil, fmt.Errorf("terrain: tiff tag %d is not %d doubles", tag, n)
	}
	out := make([]float64, e.count)
	for i := range out {
		out[i] = math.Float64frombits(t.bo.Uint64(e.data[8*i:]))
	}
	return out, nil
}

func parseTIFF(b []byte) (*tiffFile, error) {
	if len(b) < 8 {
		return nil, fmt.Errorf("terrain: tiff too short (%d bytes)", len(b))
	}
	t := &tiffFile{b: b, entries: map[uint16]ifdEntry{}}
	switch string(b[:2]) {
	case "II":
		t.bo = binary.LittleEndian
	case "MM":
		t.bo = binary.BigEndian
	default:
		return nil, fmt.Errorf("terrain: not a tiff (bad byte order mark %q)", b[:2])
	}
	switch t.bo.Uint16(b[2:]) {
	case 42:
	case 43:
		return nil, fmt.Errorf("terrain: BigTIFF is not supported")
	default:
		return nil, fmt.Errorf("terrain: not a tiff (bad magic %d)", t.bo.Uint16(b[2:]))
	}
	off := uint64(t.bo.Uint32(b[4:]))
	if off+2 > uint64(len(b)) {
		return nil, fmt.Errorf("terrain: tiff IFD offset %d out of range", off)
	}
	n := uint64(t.bo.Uint16(b[off:]))
	if off+2+n*12 > uint64(len(b)) {
		return nil, fmt.Errorf("terrain: tiff IFD truncated")
	}
	for i := uint64(0); i < n; i++ {
		p := b[off+2+i*12:]
		tag, typ, count := t.bo.Uint16(p), t.bo.Uint16(p[2:]), t.bo.Uint32(p[4:])
		sz, known := typeSize[typ]
		if !known {
			continue
		}
		total := uint64(sz) * uint64(count)
		var data []byte
		if total <= 4 {
			data = p[8 : 8+total]
		} else {
			vo := uint64(t.bo.Uint32(p[8:]))
			if vo+total > uint64(len(b)) {
				return nil, fmt.Errorf("terrain: tiff tag %d value out of range", tag)
			}
			data = b[vo : vo+total]
		}
		t.entries[tag] = ifdEntry{typ: typ, count: count, data: data}
	}
	return t, nil
}

// ReadTIFF reads a GeoTIFF file. See DecodeTIFF.
func ReadTIFF(path string) (*Raster, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	r, err := DecodeTIFF(b)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return r, nil
}

// DecodeTIFF decodes a classic (non-Big) TIFF holding one band of float32
// samples, tiled or stripped, with compression none, LZW (5) or deflate
// (8, 32946) and predictor 1 or 3 (floating point). Georeferencing comes from
// ModelPixelScale and ModelTiepoint (geographic degrees, PixelIsArea).
func DecodeTIFF(b []byte) (*Raster, error) {
	t, err := parseTIFF(b)
	if err != nil {
		return nil, err
	}
	get := func(tag uint16, def uint64) uint64 {
		if err != nil {
			return 0
		}
		var v uint64
		v, err = t.uint1(tag, def)
		return v
	}
	w, h := int(get(tagWidth, 0)), int(get(tagHeight, 0))
	bits, fmtv, spp := get(tagBits, 1), get(tagSampleFmt, 1), get(tagSamples, 1)
	comp, pred, planar := get(tagCompression, 1), get(tagPredictor, 1), get(tagPlanar, 1)
	tw, th := int(get(tagTileW, 0)), int(get(tagTileH, 0))
	if err != nil {
		return nil, err
	}
	if w <= 0 || h <= 0 || w > 1<<16 || h > 1<<16 {
		return nil, fmt.Errorf("terrain: tiff size %dx%d unsupported", w, h)
	}
	if bits != 32 || fmtv != 3 {
		return nil, fmt.Errorf("terrain: tiff must be float32 (bits %d, sample format %d)", bits, fmtv)
	}
	if spp != 1 || planar != 1 {
		return nil, fmt.Errorf("terrain: tiff must be one band, chunky (samples %d, planar %d)", spp, planar)
	}
	if pred != 1 && pred != 3 {
		return nil, fmt.Errorf("terrain: tiff predictor %d unsupported", pred)
	}
	if comp != 1 && comp != 5 && comp != 8 && comp != 32946 {
		return nil, fmt.Errorf("terrain: tiff compression %d unsupported", comp)
	}
	r := &Raster{W: w, H: h, Data: make([]float32, w*h)}
	if err := t.georef(r); err != nil {
		return nil, err
	}

	var offs, counts []uint64
	var cw, ch, across int
	tiled := tw > 0 || th > 0
	if tiled {
		if tw <= 0 || th <= 0 {
			return nil, fmt.Errorf("terrain: tiff has an incomplete tile size")
		}
		cw, ch = tw, th
		across = (w + tw - 1) / tw
		offs, _, err = t.uints(tagTileOffs)
		if err == nil {
			counts, _, err = t.uints(tagTileCounts)
		}
	} else {
		cw = w
		rps := int(get(tagRowsPerStr, uint64(h)))
		if err != nil {
			return nil, err
		}
		if rps <= 0 || rps > h {
			rps = h
		}
		ch, across = rps, 1
		offs, _, err = t.uints(tagStripOffs)
		if err == nil {
			counts, _, err = t.uints(tagStripCounts)
		}
	}
	if err != nil {
		return nil, err
	}
	down := (h + ch - 1) / ch
	if len(offs) != across*down || len(counts) != len(offs) {
		return nil, fmt.Errorf("terrain: tiff has %d offsets and %d byte counts, want %d", len(offs), len(counts), across*down)
	}
	for k := range offs {
		tx, ty := k%across, k/across
		rows := ch
		if !tiled && (ty+1)*ch > h {
			rows = h - ty*ch
		}
		if offs[k]+counts[k] > uint64(len(b)) {
			return nil, fmt.Errorf("terrain: tiff chunk %d lies outside the file", k)
		}
		raw := b[offs[k] : offs[k]+counts[k]]
		want := cw * rows * 4
		dec, err := decompress(uint16(comp), raw, want)
		if err != nil {
			return nil, fmt.Errorf("terrain: tiff chunk %d: %w", k, err)
		}
		for y := 0; y < rows; y++ {
			py := ty*ch + y
			if py >= h {
				break
			}
			row := dec[y*cw*4 : (y+1)*cw*4]
			if pred == 3 {
				undoFloatPredictor(row)
			}
			for x := 0; x < cw; x++ {
				px := tx*cw + x
				if px >= w {
					break
				}
				var bitsv uint32
				if pred == 3 {
					bitsv = uint32(row[x])<<24 | uint32(row[cw+x])<<16 | uint32(row[2*cw+x])<<8 | uint32(row[3*cw+x])
				} else {
					bitsv = t.bo.Uint32(row[4*x:])
				}
				r.Data[py*w+px] = math.Float32frombits(bitsv)
			}
		}
	}
	return r, nil
}

// undoFloatPredictor reverses TIFF predictor 3 on one row in place: byte-wise
// differencing, leaving four byte planes (most significant first).
func undoFloatPredictor(row []byte) {
	for i := 1; i < len(row); i++ {
		row[i] += row[i-1]
	}
}

func decompress(comp uint16, raw []byte, want int) ([]byte, error) {
	var out []byte
	switch comp {
	case 1:
		out = raw
	case 5:
		var err error
		if out, err = lzwDecode(raw, want); err != nil {
			return nil, err
		}
	default:
		zr, err := zlib.NewReader(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		out = make([]byte, want)
		if _, err := io.ReadFull(zr, out); err != nil {
			return nil, fmt.Errorf("deflate: %w", err)
		}
	}
	if len(out) < want {
		return nil, fmt.Errorf("decoded %d bytes, want %d", len(out), want)
	}
	return out[:want:want], nil
}

func (t *tiffFile) georef(r *Raster) error {
	sc, err := t.doubles(tagPixelScale, 2)
	if err != nil {
		return err
	}
	tp, err := t.doubles(tagTiepoint, 6)
	if err != nil {
		return err
	}
	if sc[0] <= 0 || math.Abs(sc[0]-sc[1]) > sc[0]*1e-6 {
		return fmt.Errorf("terrain: tiff pixels are not square (scale %v x %v)", sc[0], sc[1])
	}
	r.PixelDeg = sc[0]
	r.OriginLon = tp[3] - tp[0]*sc[0]
	r.OriginLat = tp[4] + tp[1]*sc[1]
	if e, ok := t.entries[tagNoData]; ok && e.typ == 2 {
		s := strings.TrimSpace(strings.TrimRight(string(e.data), "\x00"))
		v, err := strconv.ParseFloat(s, 32)
		if err != nil {
			return fmt.Errorf("terrain: tiff nodata %q: %w", s, err)
		}
		r.NoData, r.HasNoData = float32(v), true
	}
	return nil
}
