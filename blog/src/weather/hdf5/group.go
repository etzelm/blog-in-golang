package hdf5

import (
	"bytes"
	"errors"
	"math/bits"
)

// maxEntries caps the entries looked at in a group or attribute index.
const maxEntries = 1 << 16

// maxName bounds the names compared in a local heap.
const maxName = 4096

func ignoreUnsupported(err error) error {
	if errors.Is(err, ErrUnsupported) {
		return nil
	}
	return err
}

// lookup returns the object header address of name in the root group.
func (f *File) lookup(name string) (uint64, error) {
	if name == "" || len(name) > maxName {
		return 0, ErrNotFound
	}
	if err := f.root.all(); err != nil {
		return 0, err
	}
	for _, m := range f.root.msgs {
		var addr uint64
		var ok bool
		var err error
		switch m.typ {
		case msgLink:
			addr, ok, err = parseLink(m.data, name)
		case msgLinkInfo:
			addr, ok, err = f.denseLink(m.data, name)
		case msgSymTable:
			addr, ok, err = f.symbol(m.data, name)
		}
		if err != nil || ok {
			return addr, err
		}
	}
	return 0, ErrNotFound
}

// parseLink returns the address in a link message if it is called name.
func parseLink(b []byte, name string) (uint64, bool, error) {
	c := cursor{b: b}
	version, flags := c.u8(), c.u8()
	if version != 1 {
		return 0, false, unsupported("link version %d", version)
	}
	kind := 0
	if flags&8 != 0 {
		kind = c.u8()
	}
	if flags&4 != 0 {
		c.skip(8) // creation order
	}
	if flags&0x10 != 0 {
		c.skip(1) // character set
	}
	n := c.uint(1 << (flags & 3))
	if n > uint64(len(c.b)) {
		return 0, false, corrupt("link name of %d bytes", n)
	}
	if got := c.take(int(n)); string(got) != name {
		return 0, false, nil
	}
	if kind != 0 {
		return 0, false, unsupported("link type %d", kind)
	}
	addr := c.u64()
	if c.bad {
		return 0, false, corrupt("link too short")
	}
	return addr, true, nil
}

// denseLink looks name up in the links kept in a fractal heap, if any.
func (f *File) denseLink(b []byte, name string) (addr uint64, ok bool, err error) {
	c := cursor{b: b}
	version, flags := c.u8(), c.u8()
	if version != 0 {
		return 0, false, unsupported("link info version %d", version)
	}
	if flags&1 != 0 {
		c.skip(8) // largest creation order
	}
	heap, index := c.u64(), c.u64()
	if c.bad {
		return 0, false, corrupt("link info too short")
	}
	if heap == undefined {
		return 0, false, nil
	}
	hash := lookup3([]byte(name))
	err = f.dense(heap, index, denseLinks, func(rec, obj []byte) (bool, error) {
		addr, ok, err = parseLink(obj, name)
		return ok, err
	}, hash)
	return addr, ok, err
}

// symbol looks name up in an old style group: a version 1 B-tree of symbol
// nodes, with the names in a local heap.
func (f *File) symbol(b []byte, name string) (uint64, bool, error) {
	c := cursor{b: b}
	tree, heap := c.u64(), c.u64()
	if c.bad {
		return 0, false, corrupt("symbol table message too short")
	}
	b, err := f.read(heap, 32)
	if err != nil {
		return 0, false, err
	}
	c = cursor{b: b}
	if string(c.take(4)) != "HEAP" || c.u8() != 0 {
		return 0, false, corrupt("no local heap at %d", heap)
	}
	c.skip(3)
	size := c.u64()
	c.skip(8)
	names := c.u64()

	seen := 0
	todo := []treeRef{{addr: tree, level: -1}}
	for n := 0; len(todo) > 0; n++ {
		if n >= maxNodes {
			return 0, false, corrupt("group index of more than %d nodes", maxNodes)
		}
		ref := todo[0]
		todo = todo[1:]
		level, _, kids, err := f.treeNode(ref, 0, 8)
		if err != nil {
			return 0, false, err
		}
		for _, kid := range kids {
			if level > 0 {
				if len(todo) >= maxNodes {
					return 0, false, corrupt("group index of more than %d nodes", maxNodes)
				}
				todo = append(todo, treeRef{addr: kid, level: level - 1})
				continue
			}
			b, err := f.read(kid, 8)
			if err != nil {
				return 0, false, err
			}
			if string(b[:4]) != "SNOD" || b[4] != 1 {
				return 0, false, corrupt("no symbol node at %d", kid)
			}
			count := int64(le(b[6:8]))
			if seen += int(count) + 1; seen > maxEntries {
				return 0, false, corrupt("group of more than %d entries", maxEntries)
			}
			if b, err = f.read(kid+8, 40*count); err != nil {
				return 0, false, err
			}
			for ; len(b) > 0; b = b[40:] {
				at := le(b[:8])
				if at >= size {
					return 0, false, corrupt("name at %d in a heap of %d bytes", at, size)
				}
				if size-at <= uint64(len(name)) {
					continue
				}
				got, err := f.read(names+at, int64(len(name))+1)
				if err != nil {
					return 0, false, err
				}
				if string(got[:len(name)]) != name || got[len(name)] != 0 {
					continue
				}
				if le(b[16:20]) == 2 {
					return 0, false, unsupported("symbolic link")
				}
				return le(b[8:16]), true, nil
			}
		}
	}
	return 0, false, nil
}

// treeRef points to a node of a version 1 B-tree. level is the level it must
// have, -1 for the root.
type treeRef struct {
	addr  uint64
	level int
}

// treeNode reads a version 1 B-tree node of the given type. It returns the
// level, the keys (one more than children) and the child addresses.
func (f *File) treeNode(ref treeRef, typ, keySize int) (level int, keys [][]byte, kids []uint64, err error) {
	// the usual node size is up to 64 children: ask for all of it at once
	b, err := f.readUpTo(ref.addr, int64(24+64*8+65*keySize))
	if err != nil {
		return 0, nil, nil, err
	}
	c := cursor{b: b}
	if string(c.take(4)) != "TREE" || c.u8() != typ {
		return 0, nil, nil, corrupt("no index node at %d", ref.addr)
	}
	level = c.u8()
	n := c.u16()
	if c.bad || (ref.level >= 0 && level != ref.level) || level > 16 {
		return 0, nil, nil, corrupt("index node at %d with level %d", ref.addr, level)
	}
	if n > maxKids {
		return 0, nil, nil, unsupported("index node with %d children", n)
	}
	if size := 24 + n*8 + (n+1)*keySize; size > len(b) {
		if b, err = f.read(ref.addr, int64(size)); err != nil {
			return 0, nil, nil, err
		}
	}
	c = cursor{b: b[24:]}
	keys = append(keys, c.take(keySize))
	for range n {
		kids = append(kids, c.u64())
		keys = append(keys, c.take(keySize))
	}
	return level, keys, kids, nil
}

// Record types of the version 2 B-trees that index dense links and attributes.
const (
	denseLinks = 5
	denseAttrs = 8
)

// dense calls fn with each record of a version 2 B-tree of names and the heap
// object it points to, until fn returns true. With hashes given, only records
// with one of those name hashes are used.
func (f *File) dense(heapAddr, index uint64, typ int, fn func(rec, obj []byte) (bool, error), hashes ...uint32) error {
	h, err := f.openHeap(heapAddr)
	if err != nil {
		return err
	}
	recSize := 4 + h.idLen // hash, id
	hashAt, idAt := 0, 4
	if typ == denseAttrs {
		recSize = h.idLen + 9 // id, message flags, creation order, hash
		hashAt, idAt = h.idLen+5, 0
	}
	return f.records(index, typ, recSize, func(rec []byte) (bool, error) {
		if len(hashes) > 0 && uint32(le(rec[hashAt:hashAt+4])) != hashes[0] {
			return false, nil
		}
		obj, err := h.object(rec[idAt : idAt+h.idLen])
		if err != nil {
			return false, err
		}
		return fn(rec, obj)
	})
}

// encSize is the number of bytes HDF5 uses for numbers up to n.
func encSize(n uint64) int { return (max(bits.Len64(n), 1)-1)/8 + 1 }

// records calls fn with each record of the version 2 B-tree at addr until fn
// returns true.
func (f *File) records(addr uint64, typ, recSize int, fn func([]byte) (bool, error)) error {
	b, err := f.read(addr, 38)
	if err != nil {
		return err
	}
	if b, err = f.checked(b, "name index"); err != nil {
		return err
	}
	c := cursor{b: b}
	if string(c.take(4)) != "BTHD" || c.u8() != 0 || c.u8() != typ {
		return corrupt("no name index at %d", addr)
	}
	nodeSize, gotSize, depth := int(c.u32()), c.u16(), c.u16()
	c.skip(2)
	root, count := c.u64(), c.u16()
	if gotSize != recSize || nodeSize < 64 || nodeSize > 1<<16 || depth > 4 {
		return corrupt("name index with %d byte records in %d byte nodes, depth %d", gotSize, nodeSize, depth)
	}
	if root == undefined {
		return nil
	}
	// pointer sizes by level: address, record count, and from level 2 on the
	// record count of the whole subtree
	perLeaf := (nodeSize - 10) / recSize
	countSize := encSize(uint64(perLeaf))
	ptr := make([]int, depth+1)
	total, totalSize := uint64(perLeaf), 0
	for l := 1; l <= depth; l++ {
		ptr[l] = 8 + countSize + totalSize
		most := uint64((nodeSize - 10 - ptr[l]) / (recSize + ptr[l]))
		total = (most+1)*total + most
		totalSize = encSize(total)
	}
	nodes, seen := 0, 0
	var walk func(addr uint64, count, level int) (bool, error)
	walk = func(addr uint64, count, level int) (bool, error) {
		if nodes++; nodes > maxNodes {
			return false, corrupt("name index of more than %d nodes", maxNodes)
		}
		if seen += count; seen > maxEntries {
			return false, corrupt("name index of more than %d records", maxEntries)
		}
		n := 6 + count*recSize + 4
		sign := "BTLF"
		if level > 0 {
			n += (count + 1) * ptr[level]
			sign = "BTIN"
		}
		if n > nodeSize {
			return false, corrupt("name index node with %d records", count)
		}
		b, err := f.read(addr, int64(n))
		if err != nil {
			return false, err
		}
		if b, err = f.checked(b, "name index node"); err != nil {
			return false, err
		}
		c := cursor{b: b}
		if !bytes.Equal(c.take(4), []byte(sign)) || c.u8() != 0 || c.u8() != typ {
			return false, corrupt("no name index node at %d", addr)
		}
		for range count {
			if stop, err := fn(c.take(recSize)); err != nil || stop {
				return stop, err
			}
		}
		if level == 0 {
			return false, nil
		}
		for range count + 1 {
			p := cursor{b: c.take(ptr[level])}
			kid, n := p.u64(), int(p.uint(countSize))
			if stop, err := walk(kid, n, level-1); err != nil || stop {
				return stop, err
			}
		}
		return false, nil
	}
	_, err = walk(root, count, depth)
	return err
}

// heap is a fractal heap, the store of dense links and attributes.
type heap struct {
	f         *File
	addr      uint64
	idLen     int
	offSize   int // bytes of a heap offset
	lenSize   int // bytes of an object length
	sums      bool
	width     int
	start     uint64 // size of the first blocks
	maxDirect uint64 // size of the largest direct block
	root      uint64
	rows      int               // rows of the root indirect block, 0 for a direct root
	table     []byte            // verified root indirect block
	cache     map[uint64][]byte // verified direct blocks by heap offset
}

func (f *File) openHeap(addr uint64) (*heap, error) {
	b, err := f.read(addr, 146)
	if err != nil {
		return nil, err
	}
	c := cursor{b: b}
	if string(c.take(4)) != "FRHP" || c.u8() != 0 {
		return nil, corrupt("no fractal heap at %d", addr)
	}
	h := &heap{f: f, addr: addr, cache: map[uint64][]byte{}}
	h.idLen = c.u16()
	filterLen := c.u16()
	h.sums = c.u8()&2 != 0
	maxManaged := c.u32()
	c.skip(12 * 8) // huge and tiny objects, free space, statistics
	h.width = c.u16()
	h.start, h.maxDirect = c.u64(), c.u64()
	offBits := c.u16()
	c.skip(2)
	h.root = c.u64()
	h.rows = c.u16()
	if filterLen != 0 {
		return nil, unsupported("filtered fractal heap")
	}
	if _, err := f.checked(b, "fractal heap"); err != nil {
		return nil, err
	}
	h.offSize = (offBits + 7) / 8
	h.lenSize = encSize(min(h.maxDirect, uint64(maxManaged)))
	if h.width < 1 || h.width > 256 || h.start < 64 || h.start&(h.start-1) != 0 ||
		h.maxDirect < h.start || h.maxDirect > 1<<20 || h.maxDirect&(h.maxDirect-1) != 0 ||
		offBits < 1 || offBits > 64 || h.rows > 64 || h.idLen < 1+h.offSize+h.lenSize || h.idLen > 64 {
		return nil, corrupt("fractal heap at %d with bad sizes", addr)
	}
	return h, nil
}

// object returns the heap object with the given ID.
func (h *heap) object(id []byte) ([]byte, error) {
	if id[0]&0xf0 != 0 {
		return nil, unsupported("fractal heap ID type %#x", id[0])
	}
	off := le(id[1 : 1+h.offSize])
	n := le(id[1+h.offSize : 1+h.offSize+h.lenSize])
	base, b, err := h.block(off)
	if err != nil {
		return nil, err
	}
	at := off - base
	if at < uint64(h.front()) || n > uint64(len(b))-at {
		return nil, corrupt("heap object at %d+%d", off, n)
	}
	return b[at : at+n], nil
}

// front is the size of the header of a direct block.
func (h *heap) front() int {
	if h.sums {
		return 13 + h.offSize + 4
	}
	return 13 + h.offSize
}

// block returns the direct block that holds heap offset off, and the heap
// offset of its first byte.
func (h *heap) block(off uint64) (uint64, []byte, error) {
	base, size, addr := uint64(0), h.start, h.root
	if h.rows > 0 {
		// Blocks fill a table of width columns: rows 0 and 1 hold blocks of
		// the start size, every later row blocks twice the size.
		row := 0
		for off-base >= size*uint64(h.width) {
			base += size * uint64(h.width)
			if row++; row >= h.rows {
				return 0, nil, corrupt("heap offset %d past the heap", off)
			}
			if row > 1 {
				size *= 2
			}
			if size > h.maxDirect {
				return 0, nil, unsupported("nested fractal heap blocks")
			}
		}
		col := (off - base) / size
		base += col * size
		if h.table == nil {
			n := 13 + h.offSize + 8*h.rows*h.width + 4
			b, err := h.f.read(h.root, int64(n))
			if err != nil {
				return 0, nil, err
			}
			if b, err = h.f.checked(b, "fractal heap table"); err != nil {
				return 0, nil, err
			}
			if string(b[:4]) != "FHIB" || b[4] != 0 || le(b[5:13]) != h.addr {
				return 0, nil, corrupt("no fractal heap table at %d", h.root)
			}
			h.table = b
		}
		at := 13 + h.offSize + 8*(row*h.width+int(col))
		addr = le(h.table[at : at+8])
	} else if off >= size {
		return 0, nil, corrupt("heap offset %d past the heap", off)
	}
	if b := h.cache[base]; b != nil {
		return base, b, nil
	}
	b, err := h.f.read(addr, int64(size))
	if err != nil {
		return 0, nil, err
	}
	if len(b) < h.front() || string(b[:4]) != "FHDB" || b[4] != 0 || le(b[5:13]) != h.addr ||
		le(b[13:13+h.offSize]) != base {
		return 0, nil, corrupt("no fractal heap block at %d", addr)
	}
	if h.sums && !h.f.noSum {
		at := h.front() - 4
		zeroed := bytes.Clone(b)
		clear(zeroed[at : at+4])
		if uint32(le(b[at:at+4])) != lookup3(zeroed) {
			return 0, nil, corrupt("fractal heap block checksum mismatch")
		}
	}
	h.cache[base] = b
	return base, b, nil
}
