package terrain

import "fmt"

const tagModelTransform = 34264

// classRaster is a one band integer image in geographic degrees: the answers
// of the coverage service. Pixel (i, j) covers lon West+i*DLon .. +1 pixel and
// lat North-j*DLat .. -1 pixel.
type classRaster struct {
	W, H        int
	West, North float64
	DLon, DLat  float64
	Data        []int32
}

// decodeClassTIFF decodes a classic TIFF holding one band of 8 bit or signed
// 16 bit integers, tiled or stripped, with compression none, LZW or deflate
// and no predictor. Georeferencing is ModelTransformation, or ModelPixelScale
// with ModelTiepoint.
func decodeClassTIFF(b []byte) (*classRaster, error) {
	t, err := parseTIFF(b)
	if err != nil {
		return nil, err
	}
	var bad error
	get := func(tag uint16, def uint64) int {
		v, err := t.uint1(tag, def)
		if err != nil {
			bad = err
		}
		return int(v)
	}
	w, h, bits := get(tagWidth, 0), get(tagHeight, 0), get(tagBits, 1)
	comp, pred, spp := get(tagCompression, 1), get(tagPredictor, 1), get(tagSamples, 1)
	cw, ch := get(tagTileW, 0), get(tagTileH, 0)
	offTag, cntTag := uint16(tagTileOffs), uint16(tagTileCounts)
	if cw == 0 {
		cw, ch = w, get(tagRowsPerStr, uint64(h))
		ch = min(ch, h)
		offTag, cntTag = tagStripOffs, tagStripCounts
	}
	if bad != nil {
		return nil, bad
	}
	if w <= 0 || h <= 0 || w > 1<<15 || h > 1<<15 || cw <= 0 || ch <= 0 {
		return nil, fmt.Errorf("terrain: tiff size %dx%d (chunks %dx%d) unsupported", w, h, cw, ch)
	}
	if (bits != 8 && bits != 16) || spp != 1 || pred != 1 || (comp != 1 && comp != 5 && comp != 8 && comp != 32946) {
		return nil, fmt.Errorf("terrain: tiff unsupported (bits %d, samples %d, predictor %d, compression %d)", bits, spp, pred, comp)
	}
	r := &classRaster{W: w, H: h, Data: make([]int32, w*h)}
	if m, err := t.doubles(tagModelTransform, 16); err == nil {
		r.West, r.DLon, r.North, r.DLat = m[3], m[0], m[7], -m[5]
	} else {
		sc, err := t.doubles(tagPixelScale, 2)
		if err != nil {
			return nil, err
		}
		tp, err := t.doubles(tagTiepoint, 6)
		if err != nil {
			return nil, err
		}
		r.West, r.DLon, r.North, r.DLat = tp[3]-tp[0]*sc[0], sc[0], tp[4]+tp[1]*sc[1], sc[1]
	}
	if r.DLon <= 0 || r.DLat <= 0 {
		return nil, fmt.Errorf("terrain: tiff is not north up (pixel %v x %v)", r.DLon, r.DLat)
	}
	offs, _, err := t.uints(offTag)
	if err != nil {
		return nil, err
	}
	counts, _, err := t.uints(cntTag)
	if err != nil {
		return nil, err
	}
	across, down := (w+cw-1)/cw, (h+ch-1)/ch
	if len(offs) != across*down || len(counts) != len(offs) {
		return nil, fmt.Errorf("terrain: tiff has %d offsets and %d byte counts, want %d", len(offs), len(counts), across*down)
	}
	size := bits / 8
	for k := range offs {
		tx, ty := k%across, k/across
		rows := ch
		if offTag == tagStripOffs {
			rows = min(ch, h-ty*ch)
		}
		if offs[k]+counts[k] > uint64(len(b)) {
			return nil, fmt.Errorf("terrain: tiff chunk %d lies outside the file", k)
		}
		dec, err := decompress(uint16(comp), b[offs[k]:offs[k]+counts[k]], cw*rows*size)
		if err != nil {
			return nil, fmt.Errorf("terrain: tiff chunk %d: %w", k, err)
		}
		for y := 0; y < rows && ty*ch+y < h; y++ {
			for x := 0; x < cw && tx*cw+x < w; x++ {
				p := (y*cw + x) * size
				v := int32(dec[p])
				if size == 2 {
					v = int32(int16(t.bo.Uint16(dec[p:])))
				}
				r.Data[(ty*ch+y)*w+tx*cw+x] = v
			}
		}
	}
	return r, nil
}

// at returns the value at a point, false outside the image.
func (r *classRaster) at(lat, lon float64) (int32, bool) {
	i, j := int((lon-r.West)/r.DLon), int((r.North-lat)/r.DLat)
	if lon < r.West || lat > r.North || i >= r.W || j >= r.H {
		return 0, false
	}
	return r.Data[j*r.W+i], true
}
