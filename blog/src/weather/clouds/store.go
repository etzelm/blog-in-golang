package clouds

import (
	"bytes"
	"encoding/binary"
	"errors"
	"math"
	"time"
)

// The stored form of one satellite window, for the fetch layer's cache:
// numbers in a row, little-endian, float32 cells.

const maxCells = 4 << 20

type rasterHead struct {
	Magic, Rows, Cols uint32
	Unix              int64
	X0, Y0, DX, DY    float64
}

const rasterMagic = 0x31545352

var errStored = errors.New("clouds: unusable stored window")

// Pack is the stored form of a window and the time of its scan.
func (r *Raster) Pack(t time.Time) []byte {
	b := bytes.NewBuffer(make([]byte, 0, 64+4*len(r.V)))
	// neither can fail: fixed sizes into memory
	_ = binary.Write(b, binary.LittleEndian, rasterHead{rasterMagic, uint32(r.Rows), uint32(r.Cols), t.Unix(), r.X0, r.Y0, r.DX, r.DY})
	_ = binary.Write(b, binary.LittleEndian, r.V)
	return b.Bytes()
}

// Unpack reads Pack's form back.
func Unpack(b []byte) (*Raster, time.Time, error) {
	var h rasterHead
	size := binary.Size(h)
	if len(b) < size || binary.Read(bytes.NewReader(b), binary.LittleEndian, &h) != nil || h.Magic != rasterMagic {
		return nil, time.Time{}, errStored
	}
	n := uint64(h.Rows) * uint64(h.Cols)
	if n == 0 || n > maxCells || uint64(len(b)-size) != 4*n || !(h.DX > 0) || !(h.DY < 0) {
		return nil, time.Time{}, errStored
	}
	r := &Raster{Rows: int(h.Rows), Cols: int(h.Cols), V: make([]float32, n), X0: h.X0, Y0: h.Y0, DX: h.DX, DY: h.DY}
	for i := range r.V {
		r.V[i] = math.Float32frombits(binary.LittleEndian.Uint32(b[size+4*i:]))
	}
	return r, time.Unix(h.Unix, 0).UTC(), nil
}
