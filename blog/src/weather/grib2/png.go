package grib2

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"io"
)

var pngSignature = []byte("\x89PNG\r\n\x1a\n")

// pngLayout is the verified chunk structure of an in-memory PNG.
type pngLayout struct {
	width, height int
	depth         int
	idat          [][]byte
}

// scanPNG walks every chunk, checks lengths and CRCs and returns the IDAT
// slices (which alias png). Only non-interlaced 8 or 16 bit grayscale is
// accepted.
func scanPNG(png []byte) (*pngLayout, error) {
	if len(png) < len(pngSignature) || !bytes.Equal(png[:len(pngSignature)], pngSignature) {
		return nil, corrupt("section 7 is not a PNG")
	}
	pos := len(pngSignature)
	var l pngLayout
	seenHdr, seenEnd, inIDAT, doneIDAT := false, false, false, false
	for pos < len(png) && !seenEnd {
		if len(png)-pos < 12 {
			return nil, corrupt("truncated PNG chunk header")
		}
		n := binary.BigEndian.Uint32(png[pos:])
		if uint64(n) > uint64(len(png)-pos-12) {
			return nil, corrupt("PNG chunk length %d runs past the data", n)
		}
		typ := png[pos+4 : pos+8]
		body := png[pos+8 : pos+8+int(n)]
		sum := crc32.ChecksumIEEE(png[pos+4 : pos+8+int(n)])
		if sum != binary.BigEndian.Uint32(png[pos+8+int(n):]) {
			return nil, corrupt("PNG %s chunk CRC mismatch", typ)
		}
		pos += 12 + int(n)
		if !seenHdr && string(typ) != "IHDR" {
			return nil, corrupt("PNG does not start with IHDR")
		}
		if string(typ) != "IDAT" && inIDAT {
			inIDAT, doneIDAT = false, true
		}
		switch string(typ) {
		case "IHDR":
			if seenHdr || len(body) != 13 {
				return nil, corrupt("bad PNG IHDR")
			}
			seenHdr = true
			w, h := binary.BigEndian.Uint32(body), binary.BigEndian.Uint32(body[4:])
			if w == 0 || h == 0 || w > 1<<20 || h > 1<<20 {
				return nil, corrupt("PNG size %dx%d", w, h)
			}
			l.width, l.height, l.depth = int(w), int(h), int(body[8])
			if body[8] != 8 && body[8] != 16 {
				return nil, unsupported("PNG bit depth %d (only 8 or 16)", body[8])
			}
			if body[9] != 0 {
				return nil, unsupported("PNG colour type %d (only grayscale)", body[9])
			}
			if body[10] != 0 || body[11] != 0 {
				return nil, unsupported("PNG compression/filter method %d/%d", body[10], body[11])
			}
			if body[12] != 0 {
				return nil, unsupported("interlaced PNG")
			}
		case "IDAT":
			if doneIDAT {
				return nil, corrupt("PNG IDAT chunks are not contiguous")
			}
			inIDAT = true
			l.idat = append(l.idat, body)
		case "IEND":
			if n != 0 {
				return nil, corrupt("PNG IEND has data")
			}
			seenEnd = true
		default:
			if typ[0]&0x20 == 0 {
				return nil, unsupported("critical PNG chunk %q", typ)
			}
		}
	}
	if !seenEnd {
		return nil, corrupt("PNG has no IEND")
	}
	if pos != len(png) {
		return nil, corrupt("%d bytes after PNG IEND", len(png)-pos)
	}
	if len(l.idat) == 0 {
		return nil, corrupt("PNG has no image data")
	}
	return &l, nil
}

// readPNGWindow streams the PNG one row at a time and returns the raw sample
// values of the window (rows x cols starting at r0, c0).
func readPNGWindow(png []byte, w, h, bits, r0, c0, rows, cols int) ([]uint16, error) {
	l, err := scanPNG(png)
	if err != nil {
		return nil, err
	}
	if l.width != w || l.height != h {
		return nil, corrupt("PNG is %dx%d but the grid is %dx%d", l.width, l.height, w, h)
	}
	if l.depth != bits {
		return nil, corrupt("PNG depth %d but section 5 says %d bits", l.depth, bits)
	}
	if r0 < 0 || c0 < 0 || rows <= 0 || cols <= 0 || r0 > h-rows || c0 > w-cols {
		return nil, fmt.Errorf("%w: window outside the PNG", ErrBox)
	}
	readers := make([]io.Reader, len(l.idat))
	for i, b := range l.idat {
		readers[i] = bytes.NewReader(b)
	}
	zr, err := zlib.NewReader(io.MultiReader(readers...))
	if err != nil {
		return nil, corrupt("PNG zlib: %v", err)
	}
	defer zr.Close()

	bpp := bits / 8
	rb := w * bpp
	prev := make([]byte, rb)
	cur := make([]byte, rb)
	var ft [1]byte
	out := make([]uint16, rows*cols)
	for y := 0; y < h; y++ {
		if _, err := io.ReadFull(zr, ft[:]); err != nil {
			return nil, corrupt("PNG row %d: %v", y, err)
		}
		if _, err := io.ReadFull(zr, cur); err != nil {
			return nil, corrupt("PNG row %d: %v", y, err)
		}
		if err := unfilter(ft[0], cur, prev, bpp); err != nil {
			return nil, corrupt("PNG row %d: %v", y, err)
		}
		if y >= r0 && y < r0+rows {
			dst := out[(y-r0)*cols : (y-r0+1)*cols]
			for x := range dst {
				i := (c0 + x) * bpp
				if bpp == 1 {
					dst[x] = uint16(cur[i])
				} else {
					dst[x] = uint16(cur[i])<<8 | uint16(cur[i+1])
				}
			}
		}
		prev, cur = cur, prev
	}
	// The stream must end exactly here; this also verifies the zlib checksum.
	var one [1]byte
	if n, err := zr.Read(one[:]); n != 0 || err != io.EOF {
		if err == nil || err == io.EOF {
			err = fmt.Errorf("extra image data")
		}
		return nil, corrupt("PNG end of image: %v", err)
	}
	return out, nil
}

// unfilter reverses PNG filter ft in place. prev is the previous unfiltered
// row (zeros for the first row).
func unfilter(ft byte, cur, prev []byte, bpp int) error {
	switch ft {
	case 0:
	case 1:
		for i := bpp; i < len(cur); i++ {
			cur[i] += cur[i-bpp]
		}
	case 2:
		for i := range cur {
			cur[i] += prev[i]
		}
	case 3:
		for i := range cur {
			left := 0
			if i >= bpp {
				left = int(cur[i-bpp])
			}
			cur[i] += byte((left + int(prev[i])) / 2)
		}
	case 4:
		for i := range cur {
			var a, c byte
			if i >= bpp {
				a, c = cur[i-bpp], prev[i-bpp]
			}
			cur[i] += paeth(a, prev[i], c)
		}
	default:
		return fmt.Errorf("unknown filter type %d", ft)
	}
	return nil
}

func paeth(a, b, c byte) byte {
	p := int(a) + int(b) - int(c)
	pa, pb, pc := abs(p-int(a)), abs(p-int(b)), abs(p-int(c))
	if pa <= pb && pa <= pc {
		return a
	}
	if pb <= pc {
		return b
	}
	return c
}

func abs(x int) int {
	if x < 0 {
		return -x
	}
	return x
}
