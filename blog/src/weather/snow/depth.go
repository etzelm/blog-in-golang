package snow

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"regexp"
	"time"
)

// SNODAS national grid (masked, since 2013-10-01), from the product header
// and checked by decoding (SOURCES.md 1a): big-endian int16, millimetres,
// negative = no data.
const (
	GridCols  = 6935
	GridRows  = 3351
	GridWest  = -124.73375
	GridNorth = 52.874583333333
	GridStep  = 1.0 / 120 // 30 arc seconds
)

// The terrain box (same as the radar box): 43.70 to 44.45 N, 122.40 to
// 120.95 W. The cells that hold its corners, inclusive.
const (
	BoxCol0 = 280
	BoxRow0 = 1010
	BoxCols = 175
	BoxRows = 91
)

// Box is the snow depth over the terrain box.
type Box struct {
	Valid time.Time // the model time the grid is for (05 UTC)
	Rows  int
	Cols  int
	North float64 // edge of the first row
	West  float64 // edge of the first column
	Step  float64
	MM    []int16 // row-major from the north-west; negative = no data
}

// NewBox is an empty box at the SNODAS cells of the terrain box.
func NewBox(valid time.Time) *Box {
	return &Box{
		Valid: valid, Rows: BoxRows, Cols: BoxCols,
		North: GridNorth - BoxRow0*GridStep, West: GridWest + BoxCol0*GridStep,
		Step: GridStep, MM: make([]int16, BoxRows*BoxCols),
	}
}

// At is the depth in mm at a point, ok false outside the box or without data.
func (b *Box) At(lat, lon float64) (int16, bool) {
	r := int((b.North - lat) / b.Step)
	c := int((lon - b.West) / b.Step)
	if lat > b.North || lon < b.West || r < 0 || c < 0 || r >= b.Rows || c >= b.Cols {
		return 0, false
	}
	v := b.MM[r*b.Cols+c]
	return v, v >= 0
}

// maxDepthMM: deeper than any snow on the ground in the box (the Cascades
// record is under 8 m); larger values are not snow depth.
const maxDepthMM = 9000

// depthName matches the depth member: product 1036, model time
// YYYYMMDDHH, e.g. us_ssmv11036tS__T0001TTNATS2026122705HP001.dat.gz
var depthName = regexp.MustCompile(`^us_ssmv11036tS__T0001TTNATS(\d{10})HP001\.dat\.gz$`)

// IsDepth says whether a tar member name is the snow depth grid.
func IsDepth(name string) bool { return depthName.MatchString(name) }

// ValidTime is the model time in a depth member name.
func ValidTime(name string) (time.Time, error) {
	m := depthName.FindStringSubmatch(name)
	if m == nil {
		return time.Time{}, fmt.Errorf("snow: %q is not a depth member", name)
	}
	return time.Parse("2006010215", m[1])
}

// DecodeBox gunzips a depth member and cuts the terrain box out of it. The
// grid must be exactly GridCols x GridRows: a shorter or longer stream is an
// error, as is a value above maxDepthMM inside the box.
func DecodeBox(gz []byte, valid time.Time) (*Box, error) {
	zr, err := gzip.NewReader(bytes.NewReader(gz))
	if err != nil {
		return nil, fmt.Errorf("snow: gzip: %w", err)
	}
	zr.Multistream(false)
	br := bufio.NewReaderSize(zr, 64<<10)
	b := NewBox(valid)
	row := make([]byte, GridCols*2)
	for y := 0; y < GridRows; y++ {
		if _, err := io.ReadFull(br, row); err != nil {
			return nil, fmt.Errorf("snow: grid ends at row %d of %d: %w", y, GridRows, err)
		}
		if y < BoxRow0 || y >= BoxRow0+BoxRows {
			continue
		}
		out := b.MM[(y-BoxRow0)*BoxCols:]
		for x := 0; x < BoxCols; x++ {
			v := int16(binary.BigEndian.Uint16(row[(BoxCol0+x)*2:]))
			if v > maxDepthMM {
				return nil, fmt.Errorf("snow: depth %d mm at row %d col %d", v, y, BoxCol0+x)
			}
			if v < 0 {
				v = -1
			}
			out[x] = v
		}
	}
	if _, err := br.ReadByte(); !errors.Is(err, io.EOF) {
		if err == nil {
			return nil, errors.New("snow: grid larger than 6935 x 3351")
		}
		return nil, fmt.Errorf("snow: gzip: %w", err)
	}
	return b, nil
}
