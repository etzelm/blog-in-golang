package weather

import (
	"bytes"
	"fmt"
	"math"

	"github.com/etzelm/blog-in-golang/src/weather/grib2"
)

func init() { decodeGRIB = decodeMRMS }

// decodeMRMS turns a gzipped MRMS GRIB2 object into the stored grid for the
// scene box (streaming: only the box rows are kept in memory).
func decodeMRMS(gz []byte, product string) (*RadarGrid, error) {
	want := grib2.ProductRALA
	if product == productPF {
		want = grib2.ProductPrecipFlag
	}
	g, err := grib2.DecodeSubset(bytes.NewReader(gz), want, grib2.Box{North: BoxNorth, West: BoxWest, Rows: BoxRows, Cols: BoxCols}, grib2.DefaultLimits())
	if err != nil {
		return nil, err
	}
	if g.Rows != BoxRows || g.Cols != BoxCols || math.Abs(g.North-BoxNorth) > BoxStep/2 || math.Abs(g.West-BoxWest) > BoxStep/2 {
		return nil, fmt.Errorf("mrms: unexpected window %dx%d at %.3f %.3f", g.Rows, g.Cols, g.North, g.West)
	}
	out := &RadarGrid{Product: product, Time: g.RefTime.UTC(), Rows: g.Rows, Cols: g.Cols, North: g.North, West: g.West, Step: g.DLat, Cells: make([]byte, len(g.Values))}
	for i, v := range g.Values {
		if product == productRAL {
			out.Cells[i] = encodeDBZ(v)
			continue
		}
		switch grib2.PrecipKind(v) {
		case grib2.KindNone:
			out.Cells[i] = KindNone
		case grib2.KindRain:
			out.Cells[i] = KindRain
		case grib2.KindSnow:
			out.Cells[i] = KindSnow
		case grib2.KindConvective:
			out.Cells[i] = KindHail
		case grib2.KindNoCoverage:
			out.Cells[i] = CellNoCoverage
		default:
			out.Cells[i] = CellMissing
		}
	}
	return out, nil
}
