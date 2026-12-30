package hdf5

import (
	"slices"
)

// maxGroup caps one merged read, unless a single part is larger.
const maxGroup = 8 << 20

// undefined is the HDF5 address for "not there".
const undefined = ^uint64(0)

// File is an open HDF5 file. It is not safe for concurrent use.
type File struct {
	r       ReaderAt
	lim     Limits
	eof     int64            // file size from the superblock
	head    []byte           // the first read
	reads   int              // ReadAt calls so far
	bytes   int64            // bytes asked for so far
	noSum   bool             // tests only: skip metadata checksums
	readErr error            // last error of the reader
	root    *header          // root group
	blocks  map[int64][]byte // cached blocks by number
}

// span is a part of the file.
type span struct{ off, n int64 }

// Reads returns the number of ReadAt calls and the bytes asked for so far.
func (f *File) Reads() (calls int, bytes int64) { return f.reads, f.bytes }

// fetch makes one ReadAt call. The answer may be short.
func (f *File) fetch(off, n int64) ([]byte, error) {
	if f.reads >= f.lim.MaxReads {
		return nil, tooLarge("more than %d reads", f.lim.MaxReads)
	}
	if n > f.lim.MaxBytes-f.bytes {
		return nil, tooLarge("more than %d bytes read", f.lim.MaxBytes)
	}
	f.reads++
	f.bytes += n
	b, err := f.r.ReadAt(off, n)
	f.readErr = err
	if err != nil {
		return nil, err
	}
	return b[:min(int64(len(b)), n)], nil
}

// fetchAll is fetch for a part inside the file: a short answer is an error.
func (f *File) fetchAll(off, n int64) ([]byte, error) {
	b, err := f.fetch(off, n)
	if err == nil && int64(len(b)) != n {
		return nil, corrupt("file ends inside %d+%d", off, n)
	}
	return b, err
}

// blockEnd is the end of block i, cut at the end of the file.
func (f *File) blockEnd(i int64) int64 { return min((i+1)*f.lim.Block, f.eof) }

// has reports whether block i needs no read.
func (f *File) has(i int64) bool {
	return f.blocks[i] != nil || f.blockEnd(i) <= int64(len(f.head))
}

// held returns the part if the head or the cached blocks hold all of it. The
// part must be inside the file.
func (f *File) held(off, n int64) ([]byte, bool) {
	if off+n <= int64(len(f.head)) {
		return f.head[off : off+n], true
	}
	first, last := off/f.lim.Block, (off+n-1)/f.lim.Block
	for i := first; i <= last; i++ {
		if !f.has(i) {
			return nil, false
		}
	}
	if b := f.blocks[first]; first == last && b != nil {
		from := off - first*f.lim.Block
		return b[from : from+n], true
	}
	out := make([]byte, 0, n)
	for pos := off; pos < off+n; {
		i := pos / f.lim.Block
		end := min(f.blockEnd(i), off+n)
		if b := f.blocks[i]; b != nil {
			out = append(out, b[pos-i*f.lim.Block:end-i*f.lim.Block]...)
		} else {
			out = append(out, f.head[pos:end]...)
		}
		pos = end
	}
	return out, true
}

// read returns n bytes at off. Small parts go through the block cache, larger
// ones are read as they are and not kept. The bytes must not be changed.
func (f *File) read(addr uint64, n int64) ([]byte, error) {
	if n < 0 || n > f.eof || addr > uint64(f.eof-n) {
		return nil, corrupt("part at %d+%d outside the file of %d bytes", addr, n, f.eof)
	}
	if n == 0 {
		return nil, nil
	}
	off := int64(addr)
	if b, ok := f.held(off, n); ok {
		return b, nil
	}
	if n > f.lim.Block {
		return f.fetchAll(off, n)
	}
	// at most two blocks: read those missing with one call
	first, last := off/f.lim.Block, (off+n-1)/f.lim.Block
	for f.has(first) {
		first++
	}
	for f.has(last) {
		last--
	}
	start := first * f.lim.Block
	b, err := f.fetchAll(start, f.blockEnd(last)-start)
	if err != nil {
		return nil, err
	}
	for i := first; i <= last; i++ {
		f.blocks[i] = b[i*f.lim.Block-start : f.blockEnd(i)-start]
	}
	b, _ = f.held(off, n)
	return b, nil
}

// readUpTo is read cut at the end of the file.
func (f *File) readUpTo(addr uint64, n int64) ([]byte, error) {
	if addr >= uint64(f.eof) {
		return nil, corrupt("address %d outside the file of %d bytes", addr, f.eof)
	}
	return f.read(addr, min(n, f.eof-int64(addr)))
}

// readSpans returns the bytes of each span. Spans that lie next to each other,
// or no more than Gap bytes apart, share one read.
func (f *File) readSpans(rs []span) ([][]byte, error) {
	out := make([][]byte, len(rs))
	var todo []int
	for i, s := range rs {
		if s.n <= 0 || s.off < 0 || s.n > f.eof || s.off > f.eof-s.n {
			return nil, corrupt("data at %d+%d outside the file of %d bytes", s.off, s.n, f.eof)
		}
		if b, ok := f.held(s.off, s.n); ok {
			out[i] = b
			continue
		}
		todo = append(todo, i)
	}
	slices.SortFunc(todo, func(a, b int) int {
		switch {
		case rs[a].off < rs[b].off:
			return -1
		case rs[a].off > rs[b].off:
			return 1
		}
		return a - b
	})
	for len(todo) > 0 {
		start := rs[todo[0]].off
		end := start + rs[todo[0]].n
		k := 1
		for ; k < len(todo); k++ {
			s := rs[todo[k]]
			e := max(end, s.off+s.n)
			if s.off > end+f.lim.Gap || e-start > maxGroup {
				break
			}
			end = e
		}
		b, err := f.read(uint64(start), end-start)
		if err != nil {
			return nil, err
		}
		for _, i := range todo[:k] {
			out[i] = b[rs[i].off-start : rs[i].off-start+rs[i].n]
		}
		todo = todo[k:]
	}
	return out, nil
}

// le reads a little endian number of up to 8 bytes.
func le(b []byte) uint64 {
	var u uint64
	for i, c := range b {
		u |= uint64(c) << (8 * i)
	}
	return u
}

// cursor reads fields off the front of a buffer. Reading past the end sets bad
// and gives zeros, so a parser checks once after a group of fields.
type cursor struct {
	b   []byte
	bad bool
}

// take returns the next n bytes, or nil past the end.
func (c *cursor) take(n int) []byte {
	if n < 0 || n > len(c.b) {
		c.bad, c.b = true, nil
		return nil
	}
	b := c.b[:n]
	c.b = c.b[n:]
	return b
}

func (c *cursor) skip(n int)        { c.take(n) }
func (c *cursor) uint(n int) uint64 { return le(c.take(n)) }
func (c *cursor) u8() int           { return int(c.uint(1)) }
func (c *cursor) u16() int          { return int(c.uint(2)) }
func (c *cursor) u32() uint32       { return uint32(c.uint(4)) }
func (c *cursor) u64() uint64       { return c.uint(8) }

// lookup3 is Bob Jenkins' hash with a zero start value: the HDF5 checksum of
// metadata and the hash of link and attribute names.
func lookup3(k []byte) uint32 {
	a := 0xdeadbeef + uint32(len(k))
	b, c := a, a
	rot := func(x uint32, n uint) uint32 { return x<<n | x>>(32-n) }
	for len(k) > 12 {
		a += uint32(le(k[:4]))
		b += uint32(le(k[4:8]))
		c += uint32(le(k[8:12]))
		a = (a - c) ^ rot(c, 4)
		c += b
		b = (b - a) ^ rot(a, 6)
		a += c
		c = (c - b) ^ rot(b, 8)
		b += a
		a = (a - c) ^ rot(c, 16)
		c += b
		b = (b - a) ^ rot(a, 19)
		a += c
		c = (c - b) ^ rot(b, 4)
		b += a
		k = k[12:]
	}
	if len(k) == 0 {
		return c
	}
	var t [12]byte
	copy(t[:], k)
	a += uint32(le(t[:4]))
	b += uint32(le(t[4:8]))
	c += uint32(le(t[8:]))
	c = (c ^ b) - rot(b, 14)
	a = (a ^ c) - rot(c, 11)
	b = (b ^ a) - rot(a, 25)
	c = (c ^ b) - rot(b, 16)
	a = (a ^ c) - rot(c, 4)
	b = (b ^ a) - rot(a, 14)
	c = (c ^ b) - rot(b, 24)
	return c
}

// checked verifies the checksum in the last 4 bytes of b and returns the rest.
func (f *File) checked(b []byte, what string) ([]byte, error) {
	if len(b) < 4 {
		return nil, corrupt("%s too short", what)
	}
	body := b[:len(b)-4]
	if !f.noSum && uint32(le(b[len(b)-4:])) != lookup3(body) {
		return nil, corrupt("%s checksum mismatch", what)
	}
	return body, nil
}
