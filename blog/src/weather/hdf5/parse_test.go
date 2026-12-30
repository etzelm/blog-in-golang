package hdf5

import (
	"bytes"
	"compress/zlib"
	"math"
	"testing"
)

const none = undefined

func TestLookup3(t *testing.T) {
	// values from Bob Jenkins' lookup3.c driver, start value 0
	for s, want := range map[string]uint32{"": 0xdeadbeef, "Four score and seven years ago": 0x17770551} {
		if got := lookup3([]byte(s)); got != want {
			t.Errorf("lookup3(%q) = %#x, want %#x", s, got, want)
		}
	}
}

func TestNumTypes(t *testing.T) {
	f32 := pack("\x11\x20\x1f\x00", uint32(4), uint16(0), uint16(32), "\x17\x08\x00\x17", uint32(127))
	f64be := pack("\x11\x21\x3f\x00", uint32(8), uint16(0), uint16(64), "\x34\x0b\x00\x34", uint32(1023))
	integer := func(bits byte, size, prec int) []byte {
		return pack("\x10", bits, "\x00\x00", uint32(size), uint16(0), uint16(prec))
	}
	for _, c := range []struct {
		msg, data []byte
		want      float64
	}{
		{f32, pack(float32(2.5)), 2.5},
		{f64be, []byte{0x3f, 0xf8, 0, 0, 0, 0, 0, 0}, 1.5},
		{integer(0, 1, 8), []byte{200}, 200},
		{integer(8, 1, 8), []byte{200}, -56},
		{integer(8, 2, 16), []byte{0xfe, 0xff}, -2},
		{integer(9, 2, 16), []byte{0xff, 0xfe}, -2},
		{integer(1, 4, 32), []byte{0xff, 0, 0, 1}, 0xff000001},
		{integer(8, 8, 64), bytes.Repeat([]byte{0xff}, 8), -1},
		{integer(0, 8, 64), bytes.Repeat([]byte{0xff}, 8), math.MaxUint64},
	} {
		typ, err := parseNumType(c.msg)
		if err != nil {
			t.Errorf("%x: %v", c.msg, err)
			continue
		}
		if got := typ.value(c.data); got != c.want {
			t.Errorf("%x: %v, want %v", c.msg, got, c.want)
		}
	}
	bias := bytes.Clone(f32)
	bias[16] = 126
	for name, c := range map[string]struct {
		msg  []byte
		want error
	}{
		"empty":         {nil, ErrCorrupt},
		"short integer": {integer(0, 1, 8)[:9], ErrCorrupt},
		"short float":   {f32[:14], ErrCorrupt},
		"string":        {pack("\x13\x00\x00\x00", uint32(4)), ErrUnsupported},
		"3 bytes":       {integer(0, 3, 24), ErrUnsupported},
		"12 bits":       {integer(0, 2, 12), ErrUnsupported},
		"half float":    {pack("\x11\x20\x0f\x00", uint32(2), uint16(0), uint16(16), "\x0a\x05\x00\x0a", uint32(15)), ErrUnsupported},
		"other bias":    {bias, ErrUnsupported},
		"huge number":   {integer(0, 1<<30, 8), ErrUnsupported},
	} {
		_, err := parseNumType(c.msg)
		wantErr(t, name, err, c.want)
	}
}

func TestParseMessages(t *testing.T) {
	space := func(b []byte) error { _, err := parseDataspace(b); return err }
	fill := func(b []byte) error { _, err := parseFill(b); return err }
	filters := func(b []byte) error { _, err := parseFilters(b); return err }
	attr := func(b []byte) error { _, _, err := parseAttr(b); return err }
	link := func(b []byte) error { _, _, err := parseLink(b, "ab"); return err }
	lay := func(b []byte) error { _, err := parseLayout(b, []int{4, 6}, 2); return err }
	lay3 := func(b []byte) error { _, err := parseLayout(b, []int{4, 6, 2}, 2); return err }
	scalar := "\x02\x00\x00\x00"
	i8 := pack("\x10\x08\x00\x00", uint32(1), uint16(0), uint16(8))
	attrV3 := func(typ []byte, space, data string) []byte {
		return pack("\x03\x00", uint16(2), uint16(len(typ)), uint16(len(space)), "\x00a\x00", typ, space, data)
	}
	for _, c := range []struct {
		name  string
		parse func([]byte) error
		msg   []byte
		want  error
	}{
		{"space v1", space, pack("\x01\x01\x00\x00\x00\x00\x00\x00", uint64(5)), nil},
		{"space version", space, pack("\x03\x00\x00\x00"), ErrUnsupported},
		{"space null", space, pack("\x02\x00\x00\x02"), ErrUnsupported},
		{"space rank", space, pack("\x02\x21\x00\x01"), ErrCorrupt},
		{"space short", space, pack("\x02\x02\x00\x01", uint64(5)), ErrCorrupt},
		{"space dimension", space, pack("\x02\x01\x00\x01", uint64(1<<40)), ErrUnsupported},
		{"space cells", space, pack("\x02\x02\x00\x01", uint64(1<<30), uint64(1<<30)), ErrUnsupported},

		{"fill v1", fill, pack("\x01\x00\x00\x01", uint32(2), "ab"), nil},
		{"fill v2 none", fill, pack("\x02\x00\x00\x00"), nil},
		{"fill v2 undefined", fill, pack("\x02\x00\x00\x01", int32(-1)), nil},
		{"fill version", fill, pack("\x04\x00"), ErrUnsupported},
		{"fill short", fill, pack("\x03\x20", uint32(200), "ab"), ErrCorrupt},

		{"filters named", filters, pack("\x01\x01\x00\x00\x00\x00\x00\x00", uint16(1), uint16(3), uint16(0), uint16(1), "gzip\x00\x00\x00\x00", uint32(4), uint32(0)), nil},
		{"filters version", filters, pack("\x03\x00"), ErrUnsupported},
		{"filters count", filters, pack("\x02\x21"), ErrCorrupt},
		{"filters short", filters, pack("\x02\x01", uint16(1), uint16(0), uint16(9)), ErrCorrupt},
		{"filters szip", filters, pack("\x02\x01", uint16(4), uint16(0), uint16(0)), ErrUnsupported},
		{"filters private", filters, pack("\x02\x01", uint16(32001), uint16(0), uint16(0), uint16(0)), ErrUnsupported},
		{"filters shuffle", filters, pack("\x02\x01", uint16(2), uint16(0), uint16(0)), ErrCorrupt},

		{"attr", attr, attrV3(i8, scalar, "\x05"), nil},
		{"attr v2", attr, pack("\x02\x00", uint16(2), uint16(len(i8)), uint16(4), "a\x00", i8, scalar, "\x05"), nil},
		{"attr version", attr, pack("\x04\x00", make([]byte, 20)), ErrUnsupported},
		{"attr short", attr, pack("\x03\x00", uint16(200), uint16(1), uint16(1), "\x00"), ErrCorrupt},
		{"attr no value", attr, attrV3(i8, scalar, ""), ErrCorrupt},
		{"attr no string", attr, attrV3(pack("\x13\x00\x00\x00", uint32(4)), scalar, "abc"), ErrCorrupt},
		{"attr null space", attr, attrV3(i8, "\x02\x00\x00\x02", ""), nil},
		{"attr bad space", attr, attrV3(i8, "\x02\x21\x00\x01", ""), ErrCorrupt},
		{"attr bad type", attr, attrV3(i8[:9], scalar, ""), ErrCorrupt},
		{"attr shared type", attr, pack("\x03\x01", uint16(2), uint16(1), uint16(4), "\x00a\x00", "x", scalar), nil},

		{"link", link, pack("\x01\x1c\x00", uint64(1), "\x01\x02ab", uint64(7)), nil},
		{"link version", link, pack("\x02\x00"), ErrUnsupported},
		{"link name", link, pack("\x01\x03", uint64(1<<60), "ab"), ErrCorrupt},
		{"link soft", link, pack("\x01\x08\x01\x02ab", uint16(1), "x"), ErrUnsupported},
		{"link short", link, pack("\x01\x00\x02ab"), ErrCorrupt},

		{"layout v4", lay, pack("\x04\x01", uint64(100), uint64(48)), nil},
		{"layout version", lay, pack("\x02\x01"), ErrUnsupported},
		{"layout class", lay, pack("\x03\x07"), ErrUnsupported},
		{"layout compact", lay, pack("\x03\x00", uint16(4), "abcd"), ErrCorrupt},
		{"layout contiguous", lay, pack("\x03\x01", uint64(100), uint64(47)), ErrCorrupt},
		{"layout chunk rank", lay, pack("\x03\x02\x02", uint64(100), uint32(2), uint32(2)), ErrCorrupt},
		{"layout chunk zero", lay, pack("\x03\x02\x03", uint64(100), uint32(2), uint32(0), uint32(2)), ErrCorrupt},
		{"layout chunk type", lay, pack("\x03\x02\x03", uint64(100), uint32(2), uint32(2), uint32(4)), ErrCorrupt},
		{"layout chunk size", lay, pack("\x03\x02\x03", uint64(100), uint32(1<<13), uint32(1<<13), uint32(2)), ErrTooLarge},
		{"layout chunk 3D", lay3, pack("\x03\x02\x04", uint64(100), uint32(2), uint32(2), uint32(2), uint32(2)), ErrUnsupported},
	} {
		if err := c.parse(c.msg); c.want == nil && err != nil {
			t.Errorf("%s: %v", c.name, err)
		} else if c.want != nil {
			wantErr(t, c.name, err, c.want)
		}
	}
	if _, a, _ := parseAttr(attrV3(pack("\x13\x02\x00\x00", uint32(4)), scalar, "ab  ")); a.str != "ab" {
		t.Errorf("space padded string %q", a.str)
	}
}

func deflate(b []byte) []byte {
	var buf bytes.Buffer
	w := zlib.NewWriter(&buf)
	if _, err := w.Write(b); err != nil {
		panic(err)
	}
	if err := w.Close(); err != nil {
		panic(err)
	}
	return buf.Bytes()
}

func TestUnfilter(t *testing.T) {
	data := []byte("0123456789abcdef-")
	shuffled := []byte("048c159d26ae37bf-")
	all := []filter{{id: filterFletcher}, {id: filterShuffle, elem: 4}, {id: filterDeflate}}
	zip := all[2:]
	for _, c := range []struct {
		name    string
		in      []byte
		filters []filter
		mask    uint32
		want    error
	}{
		{"none", data, nil, 0, nil},
		{"shuffle", shuffled, all[1:2], 0, nil},
		{"deflate", deflate(data), zip, 0, nil},
		{"both", deflate(shuffled), all[1:], 0, nil},
		{"masked", data, all, 7, nil},
		{"sum", pack(data, fletcher32(data)), all[:1], 0, nil},
		{"sum inside deflate", deflate(pack(data, fletcher32(data))), []filter{all[0], all[2]}, 0, nil},
		{"wrong sum", pack(data, uint32(1)), all[:1], 0, ErrCorrupt},
		{"no sum", []byte("abc"), all[:1], 0, ErrCorrupt},
		{"short", data[:5], nil, 0, ErrCorrupt},
		{"not deflate", data, zip, 0, ErrCorrupt},
		{"cut deflate", deflate(data)[:9], zip, 0, ErrCorrupt},
		{"bomb", deflate(make([]byte, 1<<20)), zip, 0, ErrCorrupt},
	} {
		got, err := unfilter(c.in, c.filters, c.mask, len(data))
		if c.want != nil {
			wantErr(t, c.name, err, c.want)
		} else if err != nil || !bytes.Equal(got, data) {
			t.Errorf("%s: %q, %v", c.name, got, err)
		}
	}
	// long runs of high words need the folds inside fletcher32
	if got := fletcher32(bytes.Repeat([]byte{0xff}, 4000)); got != 0xffffffff {
		t.Errorf("fletcher32 %#x", got)
	}
}

// nameTree builds a version 2 B-tree of link records (hash i, heap ID) with 64
// byte nodes: 4 records in a leaf, 2 in a node above it.
func nameTree(depth int) (b []byte, total int) {
	b = make([]byte, 38)
	var node func(level int) (addr uint64, all int)
	node = func(level int) (uint64, int) {
		rec := func() []byte { total++; return pack(uint32(total), "\x00\x01\x02\x03\x04\x05\x06") }
		if level == 0 {
			body := pack("BTLF\x00\x05", rec(), rec(), rec())
			at := uint64(len(b))
			b = append(b, sum(body)...)
			return at, 3
		}
		body := pack("BTIN\x00\x05", rec())
		all, count := 1, byte(3)
		if level > 1 {
			count = 1
		}
		for range 2 {
			at, n := node(level - 1)
			body = pack(body, at, count)
			if level > 1 {
				body = pack(body, byte(n))
			}
			all += n
		}
		at := uint64(len(b))
		b = append(b, sum(body)...)
		return at, all
	}
	root, _ := node(depth)
	count := uint16(1)
	if depth == 0 {
		count = 3
	}
	copy(b, sum(pack("BTHD\x00\x05", uint32(64), uint16(11), uint16(depth), "\x64\x28", root, count, uint64(total))))
	return b, total
}

func TestNameIndex(t *testing.T) {
	for depth := range 4 {
		b, total := nameTree(depth)
		seen := map[uint64]bool{}
		err := raw(b).records(0, denseLinks, 11, func(rec []byte) (bool, error) {
			seen[le(rec[:4])] = true
			return false, nil
		})
		if err != nil || len(seen) != total {
			t.Errorf("depth %d: %d of %d records, %v", depth, len(seen), total, err)
		}
		n := 0
		err = raw(b).records(0, denseLinks, 11, func([]byte) (bool, error) { n++; return n == total, nil })
		if err != nil || n != total {
			t.Errorf("depth %d: stopped after %d of %d, %v", depth, n, total, err)
		}
	}
	b, _ := nameTree(1)
	never := func([]byte) (bool, error) { return false, nil }
	wantErr(t, "type", raw(b).records(0, denseAttrs, 11, never), ErrCorrupt)
	wantErr(t, "record size", raw(b).records(0, denseLinks, 12, never), ErrCorrupt)
	wantErr(t, "address", raw(b).records(100000, denseLinks, 11, never), ErrCorrupt)
	header := func(root uint64, count uint16) *File {
		c := bytes.Clone(b)
		copy(c, sum(pack("BTHD\x00\x05", uint32(64), uint16(11), uint16(1), "\x64\x28", root, count, uint64(7))))
		return raw(c)
	}
	if err := header(none, 0).records(0, denseLinks, 11, never); err != nil {
		t.Errorf("empty index: %v", err)
	}
	wantErr(t, "leaf as root", header(38, 1).records(0, denseLinks, 11, never), ErrCorrupt)
	wantErr(t, "too many records", header(38, 9).records(0, denseLinks, 11, never), ErrCorrupt)
	// a node that points to itself ends at a limit
	loop := make([]byte, 38+64)
	copy(loop, sum(pack("BTHD\x00\x05", uint32(64), uint16(11), uint16(4), "\x64\x28", uint64(38), uint16(1), uint64(7))))
	f := raw(loop)
	f.noSum = true
	copy(loop[38:], "BTIN\x00\x05")
	wantErr(t, "loop", f.records(0, denseLinks, 11, never), ErrCorrupt)
}

// fractalHeap builds a heap with 64 byte blocks, 2 columns and a root table of
// 4 rows; blocks up to 128 bytes are direct.
func fractalHeap(change func(b []byte)) *File {
	head := pack("FRHP\x00", uint16(7), uint16(0), "\x02", uint32(100), make([]byte, 96),
		uint16(2), uint64(64), uint64(128), uint16(16), uint16(4), uint64(146), uint16(4))
	b := sum(head)
	table := pack("FHIB\x00", uint64(0), uint16(0))
	at := uint64(146 + 15 + 64 + 4)
	var blocks []byte
	base := 0
	for _, size := range []int{64, 64, 64, 64, 128, 128} {
		table = pack(table, at)
		blk := pack("FHDB\x00", uint64(0), uint16(base), uint32(0))
		for len(blk) < size {
			blk = append(blk, byte(base/64))
		}
		copy(blk[15:], pack(lookup3(blk)))
		blocks = append(blocks, blk...)
		at += uint64(size)
		base += size
	}
	table = pack(table, uint64(none), uint64(none))
	b = append(append(b, sum(table)...), blocks...)
	if change != nil {
		change(b)
	}
	return raw(b)
}

func TestFractalHeap(t *testing.T) {
	id := func(off, n int) []byte { return []byte{0, byte(off), byte(off >> 8), byte(n), 0, 0, 0} }
	h, err := fractalHeap(nil).openHeap(0)
	if err != nil {
		t.Fatal(err)
	}
	for _, off := range []int{20, 64 + 20, 128 + 20, 192 + 20, 256 + 100, 384 + 100, 20} {
		got, err := h.object(id(off, 10))
		if err != nil || !bytes.Equal(got, bytes.Repeat([]byte{byte(map[bool]int{true: off / 64, false: off / 128 * 2}[off < 256])}, 10)) {
			t.Errorf("object at %d: %v, %v", off, got, err)
		}
	}
	for name, c := range map[string]struct {
		id   []byte
		want error
	}{
		"in the block header": {id(10, 5), ErrCorrupt},
		"past the block":      {id(60, 5), ErrCorrupt},
		"nested block":        {id(512, 5), ErrUnsupported},
		"huge object":         {[]byte{0x10, 0, 0, 0, 0, 0, 0}, ErrUnsupported},
	} {
		_, err := h.object(c.id)
		wantErr(t, name, err, c.want)
	}
	h.rows = 3
	h.maxDirect = 1 << 20
	_, err = h.object(id(600, 5))
	wantErr(t, "past the table", err, ErrCorrupt)
	h.rows = 0
	_, err = h.object(id(600, 5))
	wantErr(t, "past the root block", err, ErrCorrupt)

	for name, at := range map[string]int{
		"signature": 0, "header sum": 20, "table sum": 160, "block sum": 146 + 15 + 68 + 30, "block sign": 146 + 15 + 68,
	} {
		h, err := fractalHeap(func(b []byte) { b[at] ^= 1 }).openHeap(0)
		if err == nil {
			_, err = h.object(id(20, 5))
		}
		wantErr(t, name, err, ErrCorrupt)
	}
	for name, c := range map[string]struct {
		at   int
		v    byte
		want error
	}{
		"filtered": {7, 1, ErrUnsupported}, "width": {110, 0, ErrCorrupt}, "start": {112, 65, ErrCorrupt},
		"id length": {5, 2, ErrCorrupt}, "table sign": {146, 'X', ErrCorrupt},
	} {
		f := fractalHeap(func(b []byte) { b[c.at] = c.v })
		f.noSum = true
		h, err := f.openHeap(0)
		if err == nil {
			_, err = h.object(id(20, 5))
		}
		wantErr(t, name, err, c.want)
	}
}

func TestObjectHeader(t *testing.T) {
	msg := func(typ byte, data []byte) []byte { return pack(typ, uint16(len(data)), "\x00", data) }
	v2 := func(msgs []byte) []byte { return sum(pack("OHDR\x02\x32", make([]byte, 20), uint32(len(msgs)), msgs)) }
	old := func(msgs []byte) []byte {
		return pack("\x01\x00", uint16(1), uint32(1), uint32(len(msgs)), uint32(0), msgs)
	}
	oldMsg := func(typ int, data []byte) []byte { return pack(uint16(typ), uint16(len(data)), uint32(0), data) }
	loop := func(addr, n int) []byte { return msg(msgContinue, pack(uint64(addr), uint64(n))) }
	for _, c := range []struct {
		name string
		b    []byte
		want error
	}{
		{"v2 with times", v2(msg(1, []byte("abc"))), nil},
		{"v1", old(oldMsg(1, make([]byte, 8))), nil},
		{"v2 version", pack("OHDR\x03", make([]byte, 60)), ErrUnsupported},
		{"no header", make([]byte, 60), ErrCorrupt},
		{"v2 size", pack("OHDR\x02\x02", uint32(1<<30)), ErrCorrupt},
		{"v2 past the end", pack("OHDR\x02\x02", uint32(1<<10)), ErrCorrupt},
		{"v1 size", pack("\x01\x00", uint16(1), uint32(1), uint32(1<<30), uint32(0)), ErrCorrupt},
		{"v1 past the end", pack("\x01\x00", uint16(1), uint32(1), uint32(64), uint32(0)), ErrCorrupt},
		{"v2 checksum", append(v2(nil)[:30], 1, 2, 3, 4), ErrCorrupt},
		{"message size", v2(pack("\x01", uint16(100), "\x00")), ErrCorrupt},
		{"continuation address", v2(loop(1<<30, 10)), ErrCorrupt},
		{"continuation short", v2(msg(msgContinue, []byte("abc"))), ErrCorrupt},
		{"continuation sign", v2(loop(0, 20)), ErrCorrupt},
		{"continuation tiny", append(v2(loop(54, 4)), "OCHK"...), ErrCorrupt},
		{"continuation sum", append(v2(loop(54, 9)), "OCHK\x00\x00\x00\x00\x00"...), ErrCorrupt},
		{"continuation", append(v2(loop(54, 12)), sum(pack("OCHK", msg(1, nil)))...), nil},
		{"continuation past the end", v2(loop(20, 500)), ErrCorrupt},
		{"v1 loop", old(oldMsg(msgContinue, pack(uint64(16), uint64(24)))), ErrCorrupt},
		{"many messages", v2(make([]byte, 4*(maxMessages+1))), ErrCorrupt},
	} {
		h, err := raw(c.b).openHeader(0)
		if err == nil {
			err = h.all()
		}
		if c.want != nil {
			wantErr(t, c.name, err, c.want)
		} else if err != nil {
			t.Errorf("%s: %v", c.name, err)
		} else if len(h.msgs) != 1 || h.msgs[0].typ != 1 {
			t.Errorf("%s: messages %v", c.name, h.msgs)
		}
	}
}

func TestDescribe(t *testing.T) {
	space := message{typ: msgDataspace, data: pack("\x02\x00\x00\x00")}
	typ := message{typ: msgDatatype, data: pack("\x10\x08\x00\x00", uint32(2), uint16(0), uint16(16))}
	lay := message{typ: msgLayout, data: pack("\x03\x00", uint16(2), "\xfe\xff")}
	filt := message{typ: msgFilters, data: pack("\x02\x01", uint16(1), uint16(0), uint16(0))}
	fill := message{typ: msgFill, data: pack("\x03\x20", uint32(2), "\x01\x00")}
	shared := func(m message) message { m.flags = msgShared; return m }
	with := func(m message, data []byte) message { m.data = data; return m }
	for _, c := range []struct {
		name string
		msgs []message
		want error
	}{
		{"plain", []message{space, typ, lay, fill}, nil},
		{"no layout", []message{space, typ}, ErrUnsupported},
		{"shared type", []message{space, shared(typ), lay}, ErrUnsupported},
		{"shared filters", []message{space, typ, lay, shared(filt)}, ErrUnsupported},
		{"shared fill", []message{space, typ, lay, shared(fill)}, ErrUnsupported},
		{"filters without chunks", []message{space, typ, lay, filt}, ErrCorrupt},
		{"bad space", []message{with(space, nil), typ, lay}, ErrUnsupported},
		{"bad type", []message{space, with(typ, nil), lay}, ErrCorrupt},
		{"bad layout", []message{space, typ, with(lay, nil)}, ErrUnsupported},
		{"bad filters", []message{space, typ, lay, with(filt, nil)}, ErrUnsupported},
		{"bad fill", []message{space, typ, lay, with(fill, nil)}, ErrUnsupported},
		{"fill size", []message{space, typ, lay, with(fill, pack("\x03\x20", uint32(1), "\x01"))}, ErrCorrupt},
	} {
		d := &Dataset{h: &header{msgs: c.msgs}, f: raw(nil)}
		err := d.describe()
		if c.want != nil {
			wantErr(t, c.name, err, c.want)
			continue
		}
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
		} else if v, err := d.Scalar(); err != nil || v != -2 || d.fill != 1 {
			t.Errorf("%s: %v, fill %v, %v", c.name, v, d.fill, err)
		}
	}
}

func TestAttributeMessages(t *testing.T) {
	number := pack("\x03\x00", uint16(10), uint16(12), uint16(4), "\x00_Unsigned\x00",
		"\x10\x08\x00\x00", uint32(1), uint16(0), uint16(8), "\x02\x00\x00\x00", "\x01")
	for _, c := range []struct {
		name string
		m    message
		want error
	}{
		{"_Unsigned as number", message{typ: msgAttribute, data: number}, ErrUnsupported},
		{"shared", message{typ: msgAttribute, flags: msgShared}, ErrUnsupported},
		{"corrupt", message{typ: msgAttribute}, ErrUnsupported},
		{"info version", message{typ: msgAttrInfo, data: []byte{1, 0}}, ErrUnsupported},
		{"info short", message{typ: msgAttrInfo, data: []byte{0, 0, 1}}, ErrCorrupt},
		{"info address", message{typ: msgAttrInfo, data: pack("\x00\x00", uint64(900), uint64(900))}, ErrCorrupt},
	} {
		_, err := (&header{f: raw(make([]byte, 600)), msgs: []message{c.m}}).attributes()
		wantErr(t, c.name, err, c.want)
	}
}
