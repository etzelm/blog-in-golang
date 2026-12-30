package snow

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/rand"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// Synthetic SNODAS tars and depth grids. The member names and order are
// those of the real tar of 2026-12-27: 8 products, each a .txt.gz of about
// 1 KB and then a .dat.gz. The depth grid is the 5th product.

const stamp = "2026122705"

var products = []struct{ code, suffix string }{
	{"11050lL00T0024", "DP000"},
	{"11044bS__T0024", "DP000"},
	{"11039lL00T0024", "DP000"},
	{"11038wS__A0024", "DP001"},
	{"11036tS__T0001", "HP001"}, // snow depth
	{"11034tS__T0001", "HP001"},
	{"01025SlL01T0024", "DP001"},
	{"01025SlL00T0024", "DP001"},
}

const depthMember = "us_ssmv11036tS__T0001TTNATS2026122705HP001.dat.gz"

type member struct {
	name string
	data []byte
}

func gz(b []byte) []byte {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	zw.Write(b)
	zw.Close()
	return buf.Bytes()
}

func junk(n, salt int) []byte {
	b := make([]byte, n)
	rng := rand.New(rand.NewSource(int64(salt + 1)))
	rng.Read(b)
	return b
}

// txtGz is a header file of about 1 KB once gzipped.

var (
	txtOnce  sync.Once
	txtCache [][]byte
)

func txtGz(i int) []byte {
	txtOnce.Do(func() {
		for i := range products {
			txtCache = append(txtCache, makeTxtGz(i))
		}
	})
	return txtCache[i]
}

func makeTxtGz(i int) []byte {
	var raw bytes.Buffer
	rng := rand.New(rand.NewSource(int64(12345 + i)))
	out := gz(nil)
	for len(out) < 900 { // numbers as text: about 3.3 bits a character
		fmt.Fprintf(&raw, "%d,%d\n", rng.Intn(100000), rng.Intn(100000))
		out = gz(raw.Bytes())
	}
	if len(out) > 1024 {
		panic("txt member too big for the test")
	}
	return out
}

func snodasMembers(depth []byte) []member {
	var ms []member
	for i, p := range products {
		base := "us_ssmv" + p.code + "TTNATS" + stamp + p.suffix
		dat := junk(3000, i)
		if i == 4 {
			dat = depth
		}
		ms = append(ms, member{base + ".txt.gz", txtGz(i)}, member{base + ".dat.gz", dat})
	}
	return ms
}

func buildTar(t testing.TB, ms []member, f tar.Format) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, m := range ms {
		h := &tar.Header{Name: m.name, Mode: 0o644, Size: int64(len(m.data)), Typeflag: tar.TypeReg, Format: f, ModTime: time.Unix(1766800000, 0)}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write(m.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// offsets are the header offsets of the members.
func offsets(ms []member) []int64 {
	var out []int64
	pos := int64(0)
	for _, m := range ms {
		out = append(out, pos)
		pos += block + (int64(len(m.data))+block-1)/block*block
	}
	return out
}

// sliceReader is a RangeReader over bytes that counts its reads.
type sliceReader struct {
	b     []byte
	reads int
	bytes int64
	err   error
}

func (s *sliceReader) ReadAt(off, n int64) ([]byte, error) {
	s.reads++
	if s.err != nil {
		return nil, s.err
	}
	b, err := cutTest(s.b, off, n)
	s.bytes += int64(len(b))
	return b, err
}

// Depth grid: -9999 (the real no-data value) outside the box, one cell
// outside the box above the limit (it must not matter), a position pattern
// inside the box.

func pat(r, c int) int16 {
	switch {
	case r == 0 && c == 0:
		return -9999
	case r == 1 && c == 1:
		return -1
	case r == BoxRows-1 && c == BoxCols-1:
		return 9000 // the limit itself is allowed
	}
	return int16((r*BoxCols + c) % 9001)
}

func gridGz(rows, extra int, cell func(r, c int) int16) []byte {
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	put := func(row []byte, x int, v int16) { binary.BigEndian.PutUint16(row[x*2:], uint16(v)) }
	outside := make([]byte, GridCols*2)
	for x := 0; x < GridCols; x++ {
		put(outside, x, -9999)
	}
	first := append([]byte{}, outside...)
	put(first, 0, 30000)
	row := make([]byte, GridCols*2)
	for y := 0; y < rows; y++ {
		switch {
		case y >= BoxRow0 && y < BoxRow0+BoxRows:
			copy(row, outside)
			for c := 0; c < BoxCols; c++ {
				put(row, BoxCol0+c, cell(y-BoxRow0, c))
			}
			zw.Write(row)
		case y == 0:
			zw.Write(first)
		default:
			zw.Write(outside)
		}
	}
	zw.Write(make([]byte, extra))
	zw.Close()
	return buf.Bytes()
}

var (
	goodOnce sync.Once
	goodGrid []byte
)

// goodGz is built once per test binary: it is 46 MB before compression.
func goodGz() []byte {
	goodOnce.Do(func() { goodGrid = gridGz(GridRows, 0, pat) })
	return goodGrid
}

var valid = time.Date(2026, 12, 27, 5, 0, 0, 0, time.UTC)

// ---- ParseHeader ----

func hdrBlock(t testing.TB, name string, size int64, f tar.Format) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	h := &tar.Header{Name: name, Mode: 0o644, Size: size, Typeflag: tar.TypeReg, Format: f, ModTime: time.Unix(1766800000, 0)}
	if err := tw.WriteHeader(h); err != nil {
		t.Fatal(err)
	}
	if buf.Len() != block {
		t.Fatalf("header block is %d bytes", buf.Len())
	}
	return buf.Bytes()
}

func reseal(b []byte) []byte {
	var sum int64
	for i, c := range b[:block] {
		if i >= 148 && i < 156 {
			c = ' '
		}
		sum += int64(c)
	}
	copy(b[148:156], fmt.Sprintf("%06o\x00 ", sum))
	return b
}

func setSize(b []byte, field string) []byte {
	for i := 124; i < 136; i++ {
		b[i] = 0
	}
	copy(b[124:136], field)
	return reseal(b)
}

func TestParseHeaderValid(t *testing.T) {
	for _, f := range []tar.Format{tar.FormatUSTAR, tar.FormatGNU} {
		for _, size := range []int64{0, 1, 511, 512, 513, 1234, 64 << 20} {
			b := hdrBlock(t, depthMember, size, f)
			h, err := ParseHeader(b, 4096)
			if err != nil {
				t.Fatalf("%v size %d: %v", f, size, err)
			}
			if h.Name != depthMember || h.Size != size || h.Off != 4096 {
				t.Fatalf("%v: %+v", f, h)
			}
			pad := (size + block - 1) / block * block
			if h.Data() != 4096+block || h.Next() != 4096+block+pad {
				t.Fatalf("size %d: data %d next %d", size, h.Data(), h.Next())
			}
		}
	}
	// a longer buffer is fine: only the first block counts
	b := append(hdrBlock(t, "a.txt", 3, tar.FormatUSTAR), make([]byte, 700)...)
	if _, err := ParseHeader(b, 0); err != nil {
		t.Fatal(err)
	}
	// a name that fills the whole field has no NUL
	long := strings.Repeat("a", 100)
	if h, err := ParseHeader(hdrBlock(t, long, 1, tar.FormatUSTAR), 0); err != nil || h.Name != long {
		t.Fatalf("100 character name: %v %q", err, h.Name)
	}
	// the old regular file type byte (NUL) is accepted
	old := hdrBlock(t, "a.txt", 3, tar.FormatUSTAR)
	old[156] = 0
	if _, err := ParseHeader(reseal(old), 0); err != nil {
		t.Fatalf("type NUL: %v", err)
	}
}

func TestParseHeaderRejects(t *testing.T) {
	good := func() []byte { return hdrBlock(t, "a.dat.gz", 100, tar.FormatUSTAR) }
	with := func(mut func(b []byte)) []byte { b := good(); mut(b); return b }
	for _, tc := range []struct {
		name string
		b    []byte
		want string
	}{
		{"bad checksum", with(func(b []byte) { b[0] ^= 1 }), "checksum mismatch"},
		{"checksum field not octal", with(func(b []byte) { copy(b[148:156], "zzzzzz\x00 ") }), "checksum field"},
		{"checksum field empty", with(func(b []byte) { copy(b[148:156], "        ") }), "checksum field"},
		{"bad magic", with(func(b []byte) { copy(b[257:263], "gnutar"); reseal(b) }), "not a ustar"},
		{"no magic", with(func(b []byte) { copy(b[257:263], make([]byte, 6)); reseal(b) }), "not a ustar"},
		{"directory", with(func(b []byte) { b[156] = '5'; reseal(b) }), "member type"},
		{"symlink", with(func(b []byte) { b[156] = '2'; reseal(b) }), "member type"},
		{"pax header", with(func(b []byte) { b[156] = 'x'; reseal(b) }), "member type"},
		{"gnu long name", with(func(b []byte) { b[156] = 'L'; reseal(b) }), "member type"},
		{"empty name", with(func(b []byte) { copy(b[:100], make([]byte, 100)); reseal(b) }), "empty"},
		{"name with space", with(func(b []byte) { copy(b[:8], "a b.gz\x00\x00"); reseal(b) }), "not printable"},
		{"name with control byte", with(func(b []byte) { b[1] = 1; reseal(b) }), "not printable"},
		{"name with high byte", with(func(b []byte) { b[1] = 0xc3; reseal(b) }), "not printable"},
		{"size not octal", with(func(b []byte) { setSize(b, "12x4567") }), "size field"},
		{"size digit 8", with(func(b []byte) { setSize(b, "00000000089") }), "size field"},
		{"size empty", with(func(b []byte) { setSize(b, "") }), "size field"},
		{"size negative", with(func(b []byte) { setSize(b, "-1") }), "size field"},
		{"size too large", with(func(b []byte) { setSize(b, fmt.Sprintf("%011o", int64(64<<20)+1)) }), "tar member of"},
		{"size base 256", with(func(b []byte) { b[124] = 0x80; b[135] = 1; reseal(b) }), "size field"},
		{"short block", good()[:511], "short"},
		{"empty", nil, "short"},
		{"all zero", make([]byte, block), "not a ustar"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParseHeader(tc.b, 0)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want one containing %q", err, tc.want)
			}
		})
	}
}

// ---- Scan ----

func TestScanFindsHeadersFromAnyBase(t *testing.T) {
	ms := snodasMembers(junk(5000, 99))
	tb := buildTar(t, ms, tar.FormatGNU)
	offs := offsets(ms)
	got := Scan(tb, 0)
	if len(got) != len(ms) {
		t.Fatalf("scan found %d headers, want %d", len(got), len(ms))
	}
	for i, h := range got {
		if h.Off != offs[i] || h.Name != ms[i].name || h.Size != int64(len(ms[i].data)) {
			t.Fatalf("header %d = %+v, want %s at %d", i, h, ms[i].name, offs[i])
		}
	}
	// a window that starts inside a block: 100 bytes in, base 100
	for _, base := range []int64{100, 511, 512 + 7, 3*512 - 1} {
		got := Scan(tb[base:], base)
		for _, h := range got {
			if h.Off%block != 0 {
				t.Fatalf("base %d: header at unaligned offset %d", base, h.Off)
			}
		}
		want := 0
		for _, o := range offs {
			if o >= base {
				want++
			}
		}
		if len(got) != want {
			t.Fatalf("base %d: found %d headers, want %d", base, len(got), want)
		}
		if len(got) > 0 && got[0].Name == "" {
			t.Fatalf("empty name")
		}
	}
	// a window with a broken header in the middle loses only that one
	bad := append([]byte{}, tb...)
	bad[offs[3]] ^= 0xff
	if got := Scan(bad, 0); len(got) != len(ms)-1 {
		t.Fatalf("with one broken header: %d headers", len(got))
	}
	// windows with no room for a header
	if got := Scan(tb[:block-1], 0); len(got) != 0 {
		t.Fatalf("short window: %v", got)
	}
	if got := Scan(nil, 0); len(got) != 0 {
		t.Fatalf("nil window: %v", got)
	}
}

// ---- Find ----

func TestFindDepthIsSixReads(t *testing.T) {
	depth := goodGz()
	ms := snodasMembers(depth)
	for _, f := range []tar.Format{tar.FormatUSTAR, tar.FormatGNU} {
		tb := buildTar(t, ms, f)
		r := &sliceReader{b: tb}
		h, data, err := Find(r, IsDepth)
		if err != nil {
			t.Fatal(err)
		}
		if h.Name != depthMember || !bytes.Equal(data, depth) {
			t.Fatalf("%v: wrong member %q (%d bytes)", f, h.Name, len(data))
		}
		if r.reads != 6 {
			t.Fatalf("%v: reads = %d, want 6 (4 products, the depth product, its data)", f, r.reads)
		}
		if limit := int64(len(depth)) + 5*step; r.bytes > limit {
			t.Fatalf("%v: read %d bytes, limit %d", f, r.bytes, limit)
		}
		if h.Off != offsets(ms)[9] {
			t.Fatalf("header offset %d", h.Off)
		}
	}
}

func TestFindSmallMemberNeedsNoExtraRead(t *testing.T) {
	ms := snodasMembers(junk(5000, 1))
	tb := buildTar(t, ms, tar.FormatGNU)
	// the .txt.gz of the first product: header, data and the next header in one read
	r := &sliceReader{b: tb}
	h, data, err := Find(r, func(n string) bool { return n == ms[0].name })
	if err != nil || !bytes.Equal(data, ms[0].data) || h.Off != 0 {
		t.Fatalf("%v %+v", err, h)
	}
	if r.reads != 1 {
		t.Fatalf("reads = %d, want 1: the member sits inside the step read", r.reads)
	}
	// the .txt.gz of the 3rd product is the 5th member: one read per product
	r = &sliceReader{b: tb}
	if _, data, err = Find(r, func(n string) bool { return n == ms[4].name }); err != nil || !bytes.Equal(data, ms[4].data) {
		t.Fatal(err)
	}
	if r.reads != 3 {
		t.Fatalf("reads = %d, want 3", r.reads)
	}
}

func TestFindNotFound(t *testing.T) {
	ms := snodasMembers(junk(5000, 2))
	tb := buildTar(t, ms, tar.FormatGNU)
	r := &sliceReader{b: tb}
	_, _, err := Find(r, func(string) bool { return false })
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound at the end of the archive", err)
	}
	if r.reads > len(products)+1 {
		t.Fatalf("reads = %d", r.reads)
	}
	// a hole of zero blocks in the middle also reads as the end
	holed := append([]byte{}, tb...)
	copy(holed[offsets(ms)[2]:], make([]byte, block))
	if _, _, err := Find(&sliceReader{b: holed}, IsDepth); !errors.Is(err, ErrNotFound) {
		t.Fatalf("zero block: %v", err)
	}
}

func TestFindLimitsTheWalk(t *testing.T) {
	var ms []member
	for i := 0; i < maxMembers+10; i++ {
		ms = append(ms, member{fmt.Sprintf("m%03d", i), nil})
	}
	// the depth member sits after the 64th: not reached
	ms[maxMembers] = member{depthMember, []byte("x")}
	tb := buildTar(t, ms, tar.FormatUSTAR)
	r := &sliceReader{b: tb}
	if _, _, err := Find(r, IsDepth); !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v", err)
	}
	if r.reads > maxMembers {
		t.Fatalf("reads = %d", r.reads)
	}
	// at the limit: the 64th member is still seen
	ms[maxMembers] = member{"m064", nil}
	ms[maxMembers-1] = member{depthMember, []byte("x")}
	tb = buildTar(t, ms, tar.FormatUSTAR)
	if _, d, err := Find(&sliceReader{b: tb}, IsDepth); err != nil || string(d) != "x" {
		t.Fatalf("64th member: %v", err)
	}
}

func TestFindTruncatedTar(t *testing.T) {
	ms := snodasMembers(junk(5000, 3))
	tb := buildTar(t, ms, tar.FormatGNU)
	offs := offsets(ms)
	dataEnd := offs[9] + block + 5000
	cuts := []int64{0, 1, 511, 512, 513, 1500, 2048, offs[9] - 1, offs[9], offs[9] + 511, offs[9] + 512, offs[9] + 513, dataEnd - 1}
	for c := int64(0); c < dataEnd; c += 331 {
		cuts = append(cuts, c)
	}
	for _, c := range cuts {
		r := &sliceReader{b: tb[:c]}
		_, _, err := Find(r, IsDepth)
		if err == nil {
			t.Fatalf("cut at %d: no error", c)
		}
		if errors.Is(err, ErrNotFound) && c > offs[9] {
			t.Fatalf("cut at %d inside the member reported as not found", c)
		}
	}
	// cut right after the member data: found
	_, d, err := Find(&sliceReader{b: tb[:dataEnd]}, IsDepth)
	if err != nil || !bytes.Equal(d, ms[9].data) {
		t.Fatalf("cut after the member: %v", err)
	}
	// the data are short by one byte
	if _, _, err := Find(&sliceReader{b: tb[:dataEnd-1]}, IsDepth); err == nil || !strings.Contains(err.Error(), "truncated") {
		t.Fatalf("one byte short: %v", err)
	}
	// a tar that ends inside a header block says so
	if _, _, err := Find(&sliceReader{b: tb[:offs[3]+100]}, IsDepth); err == nil {
		t.Fatal("cut inside a header")
	}
}

func TestFindGarbageHeaderMidWalk(t *testing.T) {
	ms := snodasMembers(junk(5000, 4))
	tb := buildTar(t, ms, tar.FormatGNU)
	offs := offsets(ms)
	for _, idx := range []int{1, 2, 5} {
		bad := append([]byte{}, tb...)
		for i := 0; i < block; i++ {
			bad[offs[idx]+int64(i)] = 0xaa
		}
		_, _, err := Find(&sliceReader{b: bad}, IsDepth)
		if err == nil || errors.Is(err, ErrNotFound) || !strings.Contains(err.Error(), "walk at") {
			t.Fatalf("garbage at member %d: %v", idx, err)
		}
	}
	// a header with a wrong checksum
	bad := append([]byte{}, tb...)
	bad[offs[2]+300] ^= 1
	if _, _, err := Find(&sliceReader{b: bad}, IsDepth); err == nil || errors.Is(err, ErrNotFound) {
		t.Fatalf("bad checksum: %v", err)
	}
}

func TestFindReaderErrors(t *testing.T) {
	ms := snodasMembers(junk(5000, 5))
	tb := buildTar(t, ms, tar.FormatGNU)
	boom := errors.New("boom")
	if _, _, err := Find(&sliceReader{b: tb, err: boom}, IsDepth); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	// the error comes on the data read, the last one
	r := &failAfter{sliceReader: sliceReader{b: tb}, after: 5, err: boom}
	if _, _, err := Find(r, IsDepth); !errors.Is(err, boom) {
		t.Fatalf("data read error: %v", err)
	}
}

type failAfter struct {
	sliceReader
	after int
	err   error
}

func (f *failAfter) ReadAt(off, n int64) ([]byte, error) {
	if f.reads >= f.after {
		return nil, f.err
	}
	return f.sliceReader.ReadAt(off, n)
}

// ---- DecodeBox ----

func wantCell(r, c int) int16 {
	v := pat(r, c)
	if v < 0 {
		return -1
	}
	return v
}

func TestDecodeBoxCutsTheBox(t *testing.T) {
	b, err := DecodeBox(goodGz(), valid)
	if err != nil {
		t.Fatal(err)
	}
	if b.Rows != BoxRows || b.Cols != BoxCols || len(b.MM) != BoxRows*BoxCols || !b.Valid.Equal(valid) {
		t.Fatalf("box %dx%d, %d cells, valid %v", b.Rows, b.Cols, len(b.MM), b.Valid)
	}
	for r := 0; r < BoxRows; r++ {
		for c := 0; c < BoxCols; c++ {
			if got := b.MM[r*BoxCols+c]; got != wantCell(r, c) {
				t.Fatalf("cell %d,%d = %d, want %d", r, c, got, wantCell(r, c))
			}
		}
	}
	// the cell of row 0 and the limit value are in
	if b.MM[0] != -1 || b.MM[len(b.MM)-1] != 9000 {
		t.Fatalf("corners %d %d", b.MM[0], b.MM[len(b.MM)-1])
	}
	// edges: 52.8745833 - 1010/120 and -124.73375 + 280/120
	if math.Abs(b.North-(52.874583333333-1010.0/120)) > 1e-9 || math.Abs(b.West-(-124.73375+280.0/120)) > 1e-9 || b.Step != 1.0/120 {
		t.Fatalf("north %v west %v step %v", b.North, b.West, b.Step)
	}
	if math.Abs(b.North-44.4579) > 1e-3 || math.Abs(b.West-(-122.4004)) > 1e-3 {
		t.Fatalf("north %v west %v do not match the terrain box", b.North, b.West)
	}
	// the box holds the terrain box: 43.70 to 44.45 N, 122.40 to 120.95 W
	if south := b.North - float64(b.Rows)*b.Step; south > 43.70 {
		t.Fatalf("south edge %v", south)
	}
	if east := b.West + float64(b.Cols)*b.Step; east < -120.95-0.01 {
		t.Fatalf("east edge %v", east)
	}
}

func TestDecodeBoxRejects(t *testing.T) {
	good := goodGz()
	t.Run("not gzip", func(t *testing.T) {
		if _, err := DecodeBox([]byte("not a gzip stream at all"), valid); err == nil || !strings.Contains(err.Error(), "gzip") {
			t.Fatalf("err = %v", err)
		}
		if _, err := DecodeBox(nil, valid); err == nil {
			t.Fatal("nil input accepted")
		}
	})
	t.Run("empty stream", func(t *testing.T) {
		if _, err := DecodeBox(gz(nil), valid); err == nil || !strings.Contains(err.Error(), "row 0") {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("truncated gzip", func(t *testing.T) {
		if _, err := DecodeBox(good[:len(good)/2], valid); err == nil {
			t.Fatal("truncated stream accepted")
		}
	})
	t.Run("corrupt crc", func(t *testing.T) {
		bad := append([]byte{}, good...)
		bad[len(bad)-8] ^= 0xff // the CRC32 in the trailer
		_, err := DecodeBox(bad, valid)
		if !errors.Is(err, gzip.ErrChecksum) {
			t.Fatalf("err = %v, want a checksum error", err)
		}
	})
	t.Run("corrupt length trailer", func(t *testing.T) {
		bad := append([]byte{}, good...)
		bad[len(bad)-1] ^= 0xff
		if _, err := DecodeBox(bad, valid); err == nil {
			t.Fatal("bad length trailer accepted")
		}
	})
	t.Run("one row short", func(t *testing.T) {
		_, err := DecodeBox(gridGz(GridRows-1, 0, pat), valid)
		if err == nil || !strings.Contains(err.Error(), fmt.Sprintf("row %d", GridRows-1)) {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("one byte extra", func(t *testing.T) {
		_, err := DecodeBox(gridGz(GridRows, 1, pat), valid)
		if err == nil || !strings.Contains(err.Error(), "larger") {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("value 9001", func(t *testing.T) {
		_, err := DecodeBox(gridGz(GridRows, 0, func(r, c int) int16 {
			if r == 40 && c == 100 {
				return 9001
			}
			return pat(r, c)
		}), valid)
		if err == nil || !strings.Contains(err.Error(), "9001") {
			t.Fatalf("err = %v", err)
		}
	})
}

func TestBoxAt(t *testing.T) {
	b := NewBox(valid)
	for r := 0; r < BoxRows; r++ {
		for c := 0; c < BoxCols; c++ {
			b.MM[r*BoxCols+c] = wantCell(r, c)
		}
	}
	centre := func(r, c int) (float64, float64) {
		return b.North - (float64(r)+0.5)*b.Step, b.West + (float64(c)+0.5)*b.Step
	}
	for _, tc := range []struct {
		name string
		r, c int
		want int16
		ok   bool
	}{
		{"north-west corner has no data", 0, 0, -1, false},
		{"no data cell", 1, 1, -1, false},
		{"first row", 0, 1, 1, true},
		{"north-east", 0, BoxCols - 1, wantCell(0, BoxCols-1), true},
		{"south-west", BoxRows - 1, 0, wantCell(BoxRows-1, 0), true},
		{"south-east", BoxRows - 1, BoxCols - 1, 9000, true},
		{"middle", 45, 87, wantCell(45, 87), true},
	} {
		lat, lon := centre(tc.r, tc.c)
		v, ok := b.At(lat, lon)
		if v != tc.want || ok != tc.ok {
			t.Errorf("%s: At = %d %v, want %d %v", tc.name, v, ok, tc.want, tc.ok)
		}
	}
	// the edges: inclusive at the north and west edge, outside beyond all four
	if v, ok := b.At(b.North, b.West+1.5*b.Step); v != 1 || !ok {
		t.Errorf("north edge: %d %v", v, ok)
	}
	if v, ok := b.At(b.North-1.5*b.Step, b.West); v != wantCell(1, 0) || !ok {
		t.Errorf("west edge: %d %v", v, ok)
	}
	for name, p := range map[string][2]float64{
		"above north":       {b.North + 1e-9, b.West + 5*b.Step},
		"left of west":      {b.North - 5*b.Step, b.West - 1e-9},
		"below south":       {b.North - (BoxRows+0.5)*b.Step, b.West + 5*b.Step},
		"right of east":     {b.North - 5*b.Step, b.West + (BoxCols+0.5)*b.Step},
		"far away":          {0, 0},
		"just below south":  {b.North - float64(BoxRows)*b.Step - 1e-6, b.West + 5*b.Step},
		"just right of end": {b.North - 5*b.Step, b.West + float64(BoxCols)*b.Step + 1e-6},
	} {
		if v, ok := b.At(p[0], p[1]); ok {
			t.Errorf("%s: At = %d true, want outside", name, v)
		}
	}
	// the last row and column are in
	if _, ok := b.At(b.North-(BoxRows-0.5)*b.Step, b.West+(BoxCols-0.5)*b.Step); !ok {
		t.Error("last cell is outside")
	}
	// every station sits in the box
	for _, s := range Sites {
		if _, ok := NewBox(valid).At(s.Lat, s.Lon); !ok {
			t.Errorf("%s is outside the box", s.Name)
		}
	}
}

func TestValidTimeAndIsDepth(t *testing.T) {
	got, err := ValidTime(depthMember)
	if err != nil || !got.Equal(valid) {
		t.Fatalf("%v %v", got, err)
	}
	if !IsDepth(depthMember) {
		t.Fatal("depth member not recognised")
	}
	for _, name := range []string{
		"",
		"us_ssmv11036tS__T0001TTNATS2026122705HP001.txt.gz",
		"us_ssmv11034tS__T0001TTNATS2026122705HP001.dat.gz",
		"us_ssmv11036tS__T0001TTNATS2026122705HP002.dat.gz",
		"us_ssmv11036tS__T0001TTNATS202612270HP001.dat.gz",
		"us_ssmv11036tS__T0001TTNATS20261227055HP001.dat.gz",
		"x/us_ssmv11036tS__T0001TTNATS2026122705HP001.dat.gz",
		"us_ssmv11036tS__T0001TTNATS2026122705HP001.dat.gz\n",
		"us_ssmv11036tS__T0001TTNATS2026133305HP001.dat.gz", // month 13: matches, does not parse
	} {
		if _, err := ValidTime(name); err == nil {
			t.Errorf("ValidTime(%q) accepted", name)
		}
	}
	if IsDepth("us_ssmv11034tS__T0001TTNATS2026122705HP001.dat.gz") || IsDepth(depthMember+"x") {
		t.Fatal("IsDepth too loose")
	}
	// a new day, hour 05 each time
	if got, _ := ValidTime("us_ssmv11036tS__T0001TTNATS2027010105HP001.dat.gz"); !got.Equal(time.Date(2027, 1, 1, 5, 0, 0, 0, time.UTC)) {
		t.Fatalf("new year: %v", got)
	}
}

// ---- SNOTEL ----

var nowT = time.Date(2026, 12, 27, 0, 30, 0, 0, time.UTC) // 16:30 PST on 2026-12-26

const fixturePath = "../fixtures/snotel-20261226.json"

func readFixture(t testing.TB) []byte {
	t.Helper()
	b, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

type pt struct {
	date string
	v    *float64
}

func fp(v float64) *float64 { return &v }

func stJSON(triplet, elem, unit string, pts ...pt) string {
	var vals []string
	for _, p := range pts {
		if p.v == nil {
			vals = append(vals, fmt.Sprintf(`{"date":%q,"value":null}`, p.date))
		} else {
			vals = append(vals, fmt.Sprintf(`{"date":%q,"value":%v}`, p.date, *p.v))
		}
	}
	return fmt.Sprintf(`{"stationTriplet":%q,"data":[{"stationElement":{"elementCode":%q,"storedUnitCode":%q},"values":[%s]}]}`, triplet, elem, unit, strings.Join(vals, ","))
}

func arr(sts ...string) []byte { return []byte("[" + strings.Join(sts, ",") + "]") }

var t0 = Sites[0].Triplet

func TestParseSnotelFixture(t *testing.T) {
	body := readFixture(t)
	rs, err := ParseSnotel(body, nowT)
	if err != nil {
		t.Fatal(err)
	}
	if len(rs) != 9 {
		t.Fatalf("readings = %d, want 9", len(rs))
	}
	// the expected values from an independent read of the file
	var raw []struct {
		StationTriplet string
		Data           []struct {
			Values []struct {
				Date  string
				Value *float64
			}
		}
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		t.Fatal(err)
	}
	want := map[string]Reading{}
	for _, s := range raw {
		var site Site
		for _, x := range Sites {
			if x.Triplet == s.StationTriplet {
				site = x
			}
		}
		var bestDate string
		var bestV float64
		for _, v := range s.Data[0].Values {
			if v.Value != nil && v.Date > bestDate {
				bestDate, bestV = v.Date, *v.Value
			}
		}
		tm, err := time.ParseInLocation("2006-01-02 15:04", bestDate, time.FixedZone("PST", -8*3600))
		if err != nil {
			t.Fatal(err)
		}
		want[s.StationTriplet] = Reading{Triplet: s.StationTriplet, ElevM: site.ElevM, MM: int(math.Round(bestV * 25.4)), Time: tm.UTC()}
	}
	for i, r := range rs {
		w, ok := want[r.Triplet]
		if !ok {
			t.Fatalf("unexpected station %s", r.Triplet)
		}
		if r.MM != w.MM || !r.Time.Equal(w.Time) || r.ElevM != w.ElevM {
			t.Errorf("%s = %+v, want %+v", r.Triplet, r, w)
		}
		if i > 0 && rs[i-1].ElevM > r.ElevM {
			t.Errorf("not sorted by elevation at %d", i)
		}
		if r.Time.Location() != time.UTC {
			t.Errorf("%s time is not UTC", r.Triplet)
		}
	}
	// two values by hand: Smith Ridge 6 in at 16:00 PST, Hogg Pass 39 in
	for _, r := range rs {
		switch r.Triplet {
		case "1167:OR:SNTL":
			if r.MM != 152 || !r.Time.Equal(time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)) {
				t.Errorf("Smith Ridge %+v", r)
			}
		case "526:OR:SNTL":
			if r.MM != 991 {
				t.Errorf("Hogg Pass %+v", r)
			}
		}
	}
}

// The fetch layer and the fixtures call ParseSnotel with a zero time and
// say that ages are checked later.
func TestParseSnotelZeroNowKeepsReadings(t *testing.T) {
	rs, err := ParseSnotel(readFixture(t), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rs) != 9 {
		t.Fatalf("ParseSnotel with a zero now kept %d of 9 readings", len(rs))
	}
}

func TestParseSnotelSkips(t *testing.T) {
	a, b, c := Sites[0].Triplet, Sites[1].Triplet, Sites[2].Triplet
	d := func(h string) string { return "2026-12-26 " + h }
	for _, tc := range []struct {
		name string
		body []byte
		want map[string]int // triplet to mm
	}{
		{"latest wins, not the last listed", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), fp(10)}, pt{d("14:00"), fp(5)}, pt{d("15:00"), fp(7)})), map[string]int{a: 254}},
		{"null falls back to the one before", arr(stJSON(a, "SNWD", "in", pt{d("15:00"), fp(5)}, pt{d("16:00"), nil})), map[string]int{a: 127}},
		{"all null", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), nil})), map[string]int{}},
		{"unknown station", arr(stJSON("999:OR:SNTL", "SNWD", "in", pt{d("16:00"), fp(5)})), map[string]int{}},
		{"wrong element", arr(stJSON(a, "WTEQ", "in", pt{d("16:00"), fp(5)})), map[string]int{}},
		{"wrong unit", arr(stJSON(a, "SNWD", "cm", pt{d("16:00"), fp(5)})), map[string]int{}},
		{"negative", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), fp(-1)})), map[string]int{}},
		{"over 400 in", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), fp(401)})), map[string]int{}},
		{"400 in is the limit", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), fp(400)})), map[string]int{a: 10160}},
		{"zero depth is a reading", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), fp(0)})), map[string]int{a: 0}},
		{"rounding", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), fp(0.5)})), map[string]int{a: 13}}, // 12.7
		{"bad date", arr(stJSON(a, "SNWD", "in", pt{"2026-12-26T16:00", fp(5)}, pt{"", fp(6)})), map[string]int{}},
		{"bad value falls back", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), fp(401)}, pt{d("15:00"), fp(3)})), map[string]int{a: 76}},
		{"two stations", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), fp(1)}), stJSON(b, "SNWD", "in", pt{d("16:00"), fp(2)}), stJSON(c, "TAVG", "degF", pt{d("16:00"), fp(30)})), map[string]int{a: 25, b: 51}},
		{"duplicate station: the first reading wins", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), fp(1)}), stJSON(a, "SNWD", "in", pt{d("16:00"), fp(9)})), map[string]int{a: 25}},
		{"duplicate station: the first had none", arr(stJSON(a, "SNWD", "in", pt{d("16:00"), nil}), stJSON(a, "SNWD", "in", pt{d("16:00"), fp(9)})), map[string]int{a: 229}},
		{"empty list", []byte(`[]`), map[string]int{}},
		{"null", []byte(`null`), map[string]int{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rs, err := ParseSnotel(tc.body, nowT)
			if err != nil {
				t.Fatal(err)
			}
			got := map[string]int{}
			for _, r := range rs {
				got[r.Triplet] = r.MM
			}
			if len(got) != len(rs) || fmt.Sprint(got) != fmt.Sprint(tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
	// the other element of a station that has two
	both := `[{"stationTriplet":"` + a + `","data":[` +
		`{"stationElement":{"elementCode":"TAVG","storedUnitCode":"degF"},"values":[{"date":"2026-12-26 16:00","value":30}]},` +
		`{"stationElement":{"elementCode":"SNWD","storedUnitCode":"in"},"values":[{"date":"2026-12-26 16:00","value":2}]}]}]`
	if rs, err := ParseSnotel([]byte(both), nowT); err != nil || len(rs) != 1 || rs[0].MM != 51 {
		t.Fatalf("two elements: %v %v", rs, err)
	}
}

func TestParseSnotelAgeAndFuture(t *testing.T) {
	a := Sites[0].Triplet
	body := arr(stJSON(a, "SNWD", "in", pt{"2026-12-26 10:00", fp(5)})) // 18:00 UTC
	at := time.Date(2026, 12, 26, 18, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name string
		now  time.Time
		keep bool
	}{
		{"just now", at.Add(time.Minute), true},
		{"exactly 6 h old", at.Add(MaxReadingAge), true},
		{"6 h and a second", at.Add(MaxReadingAge + time.Second), false},
		{"a day old", at.Add(24 * time.Hour), false},
		{"10 min ahead of the clock", at.Add(-10 * time.Minute), true},
		{"10 min and a second ahead", at.Add(-10*time.Minute - time.Second), false},
		{"hours ahead", at.Add(-5 * time.Hour), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rs, err := ParseSnotel(body, tc.now)
			if err != nil {
				t.Fatal(err)
			}
			if (len(rs) == 1) != tc.keep {
				t.Fatalf("readings = %v, keep = %v", rs, tc.keep)
			}
		})
	}
	// an old reading does not hide an older one that is still fresh enough: the latest is judged
	two := arr(stJSON(a, "SNWD", "in", pt{"2026-12-26 10:00", fp(5)}, pt{"2026-12-26 14:00", fp(6)}))
	if rs, _ := ParseSnotel(two, at.Add(7*time.Hour)); len(rs) != 1 || rs[0].MM != 152 {
		t.Fatalf("age filter on several values: %v", rs)
	}
}

func TestParseSnotelErrors(t *testing.T) {
	for name, body := range map[string][]byte{
		"empty":         nil,
		"truncated":     []byte(`[{"stationTriplet":"1167:OR:SNTL","data":[`),
		"object":        []byte(`{"stationTriplet":"1167:OR:SNTL"}`),
		"not json":      []byte(`<html>503</html>`),
		"wrong type":    []byte(`[{"stationTriplet":5}]`),
		"value string":  arr(strings.Replace(stJSON(t0, "SNWD", "in", pt{"2026-12-26 16:00", fp(5)}), `"value":5`, `"value":"5"`, 1)),
		"station fails": []byte(`[1,2,3]`),
	} {
		if _, err := ParseSnotel(body, nowT); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
	mk := func(n int) []byte {
		var sts []string
		for i := 0; i < n; i++ {
			sts = append(sts, stJSON(fmt.Sprintf("%d:OR:SNTL", 9000+i), "SNWD", "in"))
		}
		return arr(sts...)
	}
	if _, err := ParseSnotel(mk(64), nowT); err != nil {
		t.Fatalf("64 stations: %v", err)
	}
	if _, err := ParseSnotel(mk(65), nowT); err == nil || !strings.Contains(err.Error(), "too many") {
		t.Fatalf("65 stations: %v", err)
	}
}

func TestSitesAndTriplets(t *testing.T) {
	if len(Sites) != 9 {
		t.Fatalf("sites = %d", len(Sites))
	}
	parts := strings.Split(Triplets(), ",")
	if len(parts) != len(Sites) {
		t.Fatalf("triplets = %v", parts)
	}
	for i, s := range Sites {
		if parts[i] != s.Triplet {
			t.Errorf("triplet %d = %s", i, parts[i])
		}
		if i > 0 && Sites[i-1].ElevM > s.ElevM {
			t.Errorf("%s is below the one before it", s.Name)
		}
	}
	if math.Abs(Sites[0].ElevM-3270*0.3048) > 1e-9 {
		t.Fatalf("elevation %v", Sites[0].ElevM)
	}
}

func rd(elev float64, mm int) Reading { return Reading{Triplet: "x", ElevM: elev, MM: mm} }

func TestFitDepth(t *testing.T) {
	t.Run("too few", func(t *testing.T) {
		if _, ok := FitDepth([]Reading{rd(1000, 100), rd(1100, 200), rd(1200, 300)}); ok {
			t.Fatal("3 stations made a fit")
		}
		if _, ok := FitDepth(nil); ok {
			t.Fatal("no stations made a fit")
		}
	})
	t.Run("all zero is none", func(t *testing.T) {
		f, ok := FitDepth([]Reading{rd(1000, 0), rd(1100, 0), rd(1200, 0), rd(1300, 0)})
		if !ok || !f.None || f.N != 4 || f.LowM != 1000 || f.HighM != 1300 || f.MMPerM != 0 {
			t.Fatalf("%+v %v", f, ok)
		}
	})
	t.Run("not increasing", func(t *testing.T) {
		for name, rs := range map[string][]Reading{
			"decreasing": {rd(1000, 400), rd(1100, 300), rd(1200, 200), rd(1300, 100)},
			"flat":       {rd(1000, 100), rd(1100, 100), rd(1200, 100), rd(1300, 100)},
			"same elev":  {rd(1000, 100), rd(1000, 200), rd(1000, 300), rd(1000, 400)},
		} {
			if f, ok := FitDepth(rs); ok {
				t.Errorf("%s: fit %+v", name, f)
			}
		}
	})
	t.Run("exact line", func(t *testing.T) {
		var rs []Reading
		for _, e := range []float64{1000, 1100, 1250, 1500, 1700} {
			rs = append(rs, rd(e, int(3*(e-900))))
		}
		f, ok := FitDepth(rs)
		if !ok || f.None || f.N != 5 || math.Abs(f.MMPerM-3) > 1e-9 || math.Abs(f.ZeroM-900) > 1e-6 || f.LowM != 1000 || f.HighM != 1700 {
			t.Fatalf("%+v %v", f, ok)
		}
	})
	t.Run("one station with snow is enough", func(t *testing.T) {
		f, ok := FitDepth([]Reading{rd(1000, 0), rd(1100, 0), rd(1200, 0), rd(1300, 300)})
		if !ok || f.None || f.MMPerM <= 0 {
			t.Fatalf("%+v %v", f, ok)
		}
	})
	t.Run("fixture", func(t *testing.T) {
		rs, err := ParseSnotel(readFixture(t), nowT)
		if err != nil {
			t.Fatal(err)
		}
		f, ok := FitDepth(rs)
		if !ok || f.None || f.N != 9 {
			t.Fatalf("%+v %v", f, ok)
		}
		// an independent least squares
		var sx, sy, sxx, sxy float64
		for _, r := range rs {
			sx, sy, sxx, sxy = sx+r.ElevM, sy+float64(r.MM), sxx+r.ElevM*r.ElevM, sxy+r.ElevM*float64(r.MM)
		}
		n := float64(len(rs))
		slope := (n*sxy - sx*sy) / (n*sxx - sx*sx)
		icpt := (sy - slope*sx) / n
		if math.Abs(f.MMPerM-slope) > 1e-9 || math.Abs(f.ZeroM-(-icpt/slope)) > 1e-6 {
			t.Fatalf("fit %+v, want slope %v zero %v", f, slope, -icpt/slope)
		}
		if f.MMPerM <= 0 || f.ZeroM <= 0 || f.ZeroM >= f.HighM {
			t.Fatalf("not a sane line: %+v", f)
		}
		if math.Abs(f.LowM-Sites[0].ElevM) > 1e-9 || math.Abs(f.HighM-Sites[8].ElevM) > 1e-9 {
			t.Fatalf("range %v..%v", f.LowM, f.HighM)
		}
	})
}

// cellOf is the index of a site's cell in the box.
func cellOf(b *Box, s Site) int {
	r := int((b.North - s.Lat) / b.Step)
	c := int((s.Lon - b.West) / b.Step)
	return r*b.Cols + c
}

func reading(s Site, mm int) Reading { return Reading{Triplet: s.Triplet, ElevM: s.ElevM, MM: mm} }

func TestCompare(t *testing.T) {
	b := NewBox(valid)
	// diffs model - station
	set := func(i int, model int16, station int) Reading {
		b.MM[cellOf(b, Sites[i])] = model
		return reading(Sites[i], station)
	}
	t.Run("odd", func(t *testing.T) {
		rs := []Reading{set(0, 110, 100), set(1, 250, 200), set(2, 130, 100)} // 10 50 30
		c, ok := Compare(b, rs)
		if !ok || c.N != 3 || c.MedianMM != 30 {
			t.Fatalf("%+v %v", c, ok)
		}
	})
	t.Run("even", func(t *testing.T) {
		rs := []Reading{set(0, 110, 100), set(1, 120, 100), set(2, 130, 100), set(3, 141, 100)} // 10 20 30 41
		c, ok := Compare(b, rs)
		if !ok || c.N != 4 || c.MedianMM != 25 {
			t.Fatalf("%+v %v", c, ok)
		}
	})
	t.Run("model below the station", func(t *testing.T) {
		rs := []Reading{set(0, 0, 100), set(1, 0, 300), set(2, 0, 200)} // -100 -300 -200
		c, ok := Compare(b, rs)
		if !ok || c.MedianMM != -200 {
			t.Fatalf("%+v %v", c, ok)
		}
	})
	t.Run("one", func(t *testing.T) {
		c, ok := Compare(b, []Reading{set(4, 500, 100)})
		if !ok || c.N != 1 || c.MedianMM != 400 {
			t.Fatalf("%+v %v", c, ok)
		}
	})
	t.Run("stations without model data are left out", func(t *testing.T) {
		rs := []Reading{set(0, 110, 100), set(1, -1, 200), set(2, 130, 100)}
		c, ok := Compare(b, rs)
		if !ok || c.N != 2 || c.MedianMM != 20 {
			t.Fatalf("%+v %v", c, ok)
		}
	})
	t.Run("no overlap", func(t *testing.T) {
		rs := []Reading{set(0, -1, 100), set(1, -1, 200)}
		if c, ok := Compare(b, rs); ok {
			t.Fatalf("%+v", c)
		}
		if _, ok := Compare(b, nil); ok {
			t.Fatal("no readings")
		}
		if _, ok := Compare(b, []Reading{{Triplet: "999:OR:SNTL", MM: 5}}); ok {
			t.Fatal("unknown station")
		}
	})
}
