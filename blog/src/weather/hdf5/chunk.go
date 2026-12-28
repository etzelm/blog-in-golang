package hdf5

import (
	"bytes"
	"compress/zlib"
	"io"
)

// Filter IDs.
const (
	filterDeflate  = 1
	filterShuffle  = 2
	filterFletcher = 3
)

type filter struct {
	id   int
	elem int // shuffle: element size
}

// parseFilters parses a filter pipeline message.
func parseFilters(b []byte) ([]filter, error) {
	c := cursor{b: b}
	version, n := c.u8(), c.u8()
	if version != 1 && version != 2 {
		return nil, unsupported("filter message version %d", version)
	}
	if version == 1 {
		c.skip(6)
	}
	if n > 32 {
		return nil, corrupt("%d filters", n)
	}
	out := make([]filter, 0, n)
	for range n {
		x := filter{id: c.u16()}
		nameLen := 0
		if version == 1 || x.id >= 256 {
			nameLen = c.u16()
		}
		c.skip(2) // flags
		params := c.u16()
		if version == 1 {
			nameLen = (nameLen + 7) &^ 7
		}
		c.skip(nameLen)
		p := cursor{b: c.take(4 * params)}
		if version == 1 && params%2 == 1 {
			c.skip(4)
		}
		if c.bad {
			return nil, corrupt("filter message too short")
		}
		switch x.id {
		case filterDeflate, filterFletcher:
		case filterShuffle:
			if x.elem = int(p.u32()); x.elem < 1 || x.elem > 1<<16 {
				return nil, corrupt("shuffle of %d byte elements", x.elem)
			}
		default:
			return nil, unsupported("filter %d", x.id)
		}
		out = append(out, x)
	}
	return out, nil
}

// unfilter undoes the filters on one chunk, which must decode to want bytes.
// Bit i of mask means filter i was left out.
func unfilter(b []byte, filters []filter, mask uint32, want int) ([]byte, error) {
	for i := len(filters) - 1; i >= 0; i-- {
		if mask>>i&1 != 0 {
			continue
		}
		switch filters[i].id {
		case filterDeflate:
			// a fletcher32 sum taken before deflate adds 4 bytes each
			limit := want + 4*i
			zr, err := zlib.NewReader(bytes.NewReader(b))
			if err != nil {
				return nil, corrupt("chunk: %v", err)
			}
			// deflate gives at most 1032 bytes for each byte
			buf := bytes.NewBuffer(make([]byte, 0, min(limit, 1032*len(b))+bytes.MinRead))
			if _, err := buf.ReadFrom(io.LimitReader(zr, int64(limit)+1)); err != nil {
				return nil, corrupt("chunk: %v", err)
			}
			if b = buf.Bytes(); len(b) > limit {
				return nil, corrupt("chunk inflates to more than %d bytes", limit)
			}
		case filterShuffle:
			b = unshuffle(b, filters[i].elem)
		case filterFletcher:
			n := len(b) - 4
			if n < 0 {
				return nil, corrupt("chunk too short for its checksum")
			}
			if fletcher32(b[:n]) != uint32(le(b[n:])) {
				return nil, corrupt("chunk checksum mismatch")
			}
			b = b[:n]
		}
	}
	if len(b) != want {
		return nil, corrupt("chunk of %d bytes, want %d", len(b), want)
	}
	return b, nil
}

// unshuffle puts the bytes of each element back together. Bytes past the last
// whole element are stored as they are.
func unshuffle(b []byte, elem int) []byte {
	n := len(b) / elem
	if elem == 1 || n < 2 {
		return b
	}
	out := make([]byte, len(b))
	for j := range elem {
		col := b[j*n : (j+1)*n]
		for i, x := range col {
			out[i*elem+j] = x
		}
	}
	copy(out[n*elem:], b[n*elem:])
	return out
}

// fletcher32 is the checksum of the HDF5 filter: 16-bit big endian words, an
// odd last byte counts as the high half of a word.
func fletcher32(b []byte) uint32 {
	var s1, s2 uint32
	fold := func() {
		s1 = s1&0xffff + s1>>16
		s2 = s2&0xffff + s2>>16
	}
	for len(b) >= 2 {
		for k := 0; k < 360 && len(b) >= 2; k++ {
			s1 += uint32(b[0])<<8 | uint32(b[1])
			s2 += s1
			b = b[2:]
		}
		fold()
	}
	if len(b) == 1 {
		s1 += uint32(b[0]) << 8
		s2 += s1
		fold()
	}
	fold()
	return s2<<16 | s1
}

// chunkRef is one stored chunk; size 0 means it was never written.
type chunkRef struct {
	span
	mask uint32
}

// chunkBox is the range of chunks a window needs, last row and column
// included.
type chunkBox struct{ row0, col0, row1, col1 int64 }

func (b chunkBox) cols() int64 { return b.col1 - b.col0 + 1 }

// fromChunks reads a window of a chunked dataset.
func (d *Dataset) fromChunks(row0, col0, rows, cols int) ([]float64, error) {
	l := &d.layout
	box := chunkBox{
		row0: int64(row0 / l.rows), row1: int64((row0 + rows - 1) / l.rows),
		col0: int64(col0 / l.cols), col1: int64((col0 + cols - 1) / l.cols),
	}
	want := l.rows * l.cols * d.typ.size
	count := (box.row1 - box.row0 + 1) * box.cols()
	if count > maxDecoded/int64(want) {
		return nil, tooLarge("window needs %d chunks of %d bytes", count, want)
	}
	refs := make([]chunkRef, count)
	if l.addr != undefined {
		if err := d.findChunks(box, refs); err != nil {
			return nil, err
		}
	}
	var spans []span
	for _, c := range refs {
		if c.n > 0 {
			spans = append(spans, c.span)
		}
	}
	parts, err := d.f.readSpans(spans)
	if err != nil {
		return nil, err
	}
	out := make([]float64, rows*cols)
	d.fillAll(out)
	for i, c := range refs {
		if c.n == 0 {
			continue
		}
		raw, err := unfilter(parts[0], d.filters, c.mask, want)
		if err != nil {
			return nil, err
		}
		parts = parts[1:]
		// the part of the chunk inside the window
		top := int(box.row0+int64(i)/box.cols()) * l.rows
		left := int(box.col0+int64(i)%box.cols()) * l.cols
		c0, c1 := max(left, col0), min(left+l.cols, col0+cols)
		for r := max(top, row0); r < min(top+l.rows, row0+rows); r++ {
			at := (r - row0) * cols
			src := raw[((r-top)*l.cols+c0-left)*d.typ.size:]
			d.typ.decode(out[at+c0-col0:at+c1-col0], src)
		}
	}
	return out, nil
}

// findChunks walks the chunk index and fills refs (row-major over box) with
// the chunks in it. Only nodes that can hold such chunks are read.
func (d *Dataset) findChunks(box chunkBox, refs []chunkRef) error {
	rank := len(d.Shape)
	keySize := 8 + 8*(rank+1)
	todo := []treeRef{{addr: d.layout.addr, level: -1}}
	for n := 0; len(todo) > 0; n++ {
		if n >= maxNodes {
			return corrupt("chunk index of more than %d nodes", maxNodes)
		}
		ref := todo[0]
		todo = todo[1:]
		level, keys, kids, err := d.f.treeNode(ref, 1, keySize)
		if err != nil {
			return err
		}
		for i, kid := range kids {
			row, col := d.chunkAt(keys[i])
			if level > 0 {
				endRow, endCol := d.chunkAt(keys[i+1])
				// first box row whose last chunk is not before this child
				r := row
				if box.col1 < col {
					r++
				}
				r = max(r, box.row0)
				if r <= box.row1 && (r < endRow || r == endRow && box.col0 < endCol) {
					if len(todo) >= maxNodes {
						return corrupt("chunk index of more than %d nodes", maxNodes)
					}
					todo = append(todo, treeRef{addr: kid, level: level - 1})
				}
				continue
			}
			if row < box.row0 || row > box.row1 || col < box.col0 || col > box.col1 {
				continue
			}
			c := cursor{b: keys[i]}
			size, mask := int64(c.u32()), c.u32()
			if err := d.checkKey(keys[i]); err != nil {
				return err
			}
			p := &refs[(row-box.row0)*box.cols()+col-box.col0]
			if p.n != 0 {
				return corrupt("chunk %d,%d stored twice", row, col)
			}
			// filters add little to data that does not compress
			most := int64(d.layout.rows*d.layout.cols*d.typ.size)*2 + 1024
			if size == 0 || size > most || kid >= uint64(d.f.eof) {
				return corrupt("chunk of %d bytes at %d", size, kid)
			}
			*p = chunkRef{span: span{off: int64(kid), n: size}, mask: mask}
		}
	}
	return nil
}

// chunkAt returns the chunk row and column of an index key.
func (d *Dataset) chunkAt(key []byte) (row, col int64) {
	at := 8
	if len(d.Shape) == 2 {
		row = int64(min(le(key[8:16]), maxEOF)) / int64(d.layout.rows)
		at = 16
	}
	return row, int64(min(le(key[at:at+8]), maxEOF)) / int64(d.layout.cols)
}

// checkKey verifies that the key of a chunk names the corner of a chunk.
func (d *Dataset) checkKey(key []byte) error {
	c := cursor{b: key[8:]}
	bad := false
	if len(d.Shape) == 2 {
		bad = c.u64()%uint64(d.layout.rows) != 0
	}
	bad = c.u64()%uint64(d.layout.cols) != 0 || bad
	if c.u64() != 0 || bad {
		return corrupt("chunk index key off the chunk grid")
	}
	return nil
}
