// Package hdf5 reads a window of one dataset out of a NOAA GOES-R ABI Level 2
// file (netCDF4, which is HDF5) through random access reads, so a server can
// fetch only the chunks it needs with HTTP range requests.
//
// It understands what those files use: superblock versions 0, 2 and 3, object
// headers 1 and 2, groups as link messages, dense links or symbol tables,
// fixed and floating point numbers of 1 to 8 bytes, compact, contiguous and
// chunked (version 1 B-tree) layouts, and the deflate, shuffle and fletcher32
// filters. Everything else is rejected with ErrUnsupported. The package uses
// the Go standard library only, never panics on bad input and never sizes an
// allocation from a file value without a limit check first.
package hdf5

import (
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
)

// Errors returned by this package. They are wrapped with detail, so test with
// errors.Is. An error of the reader itself is returned unchanged.
var (
	ErrCorrupt     = errors.New("hdf5: corrupt or truncated file")
	ErrUnsupported = errors.New("hdf5: unsupported file feature")
	ErrTooLarge    = errors.New("hdf5: request exceeds a limit")
	ErrNotFound    = errors.New("hdf5: no such dataset")
	ErrWindow      = errors.New("hdf5: window not inside the dataset")
)

func corrupt(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrCorrupt, fmt.Sprintf(format, a...))
}

func unsupported(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrUnsupported, fmt.Sprintf(format, a...))
}

func tooLarge(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrTooLarge, fmt.Sprintf(format, a...))
}

// ReaderAt reads parts of the file (upstream.Ranger in production). It returns
// n bytes at off, or fewer near the end of the file.
type ReaderAt interface {
	ReadAt(off, n int64) ([]byte, error)
}

// Limits bounds the work done for one file. Zero fields use the defaults.
type Limits struct {
	// Block is the size of a metadata cache block; small reads are rounded
	// out to whole blocks.
	Block int64
	// Gap is the most unneeded bytes read to join two chunk reads into one.
	Gap int64
	// MaxReads and MaxBytes cap the ReadAt calls and the bytes asked for
	// over the life of the File.
	MaxReads int
	MaxBytes int64
	// MaxCells caps the cells of one window.
	MaxCells int
}

// DefaultLimits returns the limits used for zero fields.
func DefaultLimits() Limits {
	return Limits{Block: 64 << 10, Gap: 256 << 10, MaxReads: 256, MaxBytes: 64 << 20, MaxCells: 1 << 20}
}

const (
	minHead    = 512
	maxHead    = 16 << 20
	maxEOF     = 1 << 40  // largest file size accepted
	maxChunk   = 16 << 20 // decoded bytes of one chunk
	maxDecoded = 64 << 20 // decoded bytes of all chunks of one window
	maxNodes   = 1024     // index nodes visited in one search
	maxKids    = 4096     // children of one version 1 index node, 64 is usual
	maxRank    = 32
)

// Open reads the first head bytes in one read, keeps them as a cache and
// parses the superblock. A head that covers the metadata at the front of the
// file (128 KiB for ABI L2) saves requests later.
func Open(r ReaderAt, head int64) (*File, error) {
	return OpenLimits(r, head, Limits{})
}

// OpenLimits is Open with limits.
func OpenLimits(r ReaderAt, head int64, limits Limits) (*File, error) {
	return open(r, head, limits, false)
}

// open is OpenLimits. noSum skips the metadata checksums, so that tests can
// reach the parsers behind them with damaged input.
func open(r ReaderAt, head int64, limits Limits, noSum bool) (*File, error) {
	if r == nil {
		return nil, corrupt("nil reader")
	}
	def := DefaultLimits()
	if limits.Block <= 0 {
		limits.Block = def.Block
	}
	if limits.Gap <= 0 {
		limits.Gap = def.Gap
	}
	if limits.MaxReads <= 0 {
		limits.MaxReads = def.MaxReads
	}
	if limits.MaxBytes <= 0 {
		limits.MaxBytes = def.MaxBytes
	}
	if limits.MaxCells <= 0 {
		limits.MaxCells = def.MaxCells
	}
	limits.Block = min(max(limits.Block, 512), 1<<20)
	limits.Gap = min(limits.Gap, maxGroup)
	limits.MaxCells = min(limits.MaxCells, 1<<30)
	f := &File{r: r, lim: limits, blocks: map[int64][]byte{}, noSum: noSum}
	var err error
	if f.head, err = f.fetch(0, min(max(head, minHead), maxHead)); err != nil {
		return nil, err
	}
	rootAddr, err := f.superblock()
	if err != nil {
		return nil, err
	}
	if f.root, err = f.openHeader(rootAddr); err != nil {
		return nil, f.wrap("root group", err)
	}
	return f, nil
}

// Dataset is one numeric dataset of the root group.
type Dataset struct {
	// Shape holds the dimensions, empty for a scalar.
	Shape []int

	f       *File
	h       *header
	typ     numType
	layout  layout
	filters []filter
	fill    float64

	attrs   map[string]attr
	attrErr error
}

// Dataset opens a dataset of the root group by name. For integer types it also
// reads the attributes, because _Unsigned changes how the values are read.
func (f *File) Dataset(name string) (*Dataset, error) {
	addr, err := f.lookup(name)
	if err != nil {
		return nil, f.wrap("dataset "+strconv.Quote(name), err)
	}
	d, err := f.openDataset(addr)
	if err != nil {
		return nil, f.wrap("dataset "+strconv.Quote(name), err)
	}
	return d, nil
}

// wrap adds detail to an error, but leaves one of the reader as it is.
func (f *File) wrap(what string, err error) error {
	if f.readErr != nil {
		return err
	}
	return fmt.Errorf("%w (%s)", err, what)
}

// loadAttrs reads the attributes once. The error is kept for Err.
func (d *Dataset) loadAttrs() {
	if d.attrs == nil {
		d.attrs, d.attrErr = d.h.attributes()
	}
}

// Attr returns a numeric attribute with one element, as stored. The one
// exception is _FillValue of a signed dataset marked _Unsigned: it is returned
// unsigned, so it compares with the values of Window. Attributes of other
// types or sizes report false. If reading them can fail (see Err), check Err
// after a false.
func (d *Dataset) Attr(name string) (float64, bool) {
	d.loadAttrs()
	a := d.attrs[name]
	return a.num, a.kind == attrNumber
}

// AttrString returns a fixed length string attribute.
func (d *Dataset) AttrString(name string) (string, bool) {
	d.loadAttrs()
	a := d.attrs[name]
	return a.str, a.kind == attrString
}

// Err returns the error met while reading the attributes of a floating point
// dataset, which happens on the first Attr or AttrString call. For integer
// datasets File.Dataset has already returned it.
func (d *Dataset) Err() error { return d.attrErr }

// Scalar returns the value of a scalar or one-element dataset.
func (d *Dataset) Scalar() (float64, error) {
	if len(d.Shape) > 2 {
		return 0, unsupported("%d dimensions", len(d.Shape))
	}
	for _, n := range d.Shape {
		if n != 1 {
			return 0, fmt.Errorf("%w: shape %v is not a scalar", ErrWindow, d.Shape)
		}
	}
	v, err := d.window(0, 0, 1, 1)
	if err != nil {
		return 0, err
	}
	return v[0], nil
}

// Values returns n values of a 1D dataset from start on.
func (d *Dataset) Values(start, n int) ([]float64, error) {
	if len(d.Shape) != 1 {
		return nil, fmt.Errorf("%w: Values on %d dimensions, want 1", ErrWindow, len(d.Shape))
	}
	return d.window(0, start, 1, n)
}

// Window returns rows x cols values of a 2D dataset, row-major, from row0 and
// col0 on. Values are as stored (no scale_factor or add_offset), with signed
// types read as unsigned when the dataset says _Unsigned = "true". Cells of
// chunks that were never written hold the fill value. 8-byte integers beyond
// 2^53 lose their low bits in a float64.
func (d *Dataset) Window(row0, col0, rows, cols int) ([]float64, error) {
	if len(d.Shape) != 2 {
		return nil, fmt.Errorf("%w: Window on %d dimensions, want 2", ErrWindow, len(d.Shape))
	}
	return d.window(row0, col0, rows, cols)
}

// dims2 is the shape as rows and columns: one row for 1D and scalar.
func (d *Dataset) dims2() (int, int) {
	switch len(d.Shape) {
	case 0:
		return 1, 1
	case 1:
		return 1, d.Shape[0]
	}
	return d.Shape[0], d.Shape[1]
}

// window reads a dataset of up to two dimensions.
func (d *Dataset) window(row0, col0, rows, cols int) ([]float64, error) {
	nr, nc := d.dims2()
	if row0 < 0 || col0 < 0 || rows <= 0 || cols <= 0 || rows > nr || cols > nc || row0 > nr-rows || col0 > nc-cols {
		return nil, fmt.Errorf("%w: %dx%d at %d,%d in %v", ErrWindow, rows, cols, row0, col0, d.Shape)
	}
	if rows > d.f.lim.MaxCells/cols {
		return nil, tooLarge("window of %dx%d cells, limit %d", rows, cols, d.f.lim.MaxCells)
	}
	switch d.layout.class {
	case layoutCompact:
		return d.fromRows(row0, col0, rows, cols, func(rs []span) ([][]byte, error) {
			out := make([][]byte, len(rs))
			for i, s := range rs {
				out[i] = d.layout.compact[s.off : s.off+s.n]
			}
			return out, nil
		})
	case layoutContiguous:
		if d.layout.addr == undefined {
			out := make([]float64, rows*cols)
			d.fillAll(out)
			return out, nil
		}
		if d.layout.addr >= uint64(d.f.eof) {
			return nil, corrupt("data at %d outside the file of %d bytes", d.layout.addr, d.f.eof)
		}
		return d.fromRows(row0, col0, rows, cols, func(rs []span) ([][]byte, error) {
			for i := range rs {
				rs[i].off += int64(d.layout.addr)
			}
			return d.f.readSpans(rs)
		})
	}
	return d.fromChunks(row0, col0, rows, cols)
}

func (d *Dataset) fillAll(out []float64) {
	if d.fill != 0 {
		for i := range out {
			out[i] = d.fill
		}
	}
}

// fromRows cuts the window out of row-major data. get returns the bytes at
// offsets relative to the first element.
func (d *Dataset) fromRows(row0, col0, rows, cols int, get func([]span) ([][]byte, error)) ([]float64, error) {
	_, nc := d.dims2()
	size := int64(d.typ.size)
	rs := make([]span, rows)
	for r := range rs {
		rs[r] = span{off: (int64(row0+r)*int64(nc) + int64(col0)) * size, n: int64(cols) * size}
	}
	parts, err := get(rs)
	if err != nil {
		return nil, err
	}
	out := make([]float64, rows*cols)
	for r, b := range parts {
		d.typ.decode(out[r*cols:(r+1)*cols], b)
	}
	return out, nil
}

// numType is a number type: size is 1, 2, 4 or 8 bytes.
type numType struct {
	size   int
	float  bool // size 4 or 8, IEEE 754
	signed bool // integers
	big    bool // big endian
}

// decode reads len(dst) values from the front of src, which must be long
// enough.
func (t numType) decode(dst []float64, src []byte) {
	for i := range dst {
		dst[i] = t.value(src[i*t.size:])
	}
}

func (t numType) value(b []byte) float64 {
	var u uint64
	if t.big {
		for _, c := range b[:t.size] {
			u = u<<8 | uint64(c)
		}
	} else {
		u = le(b[:t.size])
	}
	switch {
	case t.float && t.size == 4:
		return float64(math.Float32frombits(uint32(u)))
	case t.float:
		return math.Float64frombits(u)
	case t.signed:
		sh := 64 - 8*t.size
		return float64(int64(u<<sh) >> sh)
	}
	return float64(u)
}

// openDataset parses the object header of a dataset.
func (f *File) openDataset(addr uint64) (*Dataset, error) {
	h, err := f.openHeader(addr)
	if err != nil {
		return nil, err
	}
	// Stop as soon as the messages that describe the data are there: the
	// rest of the header can sit at the far end of the file.
	for !h.describesData() {
		more, err := h.next()
		if err != nil {
			return nil, err
		}
		if !more {
			break
		}
	}
	d := &Dataset{f: f, h: h}
	if err := d.describe(); err != nil {
		return nil, err
	}
	if !d.typ.float {
		if d.loadAttrs(); d.attrErr != nil {
			return nil, d.attrErr
		}
		if s, _ := d.AttrString("_Unsigned"); d.typ.signed && strings.EqualFold(s, "true") {
			d.typ.signed = false
			wrap := math.Ldexp(1, 8*d.typ.size)
			if a := d.attrs["_FillValue"]; a.kind == attrNumber && a.typ.signed && a.typ.size == d.typ.size && a.num < 0 {
				a.num += wrap
				d.attrs["_FillValue"] = a
			}
			if d.fill < 0 {
				d.fill += wrap
			}
		}
	}
	return d, nil
}

// describe fills in shape, type, layout, filters and fill value.
func (d *Dataset) describe() error {
	m := d.h
	space, ok1 := m.find(msgDataspace)
	typ, ok2 := m.find(msgDatatype)
	lay, ok3 := m.find(msgLayout)
	if !ok1 || !ok2 || !ok3 {
		return unsupported("object is not a dataset")
	}
	for _, x := range []message{space, typ, lay} {
		if x.flags&msgShared != 0 {
			return unsupported("shared header message %#x", x.typ)
		}
	}
	shape, err := parseDataspace(space.data)
	if err != nil {
		return err
	}
	d.Shape = shape
	if d.typ, err = parseNumType(typ.data); err != nil {
		return err
	}
	if x, ok := m.find(msgFilters); ok {
		if x.flags&msgShared != 0 {
			return unsupported("shared filter message")
		}
		if d.filters, err = parseFilters(x.data); err != nil {
			return err
		}
	}
	if d.layout, err = parseLayout(lay.data, shape, d.typ.size); err != nil {
		return err
	}
	if len(d.filters) > 0 && d.layout.class != layoutChunked {
		return corrupt("filters on a dataset without chunks")
	}
	var fill []byte
	if x, ok := m.find(msgFill); ok {
		if x.flags&msgShared != 0 {
			return unsupported("shared fill value message")
		}
		if fill, err = parseFill(x.data); err != nil {
			return err
		}
	}
	if len(fill) > 0 {
		if len(fill) != d.typ.size {
			return corrupt("fill value of %d bytes for a %d byte type", len(fill), d.typ.size)
		}
		d.fill = d.typ.value(fill)
	}
	return nil
}
