package grib2

import (
	"encoding/binary"
	"math"
	"math/bits"
	"slices"
)

// missing marks a packed value that stands for no data.
const missing = math.MinInt64

// packing holds data representation template 5.0, 5.2 or 5.3.
type packing struct {
	count     int // packed values
	reference float64
	scale     float64 // 2^E
	div       float64 // 10^D
	bits      int     // bits per value (5.0) or per group reference

	// complex packing only
	groups              int
	missMode            int
	widthRef, widthBits int
	lenRef, lenInc      int64
	lenBits             int
	lastLen             int64
	order               int // spatial differencing, 0 for none
	octets              int // size of each number that starts the differences
}

func parsePacking(sec []byte) (*packing, error) {
	if len(sec) < 21 {
		return nil, corrupt("section 5 too short (%d)", len(sec))
	}
	t := be16(sec[9:])
	switch t {
	case 0, 2, 3:
	default:
		return nil, unsupported("data representation template 5.%d (only 5.0, 5.2 and 5.3)", t)
	}
	if want := map[uint16]int{0: 21, 2: 47, 3: 49}[t]; len(sec) != want {
		return nil, corrupt("section 5.%d length %d, want %d", t, len(sec), want)
	}
	count := be32(sec[5:])
	ref := float64(math.Float32frombits(be32(sec[11:])))
	e, d := signMag16(be16(sec[15:])), signMag16(be16(sec[17:]))
	if count > maxPoints {
		return nil, corrupt("%d packed values", count)
	}
	if math.IsNaN(ref) || math.IsInf(ref, 0) {
		return nil, corrupt("non-finite reference value")
	}
	if e < -60 || e > 60 || d < -30 || d > 30 {
		return nil, corrupt("scale factors E=%d D=%d out of range", e, d)
	}
	p := &packing{
		count: int(count), reference: ref,
		scale: math.Ldexp(1, e), div: math.Pow(10, float64(d)), bits: int(sec[19]),
	}
	if p.bits > 32 {
		return nil, corrupt("%d bits per value", p.bits)
	}
	if t == 0 {
		return p, nil
	}
	if sec[21] != 1 {
		return nil, unsupported("group splitting method %d", sec[21])
	}
	p.missMode = int(sec[22])
	p.groups = int(be32(sec[31:]))
	p.widthRef, p.widthBits = int(sec[35]), int(sec[36])
	p.lenRef, p.lenInc, p.lastLen = int64(be32(sec[37:])), int64(sec[41]), int64(be32(sec[42:]))
	p.lenBits = int(sec[46])
	if p.missMode > 2 {
		return nil, unsupported("missing value management %d", p.missMode)
	}
	if p.groups == 0 {
		// NCEP writes a constant field this way: all values are the reference.
		p.bits = 0
		return p, nil
	}
	if p.groups > max(p.count, 1) {
		return nil, corrupt("%d groups for %d values", p.groups, p.count)
	}
	if p.widthBits > 32 || p.lenBits > 32 {
		return nil, corrupt("group headers of %d and %d bits", p.widthBits, p.lenBits)
	}
	if t == 3 {
		p.order, p.octets = int(sec[47]), int(sec[48])
		if p.order != 1 && p.order != 2 {
			return nil, unsupported("spatial differencing of order %d", p.order)
		}
		if p.octets > 4 {
			return nil, corrupt("%d octets for the first differences", p.octets)
		}
	}
	return p, nil
}

func (p *packing) value(x int64) float64 {
	if x == missing {
		return math.NaN()
	}
	return (p.reference + float64(x)*p.scale) / p.div
}

// valuesAt returns the values at the grid point numbers need, in any order.
// Missing values are NaN.
func (f *field) valuesAt(npts int, need []int) ([]float64, error) {
	p, err := parsePacking(f.repr)
	if err != nil {
		return nil, err
	}
	// Work in ascending grid order.
	order := make([]int, len(need))
	for i := range order {
		order[i] = i
	}
	slices.SortFunc(order, func(a, b int) int { return need[a] - need[b] })
	at := make([]int, len(need)) // places among the packed values, -1 for masked
	for k, i := range order {
		at[k] = need[i]
	}
	packed := npts
	if f.bitmap != nil {
		if packed, err = rank(f.bitmap, npts, at); err != nil {
			return nil, err
		}
	}
	if packed != p.count {
		return nil, corrupt("section 5 has %d values, the grid needs %d", p.count, packed)
	}
	raw := make([]int64, len(at))
	unpack := p.unpackSimple
	if p.groups > 0 {
		unpack = p.unpackComplex
	}
	if err := unpack(f.data, at, raw); err != nil {
		return nil, err
	}
	out := make([]float64, len(need))
	for k, i := range order {
		out[i] = p.value(raw[k])
	}
	return out, nil
}

// rank replaces the ascending grid point numbers in at by the number of set
// bits before each, or -1 where the bit is clear. It returns the total count.
func rank(bitmap []byte, npts int, at []int) (int, error) {
	if len(bitmap) < (npts+7)/8 {
		return 0, corrupt("bitmap has %d bytes for %d points", len(bitmap), npts)
	}
	total, k := 0, 0
	for base := 0; base < npts; base += 64 {
		n := min(64, npts-base)
		// Bits of the word, first point on top, zeros after the last point.
		w := readBits(bitmap, base, n) << (64 - n)
		for ; k < len(at) && at[k] < base+64; k++ {
			o := at[k] - base
			if w<<o>>63 == 0 {
				at[k] = -1
			} else {
				at[k] = total + bits.OnesCount64(w>>(64-o))
			}
		}
		total += bits.OnesCount64(w)
	}
	return total, nil
}

// readBits reads n bits (0 to 64) starting at bit pos. n over 57 needs pos on a
// byte boundary. Bits past the end of b read as zero.
func readBits(b []byte, pos, n int) uint64 {
	if n == 0 {
		return 0
	}
	var w uint64
	if i := pos >> 3; i+8 <= len(b) {
		w = binary.BigEndian.Uint64(b[i:])
	} else {
		for k := range 8 {
			w <<= 8
			if i+k < len(b) {
				w |= uint64(b[i+k])
			}
		}
	}
	return w << (pos & 7) >> (64 - n)
}

// unpackSimple reads template 7.0 values straight from their places.
func (p *packing) unpackSimple(data []byte, at []int, raw []int64) error {
	if len(data) < (p.count*p.bits+7)/8 {
		return corrupt("%d data bytes for %d values of %d bits", len(data), p.count, p.bits)
	}
	for k, i := range at {
		raw[k] = missing
		if i >= 0 {
			raw[k] = int64(readBits(data, i*p.bits, p.bits))
		}
	}
	return nil
}

// groupReader steps through the references, widths and lengths of the groups.
type groupReader struct {
	p                        *packing
	data                     []byte
	refPos, widthPos, lenPos int // bit positions of the next group
	left                     int
	ref, length              int64 // the current group
	width                    int
}

// groupHeaders places a reader on the first group. The packed values start at
// bit end.
func (p *packing) groupHeaders(data []byte, pos int) (r groupReader, end int) {
	align := func(n int) int { return (n + 7) &^ 7 }
	r = groupReader{p: p, data: data, left: p.groups, refPos: pos}
	r.widthPos = align(r.refPos + p.groups*p.bits)
	r.lenPos = align(r.widthPos + p.groups*p.widthBits)
	return r, align(r.lenPos + p.groups*p.lenBits)
}

func (r *groupReader) next() bool {
	if r.left == 0 {
		return false
	}
	p := r.p
	r.left--
	r.ref = int64(readBits(r.data, r.refPos, p.bits))
	r.width = p.widthRef + int(readBits(r.data, r.widthPos, p.widthBits))
	r.length = p.lenRef + p.lenInc*int64(readBits(r.data, r.lenPos, p.lenBits))
	if r.left == 0 {
		r.length = p.lastLen
	}
	r.refPos += p.bits
	r.widthPos += p.widthBits
	r.lenPos += p.lenBits
	return true
}

// unpackComplex reads template 7.2 and 7.3 values. at is ascending apart from
// the masked places. Differences add up from the first value on, so it runs
// through all values up to the last one asked for, but stores only those.
func (p *packing) unpackComplex(data []byte, at []int, raw []int64) error {
	s := summer{data: data, order: p.order, missMode: p.missMode}
	if p.order > 0 {
		// The first values and the smallest difference lead the section.
		n := p.octets * 8
		for i := range p.order {
			s.first[i] = int64(readBits(data, i*n, n))
		}
		s.least = int64(readBits(data, p.order*n, n))
		if n > 0 && s.least>>(n-1) != 0 {
			s.least = -(s.least & (1<<(n-1) - 1))
		}
	}
	head, end := p.groupHeaders(data, (p.order+min(p.order, 1))*p.octets*8)
	if end > len(data)*8 {
		return corrupt("group headers run past the data section")
	}
	s.pos = end

	// Check all group sizes first, so the loops below stay inside the data.
	var sum int64
	for r := head; r.next(); {
		sum += r.length
		if r.width > 32 || sum > int64(p.count) {
			return corrupt("group of %d values with %d bits", r.length, r.width)
		}
		end += int(r.length) * r.width
	}
	if sum != int64(p.count) || end > len(data)*8 {
		return corrupt("groups hold %d values up to bit %d, want %d in %d", sum, end, p.count, len(data)*8)
	}

	k := 0
	for ; k < len(at) && at[k] < 0; k++ {
		raw[k] = missing
	}
	i := 0 // values done
	for r := head; k < len(at) && r.next(); {
		s.startGroup(r.ref, r.width, p.bits)
		for stop := i + int(r.length); i < stop && k < len(at); {
			n := min(stop, at[k]+1) - i
			s.run(n)
			i += n
			for ; k < len(at) && at[k] < i; k++ {
				raw[k] = s.x
				if at[k] < 0 || s.gap {
					raw[k] = missing
				}
			}
		}
	}
	return nil
}

// summer adds up the packed values in order.
type summer struct {
	data     []byte
	pos      int // bit position of the next value
	order    int
	missMode int
	first    [2]int64 // the first values, as many as order
	least    int64    // smallest difference, added to all

	ref   int64 // the current group
	width int
	top   int64 // the packed number that means missing

	seen int   // how many of first are used
	x, d int64 // last value that is not missing, and the step to it
	gap  bool  // the last value is missing
}

func (s *summer) startGroup(ref int64, width, refBits int) {
	s.ref, s.width = ref, width
	if width == 0 {
		width = refBits // the group reference itself is the marker
	}
	s.top = 1<<width - 1
}

// run reads the next n values of the group.
func (s *summer) run(n int) {
	for ; n > 0 && (s.missMode != 0 || s.seen < s.order); n-- {
		s.one()
	}
	if n == 0 {
		return
	}
	last := s.pos + (n-1)*s.width
	if s.order == 0 {
		s.x = s.ref + int64(readBits(s.data, last, s.width))
		s.pos = last + s.width
		return
	}
	if last>>3+8 > len(s.data) {
		for ; n > 0; n-- {
			s.one()
		}
		return
	}
	// The hot loops. A shift by 64, for width 0, gives 0.
	data, pos, w, x, d := s.data, s.pos, s.width, s.x, s.d
	down, add := uint(64-w), s.ref+s.least
	if s.order == 1 {
		for ; n > 0; n-- {
			x += int64(binary.BigEndian.Uint64(data[pos>>3:])<<(pos&7)>>down) + add
			pos += w
		}
	} else {
		for ; n > 0; n-- {
			d += int64(binary.BigEndian.Uint64(data[pos>>3:])<<(pos&7)>>down) + add
			x += d
			pos += w
		}
	}
	s.pos, s.x, s.d = pos, x, d
}

// one reads a single value, which may be missing.
func (s *summer) one() {
	v := int64(readBits(s.data, s.pos, s.width))
	s.pos += s.width
	mark := v
	if s.width == 0 {
		mark = s.ref
	}
	s.gap = s.missMode >= 1 && mark == s.top || s.missMode == 2 && mark == s.top-1
	if s.gap {
		return
	}
	v += s.ref
	switch {
	case s.seen < s.order:
		// The packed number here is a filler, the value itself came first.
		s.d = s.first[s.seen] - s.x
		s.x = s.first[s.seen]
		s.seen++
	case s.order == 0:
		s.x = v
	case s.order == 1:
		s.x += v + s.least
	default:
		s.d += v + s.least
		s.x += s.d
	}
}
