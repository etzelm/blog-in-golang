package grib2

import (
	"bytes"
	"compress/gzip"
	"compress/zlib"
	"encoding/binary"
	"hash/crc32"
	"math"
)

// msg describes a synthetic GRIB2 message. Zero values give a valid message
// with a 40 x 30 grid, 16 bit PNG and filter 0.
type msg struct {
	disc, cat, num uint8
	ni, nj         int
	la1, lo1       float64 // centre of first point, degrees
	dx, dy         float64
	ref            float32
	e, d           int
	bits           int
	vals           []uint16 // raw X, ni*nj (default: pattern)
	filter         func(y int) byte
	idatChunk      int // split IDAT into pieces of this size (0: one chunk)
}

func (m *msg) fill() {
	if m.disc == 0 && m.cat == 0 && m.num == 0 {
		m.disc, m.cat, m.num = 209, 3, 57
	}
	if m.ni == 0 {
		m.ni, m.nj = 40, 30
	}
	if m.dx == 0 {
		m.dx, m.dy = 0.01, 0.01
	}
	if m.la1 == 0 {
		m.la1, m.lo1 = 54.995, 230.005
	}
	if m.bits == 0 {
		m.bits = 16
	}
	if m.vals == nil {
		m.vals = pattern(m.ni, m.nj, m.bits)
	}
	if m.filter == nil {
		m.filter = func(int) byte { return 0 }
	}
}

// pattern gives each cell a distinct, deterministic raw value.
func pattern(ni, nj, bits int) []uint16 {
	v := make([]uint16, ni*nj)
	for y := 0; y < nj; y++ {
		for x := 0; x < ni; x++ {
			n := uint32(y*131+x*17+(y*x)%7) * 2654435761
			if bits == 8 {
				v[y*ni+x] = uint16(n >> 24)
			} else {
				v[y*ni+x] = uint16(n >> 16)
			}
		}
	}
	return v
}

func u32(v uint32) []byte { b := make([]byte, 4); binary.BigEndian.PutUint32(b, v); return b }
func u16(v uint16) []byte { b := make([]byte, 2); binary.BigEndian.PutUint16(b, v); return b }

func sm32(deg float64) []byte {
	v := int64(math.Round(deg * 1e6))
	if v < 0 {
		return u32(uint32(-v) | 0x80000000)
	}
	return u32(uint32(v))
}

func section(n byte, body ...[]byte) []byte {
	b := []byte{0, 0, 0, 0, n}
	for _, x := range body {
		b = append(b, x...)
	}
	binary.BigEndian.PutUint32(b, uint32(len(b)))
	return b
}

func cat(parts ...[]byte) []byte {
	var out []byte
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

func sec1() []byte {
	return section(1, u16(161), u16(0), []byte{255, 1, 3}, u16(2026), []byte{12, 27, 1, 4, 38, 2, 7})
}

func (m *msg) sec3() []byte {
	la2 := m.la1 - float64(m.nj-1)*m.dy
	lo2 := math.Mod(m.lo1+float64(m.ni-1)*m.dx, 360)
	return section(3, []byte{0}, u32(uint32(m.ni*m.nj)), []byte{0, 0}, u16(0),
		[]byte{2, 1}, u32(6371229), []byte{1}, u32(6378137), []byte{1}, u32(6356752),
		u32(uint32(m.ni)), u32(uint32(m.nj)), u32(1), u32(1000000),
		sm32(m.la1), sm32(m.lo1), []byte{0x30}, sm32(la2), sm32(lo2),
		u32(uint32(math.Round(m.dx*1e6))), u32(uint32(math.Round(m.dy*1e6))), []byte{0})
}

func (m *msg) sec4() []byte {
	return section(4, u16(0), u16(0), []byte{m.cat, m.num, 2, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0},
		[]byte{1, 0, 0, 0, 0, 0}, []byte{255, 0, 0, 0, 0, 0})
}

func signMag16Bytes(v int) []byte {
	if v < 0 {
		return u16(uint16(-v) | 0x8000)
	}
	return u16(uint16(v))
}

func (m *msg) sec5() []byte {
	return section(5, u32(uint32(m.ni*m.nj)), u16(41), u32(math.Float32bits(m.ref)),
		signMag16Bytes(m.e), signMag16Bytes(m.d), []byte{byte(m.bits), 0})
}

func (m *msg) sec7() []byte {
	return section(7, encodePNG(m.ni, m.nj, m.bits, m.vals, m.filter, m.idatChunk))
}

func sec6() []byte { return section(6, []byte{255}) }

// assemble joins sections into a message with a correct indicator length.
func assemble(disc byte, secs ...[]byte) []byte {
	body := cat(secs...)
	b := append([]byte("GRIB"), 0, 0, disc, 2)
	b = append(b, 0, 0, 0, 0, 0, 0, 0, 0)
	binary.BigEndian.PutUint64(b[8:], uint64(16+len(body)+4))
	b = append(b, body...)
	return append(b, "7777"...)
}

func (m msg) build() []byte {
	m.fill()
	return assemble(m.disc, sec1(), m.sec3(), m.sec4(), m.sec5(), sec6(), m.sec7())
}

func gz(b []byte) *bytes.Reader {
	var buf bytes.Buffer
	w := gzip.NewWriter(&buf)
	w.Write(b)
	w.Close()
	return bytes.NewReader(buf.Bytes())
}

func pngChunk(typ string, body []byte) []byte {
	b := cat(u32(uint32(len(body))), []byte(typ), body)
	return append(b, u32(crc32.ChecksumIEEE(b[4:]))...)
}

func pngHeader(w, h, depth int) []byte {
	return pngChunk("IHDR", cat(u32(uint32(w)), u32(uint32(h)), []byte{byte(depth), 0, 0, 0, 0}))
}

// filterRow applies PNG filter ft to raw given the previous raw row.
func filterRow(ft byte, raw, prev []byte, bpp int) []byte {
	out := make([]byte, len(raw))
	for i := range raw {
		var a, b, c byte
		if i >= bpp {
			a, c = raw[i-bpp], prev[i-bpp]
		}
		b = prev[i]
		switch ft {
		case 0:
			out[i] = raw[i]
		case 1:
			out[i] = raw[i] - a
		case 2:
			out[i] = raw[i] - b
		case 3:
			out[i] = raw[i] - byte((int(a)+int(b))/2)
		case 4:
			out[i] = raw[i] - paeth(a, b, c)
		}
	}
	return out
}

func zlibRows(w, h, bits int, vals []uint16, filter func(int) byte) []byte {
	bpp := bits / 8
	prev := make([]byte, w*bpp)
	var raw bytes.Buffer
	for y := 0; y < h; y++ {
		row := make([]byte, w*bpp)
		for x := 0; x < w; x++ {
			v := vals[y*w+x]
			if bpp == 1 {
				row[x] = byte(v)
			} else {
				row[2*x], row[2*x+1] = byte(v>>8), byte(v)
			}
		}
		ft := filter(y)
		raw.WriteByte(ft)
		if ft > 4 {
			raw.Write(row)
		} else {
			raw.Write(filterRow(ft, row, prev, bpp))
		}
		prev = row
	}
	var z bytes.Buffer
	zw := zlib.NewWriter(&z)
	zw.Write(raw.Bytes())
	zw.Close()
	return z.Bytes()
}

func encodePNG(w, h, bits int, vals []uint16, filter func(int) byte, chunk int) []byte {
	z := zlibRows(w, h, bits, vals, filter)
	out := cat(pngSignature, pngHeader(w, h, bits), pngChunk("tEXt", []byte("k\x00v")))
	if chunk <= 0 {
		chunk = len(z)
	}
	for i := 0; i < len(z); i += chunk {
		j := i + chunk
		if j > len(z) {
			j = len(z)
		}
		out = append(out, pngChunk("IDAT", z[i:j])...)
	}
	return append(out, pngChunk("IEND", nil)...)
}
