package grib2

import (
	"math"
	"math/bits"
)

// missing2 is a packed value with the second missing marker.
const missing2 = missing + 1

// synth describes a synthetic message for DecodePoints. The zero value is a
// 40 x 30 lat/lon grid of temperatures at 850 mb with template 5.0.
type synth struct {
	prod     Product
	lambert  bool
	tmpl     int // data template 5.x
	order    int
	octets   int
	missMode int
	ref      float32
	e, d     int
	vals     []int64 // packed values of the unmasked points, or missing, missing2
	mask     []bool  // nil: no bitmap
	reuse    bool    // refer to the bitmap of an earlier field
}

const synNi, synNj = 40, 30

// wave gives n values that go up and down, some steps large.
func wave(n int) []int64 {
	v := make([]int64, n)
	for i := range v {
		v[i] = int64(3000+2500*math.Sin(float64(i)/9)) + int64(i*i%23)
	}
	return v
}

type bitWriter struct {
	b []byte
	n int
}

func (w *bitWriter) put(v int64, n int) {
	for i := n - 1; i >= 0; i-- {
		if w.n%8 == 0 {
			w.b = append(w.b, 0)
		}
		w.b[w.n/8] |= byte(v>>i&1) << (7 - w.n%8)
		w.n++
	}
}

func (w *bitWriter) align() { w.n = len(w.b) * 8 }

func bitsFor(v int64) int { return bits.Len64(uint64(v)) }

func (m *synth) sec3() []byte {
	if !m.lambert {
		return (&msg{ni: synNi, nj: synNj, la1: 60, lo1: 230, dx: 1, dy: 1}).sec3()
	}
	return lambertSection(synNi, synNj)
}

// lambertSection is the HRRR grid section with its own size and first corner.
func lambertSection(ni, nj int) []byte {
	return section(3, []byte{0}, u32(uint32(ni*nj)), []byte{0, 0}, u16(30),
		[]byte{6, 0}, u32(0), []byte{0}, u32(0), []byte{0}, u32(0),
		u32(uint32(ni)), u32(uint32(nj)), sm32(21.138123), sm32(237.280472), []byte{8},
		sm32(38.5), sm32(262.5), u32(3000000), u32(3000000), []byte{0, 0x40},
		sm32(38.5), sm32(38.5), sm32(0), sm32(0))
}

// prodSection is product template 4.0: 9 hours ahead, 850 mb.
func prodSection(p Product) []byte {
	return section(4, u16(0), u16(0), []byte{p.Category, p.Number, 2, 0, 96, 0, 0, 0, 1}, u32(9),
		[]byte{100, 0}, u32(85000), []byte{255, 0}, u32(0))
}

// fieldSections gives sections 4 to 7.
func (m *synth) fieldSections() []byte {
	repr, data := m.pack()
	bm := sec6()
	if m.reuse {
		bm = section(6, []byte{254})
	} else if m.mask != nil {
		var w bitWriter
		for _, on := range m.mask {
			if on {
				w.put(1, 1)
			} else {
				w.put(0, 1)
			}
		}
		bm = section(6, []byte{0}, w.b)
	}
	return cat(prodSection(m.prod), repr, bm, section(7, data))
}

func (m synth) build() []byte {
	if m.vals == nil {
		n := synNi * synNj
		for _, on := range m.mask {
			if !on {
				n--
			}
		}
		m.vals = wave(n)
	}
	return assemble(m.prod.Discipline, sec1(), m.sec3(), m.fieldSections())
}

// want is the value of every grid point.
func (m synth) want() []float64 {
	out := make([]float64, synNi*synNj)
	vals := m.vals
	if vals == nil {
		vals = wave(len(out))
	}
	k := 0
	for i := range out {
		out[i] = math.NaN()
		if m.mask == nil || m.mask[i] {
			if v := vals[k]; v != missing && v != missing2 {
				out[i] = (float64(m.ref) + float64(v)*math.Ldexp(1, m.e)) / math.Pow(10, float64(m.d))
			}
			k++
		}
	}
	return out
}

// pack returns sections 5 and the body of 7.
func (m *synth) pack() (repr, data []byte) {
	head := func(nbits int) []byte {
		return cat(u32(uint32(len(m.vals))), u16(uint16(m.tmpl)), u32(math.Float32bits(m.ref)),
			signMag16Bytes(m.e), signMag16Bytes(m.d), []byte{byte(nbits), 0})
	}
	var w bitWriter
	if m.tmpl == 0 {
		var top int64
		for _, v := range m.vals {
			top = max(top, v)
		}
		for _, v := range m.vals {
			w.put(v, bitsFor(top))
		}
		return section(5, head(bitsFor(top))), w.b
	}

	// Differences between the values that are there.
	v := append([]int64(nil), m.vals...)
	if m.order > 0 {
		var first []int64
		var x1, x2 int64
		least := int64(math.MaxInt64)
		for i, x := range v {
			if x == missing || x == missing2 {
				continue
			}
			if len(first) < m.order {
				first = append(first, x)
				v[i] = math.MaxInt64 // a filler, set below
			} else {
				v[i] = x - x1
				if m.order == 2 {
					v[i] = x - 2*x1 + x2
				}
				least = min(least, v[i])
			}
			x1, x2 = x, x1
		}
		for i, x := range v {
			if x == math.MaxInt64 {
				v[i] = 0
			} else if x != missing && x != missing2 {
				v[i] -= least
			}
		}
		for len(first) < m.order {
			first = append(first, 0)
		}
		for _, x := range first {
			w.put(x, 8*m.octets)
		}
		if least < 0 {
			least = -least | 1<<(8*m.octets-1)
		}
		w.put(least, 8*m.octets)
	}

	// Groups of 3 + 2k values, the last one takes the rest.
	const lenRef, lenInc, lenBits = 3, 2, 4
	type group struct {
		vals       []int64
		ref        int64
		width, len int
	}
	var gs []group
	var maxRef int64
	maxWidth := 0
	for i := 0; i < len(v); {
		k := len(gs) * 7 % 13
		n := lenRef + lenInc*k
		if n >= len(v)-i {
			n, k = len(v)-i, 0
		}
		g := group{vals: v[i : i+n], len: k, ref: missing}
		lo, hi := int64(math.MaxInt64), int64(math.MinInt64)
		marks := map[int64]bool{}
		for _, x := range g.vals {
			if x == missing || x == missing2 {
				marks[x] = true
			} else {
				lo, hi = min(lo, x), max(hi, x)
			}
		}
		switch {
		case lo > hi && len(marks) == 1: // the same marker all over
			g.ref = g.vals[0]
		case lo > hi:
			g.ref, g.width = 0, 2
		default:
			g.ref, g.width = lo, bitsFor(hi-lo)
			if len(marks) > 0 {
				g.width = bitsFor(hi - lo + int64(m.missMode))
			}
			if len(marks) == 0 && m.missMode > 0 && g.width > 0 {
				g.width = bitsFor(hi - lo + int64(m.missMode))
			}
			maxRef = max(maxRef, lo)
		}
		maxWidth = max(maxWidth, g.width)
		gs = append(gs, g)
		i += n
	}
	refBits, widthBits := bitsFor(maxRef+2), bitsFor(int64(maxWidth))
	mark := func(x int64, n int) int64 {
		if x == missing {
			return 1<<n - 1
		}
		return 1<<n - 2
	}
	for _, g := range gs {
		if g.ref == missing || g.ref == missing2 {
			w.put(mark(g.ref, refBits), refBits)
		} else {
			w.put(g.ref, refBits)
		}
	}
	w.align()
	for _, g := range gs {
		w.put(int64(g.width), widthBits)
	}
	w.align()
	for _, g := range gs {
		w.put(int64(g.len), lenBits)
	}
	w.align()
	for _, g := range gs {
		for _, x := range g.vals {
			if x == missing || x == missing2 {
				w.put(mark(x, g.width), g.width)
			} else {
				w.put(x-g.ref, g.width)
			}
		}
	}
	lastLen := 0
	if len(gs) > 0 {
		lastLen = len(gs[len(gs)-1].vals)
	}
	body := cat(head(refBits), []byte{1, byte(m.missMode)}, u32(math.Float32bits(9999)), u32(math.Float32bits(9998)),
		u32(uint32(len(gs))), []byte{0, byte(widthBits)}, u32(lenRef), []byte{lenInc}, u32(uint32(lastLen)), []byte{lenBits})
	if m.tmpl == 3 {
		body = append(body, byte(m.order), byte(m.octets))
	}
	return section(5, body), w.b
}
