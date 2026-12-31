package terrain

import (
	"encoding/binary"
	"errors"
	"math/bits"
)

// TRN2 is TRN1 with its cells coded far smaller: the same 56-byte header under
// the magic "TRN2", then an adaptive binary range coder (as in LZMA) over what
// each cell differs from a guess. The guess is a weighted mean of the slopes
// that lead to the cell from the west and the north; the coder's contexts are
// how far off the guesses beside it were. The heights are the same to the last
// bit. public/js/terrain/format.js holds the reader.

// packCtx is the number of contexts: 16 classes of error times 32 for the
// number of bits, then 16 for each class and number of bits.
const packCtx = 512 + 16*20*16

var packSteps = [15]int{0, 1, 2, 3, 5, 7, 10, 14, 20, 28, 40, 60, 90, 140, 260}

// cellGuess gives the guess for cell (x, y) and the context of its error.
func cellGuess(q, e []int, w, x, y int) (guess, ctx int) {
	at := func(a []int, dx, dy, or int) int {
		if x+dx < 0 || x+dx >= w || y+dy < 0 {
			return or
		}
		return a[(y+dy)*w+x+dx]
	}
	n := at(q, 0, -1, 0)
	west := at(q, -1, 0, n)
	n = at(q, 0, -1, west)
	nw := at(q, -1, -1, n)
	ne := at(q, 1, -1, n)
	ww := at(q, -2, 0, west)
	nne := at(q, 1, -2, ne)
	guess = (4*(west+n-nw) + 2*(west+ne-n) + 2*west - ww + n + ne - nne + 4) >> 3
	up := at(e, 0, -1, 0)
	s := 2*abs(at(e, -1, 0, 0)) + 2*abs(up) + abs(at(e, 1, -1, up)) + abs(at(e, -1, -1, up))
	for ctx < 15 && s > packSteps[ctx] {
		ctx++
	}
	return guess, ctx
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

// Pack turns TRN1 bytes into TRN2 bytes.
func Pack(trn1 []byte) ([]byte, error) {
	g, err := Decode(trn1)
	if err != nil {
		return nil, err
	}
	q := make([]int, len(g.Z))
	raw := make([]uint16, len(g.Z))
	n, data := len(q), trn1[HeaderSize:]
	for i := range raw {
		z := uint16(data[i]) | uint16(data[n+i])<<8
		raw[i] = predict(raw, g.W, i) + (z>>1 ^ -(z & 1))
		q[i] = int(raw[i])
	}
	c := newRangeEncoder(packCtx)
	e := make([]int, n)
	for i := range q {
		guess, ctx := cellGuess(q, e, g.W, i%g.W, i/g.W)
		d := q[i] - guess
		e[i] = d
		z := 2 * d
		if d < 0 {
			z = -2*d - 1
		}
		// the number of bits, then the bits under the highest: three in context
		k := bits.Len(uint(z+1)) - 1
		c.tree(ctx*32, k, 5)
		low, top := z+1-1<<k, min(k, 3)
		c.tree(512+(ctx*20+k)*16, low>>(k-top), top)
		c.raw(low&(1<<(k-top)-1), k-top)
	}
	out := append([]byte("TRN2"), trn1[4:HeaderSize]...)
	return append(out, c.end()...), nil
}

// unpack turns TRN2 bytes back into TRN1 bytes.
func unpack(b []byte) ([]byte, error) {
	le := binary.LittleEndian
	w, h := int(le.Uint16(b[6:])), int(le.Uint16(b[8:]))
	n := w * h
	if n == 0 || n > 8*(len(b)-HeaderSize)*64 {
		return nil, errors.New("terrain: TRN2 size does not match")
	}
	d := newRangeDecoder(b[HeaderSize:], packCtx)
	q, e := make([]int, n), make([]int, n)
	out := append(append([]byte("TRN1"), b[4:HeaderSize]...), make([]byte, 2*n)...)
	cells := make([]uint16, n)
	for i := range q {
		guess, ctx := cellGuess(q, e, w, i%w, i/w)
		k := d.tree(ctx*32, 5)
		if k > 18 {
			return nil, errors.New("terrain: TRN2 cell")
		}
		top := min(k, 3)
		low := d.tree(512+(ctx*20+k)*16, top)<<(k-top) | d.raw(k-top)
		z := 1<<k + low - 1
		e[i] = z>>1 ^ -(z & 1)
		q[i] = guess + e[i]
		cells[i] = uint16(q[i])
		r := cells[i] - predict(cells, w, i)
		f := r<<1 ^ uint16(int16(r)>>15)
		out[HeaderSize+i], out[HeaderSize+n+i] = byte(f), byte(f>>8)
	}
	return out, nil
}

// rangeEncoder and rangeDecoder are the adaptive binary range coder of LZMA:
// 12-bit probabilities, each following the bits of its context.
type rangeEncoder struct {
	low     uint64
	width   uint32
	cache   byte
	pending int
	out     []byte
	p       []uint16
}

func evenOdds(n int) []uint16 {
	p := make([]uint16, n)
	for i := range p {
		p[i] = 2048
	}
	return p
}

func newRangeEncoder(n int) *rangeEncoder {
	return &rangeEncoder{width: 1<<32 - 1, pending: 1, p: evenOdds(n)}
}

func (c *rangeEncoder) shift() {
	if c.low < 0xff000000 || c.low > 0xffffffff {
		carry, b := byte(c.low>>32), c.cache
		for ; c.pending > 0; c.pending-- {
			c.out = append(c.out, b+carry)
			b = 255
		}
		c.cache = byte(c.low >> 24)
	}
	c.pending++
	c.low = c.low & 0xffffff << 8
}

func (c *rangeEncoder) fill() {
	for c.width < 1<<24 {
		c.width <<= 8
		c.shift()
	}
}

func (c *rangeEncoder) bit(ctx, b int) {
	p := c.p[ctx]
	r := c.width >> 12 * uint32(p)
	if b == 0 {
		c.width = r
		c.p[ctx] += (4096 - p) >> 5
	} else {
		c.low += uint64(r)
		c.width -= r
		c.p[ctx] -= p >> 5
	}
	c.fill()
}

func (c *rangeEncoder) raw(v, k int) {
	for k--; k >= 0; k-- {
		c.width >>= 1
		if v>>k&1 == 1 {
			c.low += uint64(c.width)
		}
		c.fill()
	}
}

func (c *rangeEncoder) tree(ctx, v, k int) {
	m := 1
	for k--; k >= 0; k-- {
		b := v >> k & 1
		c.bit(ctx+m, b)
		m = 2*m + b
	}
}

func (c *rangeEncoder) end() []byte {
	for range 5 {
		c.shift()
	}
	return c.out[1:]
}

type rangeDecoder struct {
	in          []byte
	at          int
	code, width uint32
	p           []uint16
}

func newRangeDecoder(in []byte, n int) *rangeDecoder {
	d := &rangeDecoder{in: in, width: 1<<32 - 1, p: evenOdds(n)}
	for range 4 {
		d.next()
	}
	return d
}

func (d *rangeDecoder) next() {
	d.code <<= 8
	if d.at < len(d.in) {
		d.code |= uint32(d.in[d.at])
		d.at++
	}
}

func (d *rangeDecoder) fill() {
	for d.width < 1<<24 {
		d.width <<= 8
		d.next()
	}
}

func (d *rangeDecoder) bit(ctx int) int {
	p := d.p[ctx]
	r := d.width >> 12 * uint32(p)
	b := 0
	if d.code < r {
		d.width = r
		d.p[ctx] += (4096 - p) >> 5
	} else {
		b = 1
		d.code -= r
		d.width -= r
		d.p[ctx] -= p >> 5
	}
	d.fill()
	return b
}

func (d *rangeDecoder) raw(k int) (v int) {
	for ; k > 0; k-- {
		d.width >>= 1
		b := 0
		if d.code >= d.width {
			b = 1
			d.code -= d.width
		}
		v = 2*v + b
		d.fill()
	}
	return v
}

func (d *rangeDecoder) tree(ctx, k int) int {
	m := 1
	for range k {
		m = 2*m + d.bit(ctx+m)
	}
	return m - 1<<k
}
