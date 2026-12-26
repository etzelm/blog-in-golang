package terrain

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"math"
	"sort"
)

// ---- LZW encoder (TIFF flavour, early change) ----

type bitWriter struct {
	buf []byte
	acc uint32
	n   uint
}

func (w *bitWriter) put(code int, width uint) {
	w.acc = w.acc<<width | uint32(code)
	w.n += width
	for w.n >= 8 {
		w.buf = append(w.buf, byte(w.acc>>(w.n-8)))
		w.n -= 8
	}
	w.acc &= 1<<w.n - 1
}

func (w *bitWriter) flush() []byte {
	if w.n > 0 {
		w.buf = append(w.buf, byte(w.acc<<(8-w.n)))
		w.n = 0
	}
	return w.buf
}

func lzwEncode(data []byte) []byte {
	var w bitWriter
	dict := map[[2]int]int{}
	next, width := 258, uint(9)
	widen := func() {
		switch next {
		case 512:
			width = 10
		case 1024:
			width = 11
		case 2048:
			width = 12
		}
	}
	w.put(256, width)
	cur := -1
	for _, b := range data {
		if cur < 0 {
			cur = int(b)
			continue
		}
		key := [2]int{cur, int(b)}
		if c, ok := dict[key]; ok {
			cur = c
			continue
		}
		w.put(cur, width)
		dict[key] = next
		next++
		widen()
		cur = int(b)
		if next == 4094 {
			w.put(256, width)
			dict = map[[2]int]int{}
			next, width = 258, 9
		}
	}
	if cur >= 0 {
		w.put(cur, width)
		next++
		widen()
	}
	w.put(257, width)
	return w.flush()
}

// ---- synthetic TIFF writer ----

type tent struct {
	typ   uint16
	count uint32
	data  []byte
}

func shorts(bo binary.ByteOrder, v ...int) tent {
	b := make([]byte, 2*len(v))
	for i, x := range v {
		bo.PutUint16(b[2*i:], uint16(x))
	}
	return tent{3, uint32(len(v)), b}
}

func longs(bo binary.ByteOrder, v ...uint64) tent {
	b := make([]byte, 4*len(v))
	for i, x := range v {
		bo.PutUint32(b[4*i:], uint32(x))
	}
	return tent{4, uint32(len(v)), b}
}

func dbls(bo binary.ByteOrder, v ...float64) tent {
	b := make([]byte, 8*len(v))
	for i, x := range v {
		bo.PutUint64(b[8*i:], math.Float64bits(x))
	}
	return tent{12, uint32(len(v)), b}
}

func ascii(s string) tent { return tent{2, uint32(len(s) + 1), append([]byte(s), 0)} }

type tspec struct {
	w, h     int
	data     []float32
	tile     int // 0 = stripped
	rps      int
	comp     int
	pred     int
	bo       binary.ByteOrder
	lon, lat float64
	pd       float64
	nodata   string
	drop     []uint16
	set      map[uint16]tent
	tiepoint []float64
}

func buildTIFF(s tspec) []byte {
	bo := s.bo
	if bo == nil {
		bo = binary.LittleEndian
	}
	if s.comp == 0 {
		s.comp = 1
	}
	if s.pred == 0 {
		s.pred = 1
	}
	cw, ch, across, down := s.w, s.rps, 1, 1
	if s.tile > 0 {
		cw, ch = s.tile, s.tile
		across, down = (s.w+cw-1)/cw, (s.h+ch-1)/ch
	} else {
		if ch == 0 {
			ch = s.h
		}
		down = (s.h + ch - 1) / ch
	}
	out := make([]byte, 8)
	var offs, cnts []uint64
	for k := 0; k < across*down; k++ {
		tx, ty := k%across, k/across
		rows := ch
		if s.tile == 0 && (ty+1)*ch > s.h {
			rows = s.h - ty*ch
		}
		raw := make([]byte, 0, cw*rows*4)
		for y := 0; y < rows; y++ {
			row := make([]byte, cw*4)
			for x := 0; x < cw; x++ {
				var v float32
				if px, py := tx*cw+x, ty*ch+y; px < s.w && py < s.h {
					v = s.data[py*s.w+px]
				}
				bits := math.Float32bits(v)
				if s.pred == 3 {
					for p := 0; p < 4; p++ {
						row[p*cw+x] = byte(bits >> (24 - 8*p))
					}
				} else {
					bo.PutUint32(row[4*x:], bits)
				}
			}
			if s.pred == 3 {
				for i := len(row) - 1; i > 0; i-- {
					row[i] -= row[i-1]
				}
			}
			raw = append(raw, row...)
		}
		switch s.comp {
		case 5:
			raw = lzwEncode(raw)
		case 8:
			var b bytes.Buffer
			zw := zlib.NewWriter(&b)
			zw.Write(raw)
			zw.Close()
			raw = b.Bytes()
		}
		offs = append(offs, uint64(len(out)))
		cnts = append(cnts, uint64(len(raw)))
		out = append(out, raw...)
	}
	ents := map[uint16]tent{
		tagWidth: longs(bo, uint64(s.w)), tagHeight: longs(bo, uint64(s.h)),
		tagBits: shorts(bo, 32), tagCompression: shorts(bo, s.comp), tagSamples: shorts(bo, 1),
		tagPlanar: shorts(bo, 1), tagPredictor: shorts(bo, s.pred), tagSampleFmt: shorts(bo, 3),
		tagPixelScale: dbls(bo, s.pd, s.pd, 0),
	}
	tp := s.tiepoint
	if tp == nil {
		tp = []float64{0, 0, 0, s.lon, s.lat, 0}
	}
	ents[tagTiepoint] = dbls(bo, tp...)
	if s.tile > 0 {
		ents[tagTileW], ents[tagTileH] = shorts(bo, s.tile), shorts(bo, s.tile)
		ents[tagTileOffs], ents[tagTileCounts] = longs(bo, offs...), longs(bo, cnts...)
	} else {
		ents[tagRowsPerStr] = longs(bo, uint64(ch))
		ents[tagStripOffs], ents[tagStripCounts] = longs(bo, offs...), longs(bo, cnts...)
	}
	if s.nodata != "" {
		ents[tagNoData] = ascii(s.nodata)
	}
	for _, d := range s.drop {
		delete(ents, d)
	}
	for k, v := range s.set {
		ents[k] = v
	}
	tags := make([]int, 0, len(ents))
	for k := range ents {
		tags = append(tags, int(k))
	}
	sort.Ints(tags)
	ifd := make([]byte, 2+12*len(tags)+4)
	bo.PutUint16(ifd, uint16(len(tags)))
	for i, tg := range tags {
		e := ents[uint16(tg)]
		p := ifd[2+12*i:]
		bo.PutUint16(p, uint16(tg))
		bo.PutUint16(p[2:], e.typ)
		bo.PutUint32(p[4:], e.count)
		if len(e.data) <= 4 {
			copy(p[8:], e.data)
		} else {
			if len(out)%2 == 1 {
				out = append(out, 0)
			}
			bo.PutUint32(p[8:], uint32(len(out)))
			out = append(out, e.data...)
		}
	}
	if len(out)%2 == 1 {
		out = append(out, 0)
	}
	ifdOff := len(out)
	out = append(out, ifd...)
	if bo == binary.BigEndian {
		copy(out, "MM")
	} else {
		copy(out, "II")
	}
	bo.PutUint16(out[2:], 42)
	bo.PutUint32(out[4:], uint32(ifdOff))
	return out
}

// ---- synthetic terrain ----

// makeRaster samples f at pixel centres.
func makeRaster(w, h int, lon, lat, pd float64, f func(lat, lon float64) float64) *Raster {
	r := &Raster{W: w, H: h, OriginLon: lon, OriginLat: lat, PixelDeg: pd, Data: make([]float32, w*h)}
	for j := 0; j < h; j++ {
		for i := 0; i < w; i++ {
			r.Data[j*w+i] = float32(f(lat-(float64(j)+0.5)*pd, lon+(float64(i)+0.5)*pd))
		}
	}
	return r
}

func rasterTIFF(r *Raster, comp, pred int) []byte {
	return buildTIFF(tspec{w: r.W, h: r.H, data: r.Data, comp: comp, pred: pred, tile: 64, lon: r.OriginLon, lat: r.OriginLat, pd: r.PixelDeg})
}

// cone returns an elevation function: apex height minus slope times distance.
func cone(p Proj, apexLat, apexLon, apexZ, slope, floor float64) func(lat, lon float64) float64 {
	ax, ay := p.XY(apexLat, apexLon)
	return func(lat, lon float64) float64 {
		x, y := p.XY(lat, lon)
		return math.Max(floor, apexZ-slope*math.Hypot(x-ax, y-ay))
	}
}
