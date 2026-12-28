package hdf5

import (
	"bytes"
	"math"
	"strings"
)

// Object header message types this package reads.
const (
	msgDataspace = 0x01
	msgLinkInfo  = 0x02
	msgDatatype  = 0x03
	msgFill      = 0x05
	msgLink      = 0x06
	msgLayout    = 0x08
	msgFilters   = 0x0b
	msgAttribute = 0x0c
	msgContinue  = 0x10
	msgSymTable  = 0x11
	msgAttrInfo  = 0x15

	msgShared = 0x02 // message flag: the data is a pointer to a shared message
)

const (
	maxHeaderBlock = 1 << 20 // bytes of one object header block
	maxHeaderParts = 64      // continuation blocks of one object header
	maxMessages    = 1 << 14 // messages of one object header
)

var signature = []byte("\x89HDF\r\n\x1a\n")

// superblock parses the start of the file, sets eof and returns the address of
// the root group.
func (f *File) superblock() (uint64, error) {
	c := cursor{b: f.head}
	if !bytes.Equal(c.take(8), signature) {
		return 0, corrupt("missing HDF5 signature")
	}
	var offSize, lenSize int
	var base, eof, root uint64
	version := c.u8()
	switch version {
	case 0:
		c.skip(4) // free space, root group and shared header versions
		offSize, lenSize = c.u8(), c.u8()
		c.skip(9) // reserved, group B-tree sizes, flags
		base = c.u64()
		c.skip(8)
		eof = c.u64()
		c.skip(16) // driver block, name offset of the root entry
		root = c.u64()
	case 2, 3:
		offSize, lenSize = c.u8(), c.u8()
		c.skip(1)
		base = c.u64()
		c.skip(8) // extension
		eof = c.u64()
		root = c.u64()
		c.skip(4)
		if !c.bad {
			if _, err := f.checked(f.head[:48], "superblock"); err != nil {
				return 0, err
			}
		}
	default:
		return 0, unsupported("superblock version %d", version)
	}
	if c.bad {
		return 0, corrupt("file shorter than the superblock")
	}
	if offSize != 8 || lenSize != 8 {
		return 0, unsupported("%d byte offsets and %d byte lengths", offSize, lenSize)
	}
	if base != 0 {
		return 0, unsupported("base address %d", base)
	}
	if eof < 48 || eof > maxEOF {
		return 0, corrupt("file size %d in the superblock", eof)
	}
	f.eof = int64(eof)
	f.head = f.head[:min(int64(len(f.head)), f.eof)]
	return root, nil
}

type message struct {
	typ   int
	flags int
	data  []byte
}

// header is an object header. Its blocks are parsed one at a time, because a
// continuation can sit far from the first block.
type header struct {
	f       *File
	v2      bool
	order   bool // v2: messages carry a creation order
	msgs    []message
	pending []span // continuation blocks not parsed yet
	parts   int
}

// openHeader parses the first block of the object header at addr.
func (f *File) openHeader(addr uint64) (*header, error) {
	b, err := f.readUpTo(addr, 512) // most headers whole
	if err != nil {
		return nil, err
	}
	h := &header{f: f}
	c := cursor{b: b}
	if !bytes.HasPrefix(b, []byte("OHDR")) {
		if v := c.u8(); v != 1 {
			return nil, corrupt("no object header at %d", addr)
		}
		c.skip(7) // reserved, message count, reference count
		size := c.u32()
		if c.bad || size > maxHeaderBlock {
			return nil, corrupt("object header of %d bytes at %d", size, addr)
		}
		if b, err = f.read(addr+16, int64(size)); err != nil {
			return nil, err
		}
		return h, h.parse(b)
	}
	c.skip(4)
	if v := c.u8(); v != 2 {
		return nil, unsupported("object header version %d", v)
	}
	flags := c.u8()
	if flags&0x20 != 0 {
		c.skip(16) // times
	}
	if flags&0x10 != 0 {
		c.skip(4) // attribute storage limits
	}
	size := c.uint(1 << (flags & 3))
	if c.bad || size > maxHeaderBlock {
		return nil, corrupt("object header of %d bytes at %d", size, addr)
	}
	h.v2, h.order = true, flags&4 != 0
	front := len(b) - len(c.b)
	if b, err = f.read(addr, int64(front)+int64(size)+4); err != nil {
		return nil, err
	}
	if b, err = f.checked(b, "object header"); err != nil {
		return nil, err
	}
	return h, h.parse(b[front:])
}

// parse appends the messages of one block.
func (h *header) parse(b []byte) error {
	front := 8
	if h.v2 {
		front = 4
		if h.order {
			front = 6
		}
	}
	c := cursor{b: b}
	for len(c.b) >= front { // a shorter rest is a gap
		var m message
		var size int
		if h.v2 {
			m.typ, size, m.flags = c.u8(), c.u16(), c.u8()
			c.skip(front - 4)
		} else {
			m.typ, size, m.flags = c.u16(), c.u16(), c.u8()
			c.skip(3)
		}
		m.data = c.take(size)
		if c.bad {
			return corrupt("header message %#x of %d bytes past its block", m.typ, size)
		}
		if m.typ == msgContinue {
			p := cursor{b: m.data}
			addr, n := p.u64(), p.u64()
			if p.bad || addr >= uint64(h.f.eof) || n > maxHeaderBlock {
				return corrupt("header continuation at %d+%d", addr, n)
			}
			h.pending = append(h.pending, span{int64(addr), int64(n)})
			continue
		}
		if len(h.msgs) >= maxMessages {
			return corrupt("object header with more than %d messages", maxMessages)
		}
		h.msgs = append(h.msgs, m)
	}
	return nil
}

// next parses one more continuation block. It reports false when none is left.
func (h *header) next() (bool, error) {
	if len(h.pending) == 0 {
		return false, nil
	}
	if h.parts++; h.parts > maxHeaderParts {
		return false, corrupt("object header in more than %d parts", maxHeaderParts)
	}
	s := h.pending[0]
	h.pending = h.pending[1:]
	b, err := h.f.read(uint64(s.off), s.n)
	if err != nil {
		return false, err
	}
	if h.v2 {
		if !bytes.HasPrefix(b, []byte("OCHK")) {
			return false, corrupt("no header continuation at %d", s.off)
		}
		if b, err = h.f.checked(b, "header continuation"); err != nil {
			return false, err
		}
		b = b[min(4, len(b)):]
	}
	return true, h.parse(b)
}

// all parses every block left.
func (h *header) all() error {
	for {
		if more, err := h.next(); err != nil || !more {
			return err
		}
	}
}

func (h *header) find(typ int) (message, bool) {
	for _, m := range h.msgs {
		if m.typ == typ {
			return m, true
		}
	}
	return message{}, false
}

// describesData reports whether the blocks read so far say all there is to
// know about the data. Filters and fill value only matter for chunks and for
// data that was never written.
func (h *header) describesData() bool {
	_, ok1 := h.find(msgDataspace)
	_, ok2 := h.find(msgDatatype)
	lay, ok3 := h.find(msgLayout)
	if !ok1 || !ok2 || !ok3 {
		return false
	}
	_, fill := h.find(msgFill)
	_, filters := h.find(msgFilters)
	if len(lay.data) >= 10 && lay.data[1] == layoutContiguous && le(lay.data[2:10]) != undefined {
		return true
	}
	if len(lay.data) >= 2 && lay.data[1] != layoutChunked {
		return fill || lay.data[1] == layoutCompact
	}
	return fill && filters
}

// parseDataspace returns the dimensions, empty for a scalar.
func parseDataspace(b []byte) ([]int, error) {
	c := cursor{b: b}
	version, rank, _ := c.u8(), c.u8(), c.u8()
	switch version {
	case 1:
		c.skip(5)
	case 2:
		if kind := c.u8(); kind > 1 {
			return nil, unsupported("dataspace kind %d", kind)
		}
	default:
		return nil, unsupported("dataspace version %d", version)
	}
	if rank > maxRank {
		return nil, corrupt("%d dimensions", rank)
	}
	shape := make([]int, rank)
	cells := uint64(1)
	for i := range shape {
		n := c.u64()
		if n > math.MaxInt32 {
			return nil, unsupported("dimension of %d", n)
		}
		if cells *= n; cells > maxEOF {
			return nil, unsupported("dataset of more than %d cells", int64(maxEOF))
		}
		shape[i] = int(n)
	}
	if c.bad {
		return nil, corrupt("dataspace too short")
	}
	return shape, nil
}

// parseNumType parses a datatype message that must be a plain number.
func parseNumType(b []byte) (numType, error) {
	c := cursor{b: b}
	class := c.u8() & 15
	bits := c.uint(3)
	size := c.u32()
	if c.bad {
		return numType{}, corrupt("datatype too short")
	}
	if class > 1 {
		return numType{}, unsupported("datatype class %d", class)
	}
	if size != 1 && size != 2 && size != 4 && size != 8 {
		return numType{}, unsupported("number of %d bytes", size)
	}
	t := numType{size: int(size), big: bits&1 != 0}
	offset, precision := c.u16(), c.u16()
	if class == 0 {
		if c.bad {
			return numType{}, corrupt("datatype too short")
		}
		if offset != 0 || precision != 8*t.size {
			return numType{}, unsupported("integer of %d bits at bit %d", precision, offset)
		}
		t.signed = bits&8 != 0
		return t, nil
	}
	t.float = true
	got := [5]int{c.u8(), c.u8(), c.u8(), c.u8(), int(c.u32())}
	if c.bad {
		return numType{}, corrupt("datatype too short")
	}
	want := [5]int{23, 8, 0, 23, 127}
	if t.size == 8 {
		want = [5]int{52, 11, 0, 52, 1023}
	}
	if t.size < 4 || offset != 0 || precision != 8*t.size || got != want ||
		bits&0x40 != 0 || int(bits>>8&0xff) != 8*t.size-1 || bits>>4&3 != 2 {
		return numType{}, unsupported("floating point format of %d bytes", t.size)
	}
	return t, nil
}

// parseFill returns the fill value bytes, nil when there is none.
func parseFill(b []byte) ([]byte, error) {
	c := cursor{b: b}
	version := c.u8()
	defined := false
	switch version {
	case 1, 2:
		c.skip(2)
		defined = c.u8() != 0
	case 3:
		defined = c.u8()&0x20 != 0
	default:
		return nil, unsupported("fill value version %d", version)
	}
	var v []byte
	if defined {
		if n := int(int32(c.u32())); n > 0 { // 0 or -1: none
			v = c.take(n)
		}
	}
	if c.bad {
		return nil, corrupt("fill value too short")
	}
	return v, nil
}

const (
	layoutCompact    = 0
	layoutContiguous = 1
	layoutChunked    = 2
)

type layout struct {
	class   int
	compact []byte
	addr    uint64 // contiguous: data, chunked: root of the chunk index
	rows    int    // chunk size, as in dims2
	cols    int
}

// parseLayout parses a data layout message and checks it against the shape.
func parseLayout(b []byte, shape []int, size int) (layout, error) {
	c := cursor{b: b}
	version := c.u8()
	l := layout{class: c.u8()}
	if version != 3 && version != 4 {
		return l, unsupported("data layout version %d", version)
	}
	need := uint64(size)
	for _, n := range shape {
		need *= uint64(n)
	}
	switch l.class {
	case layoutCompact:
		l.compact = c.take(c.u16())
		if c.bad || uint64(len(l.compact)) < need {
			return l, corrupt("compact data of %d bytes, need %d", len(l.compact), need)
		}
	case layoutContiguous:
		l.addr = c.u64()
		n := c.u64()
		if c.bad || (l.addr != undefined && n < need) {
			return l, corrupt("contiguous data of %d bytes, need %d", n, need)
		}
	case layoutChunked:
		if version == 4 {
			return l, unsupported("chunk index of data layout version 4")
		}
		if n := c.u8(); n != len(shape)+1 || n < 2 {
			return l, corrupt("chunks of %d dimensions for shape %v", n-1, shape)
		}
		l.addr = c.u64()
		if len(shape) > 2 {
			return l, unsupported("chunks of %d dimensions", len(shape))
		}
		l.rows = 1
		if len(shape) == 2 {
			l.rows = int(c.u32())
		}
		l.cols = int(c.u32())
		elem := int(c.u32())
		if c.bad || l.rows == 0 || l.cols == 0 || elem != size {
			return l, corrupt("chunks of %dx%d with %d byte elements", l.rows, l.cols, elem)
		}
		if l.rows > maxChunk || l.cols > maxChunk || l.rows*l.cols > maxChunk/size {
			return l, tooLarge("chunks of %dx%d cells", l.rows, l.cols)
		}
	default:
		return l, unsupported("data layout class %d", l.class)
	}
	return l, nil
}

type attrKind int

const (
	attrOther attrKind = iota // present, but not a type this package reads
	attrNumber
	attrString
)

type attr struct {
	kind attrKind
	typ  numType
	num  float64
	str  string
}

// attributes reads all attributes of the object.
func (h *header) attributes() (map[string]attr, error) {
	out := map[string]attr{}
	if err := h.all(); err != nil {
		return out, err
	}
	add := func(b []byte) error {
		name, a, err := parseAttr(b)
		if err != nil {
			return err
		}
		if name == "_Unsigned" && a.kind != attrString {
			// the values would be wrong if this were passed over
			return unsupported("_Unsigned is not a fixed length string")
		}
		out[name] = a
		return nil
	}
	for _, m := range h.msgs {
		switch m.typ {
		case msgAttribute:
			if m.flags&msgShared != 0 {
				return out, unsupported("shared attribute")
			}
			if err := add(m.data); err != nil {
				return out, err
			}
		case msgAttrInfo:
			c := cursor{b: m.data}
			version, flags := c.u8(), c.u8()
			if version != 0 {
				return out, unsupported("attribute info version %d", version)
			}
			if flags&1 != 0 {
				c.skip(2)
			}
			heap, index := c.u64(), c.u64()
			if c.bad {
				return out, corrupt("attribute info too short")
			}
			if heap == undefined {
				continue
			}
			err := h.f.dense(heap, index, denseAttrs, func(rec, obj []byte) (bool, error) {
				if rec[len(rec)-9]&msgShared != 0 {
					return false, unsupported("shared attribute")
				}
				return false, add(obj)
			})
			if err != nil {
				return out, err
			}
		}
	}
	return out, nil
}

// parseAttr parses an attribute message. Types that Attr and AttrString do not
// return give attrOther.
func parseAttr(b []byte) (string, attr, error) {
	c := cursor{b: b}
	version, flags := c.u8(), c.u8()
	nameLen, typeLen, spaceLen := c.u16(), c.u16(), c.u16()
	pad := func(n int) int { return n }
	switch version {
	case 1:
		flags = 0
		pad = func(n int) int { return (n + 7) &^ 7 }
	case 2:
	case 3:
		c.skip(1) // character set
	default:
		return "", attr{}, unsupported("attribute version %d", version)
	}
	name, typ, space := c.take(pad(nameLen)), c.take(pad(typeLen)), c.take(pad(spaceLen))
	if c.bad {
		return "", attr{}, corrupt("attribute too short")
	}
	name, _, _ = bytes.Cut(name, []byte{0})
	if flags != 0 { // shared type or dataspace
		return string(name), attr{}, nil
	}
	shape, err := parseDataspace(space)
	if err != nil {
		return string(name), attr{}, ignoreUnsupported(err)
	}
	for _, n := range shape {
		if n != 1 {
			return string(name), attr{}, nil
		}
	}
	if len(typ) >= 8 && typ[0]&15 == 3 {
		size := le(typ[4:8])
		if size > uint64(len(c.b)) {
			return "", attr{}, corrupt("attribute %q too short", name)
		}
		s, _, _ := strings.Cut(string(c.b[:size]), "\x00")
		if typ[1]&15 == 2 { // padded with spaces
			s = strings.TrimRight(s, " ")
		}
		return string(name), attr{kind: attrString, str: s}, nil
	}
	t, err := parseNumType(typ)
	if err != nil {
		return string(name), attr{}, ignoreUnsupported(err)
	}
	if len(c.b) < t.size {
		return "", attr{}, corrupt("attribute %q too short", name)
	}
	return string(name), attr{kind: attrNumber, typ: t, num: t.value(c.b)}, nil
}
