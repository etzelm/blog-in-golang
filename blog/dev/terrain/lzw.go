package terrain

import "errors"

// lzwDecode decodes TIFF-flavoured LZW: MSB-first codes, 9 to 12 bits wide,
// ClearCode 256, EOI 257, and the "early change" width switch (the width grows
// one code before the table is full). It stops after want bytes or at EOI.
func lzwDecode(src []byte, want int) ([]byte, error) {
	out := make([]byte, 0, want+4096)
	var prefix [4096]uint16
	var suffix [4096]byte
	var length [4096]uint16
	lenOf := func(c int) int {
		if c < 256 {
			return 1
		}
		return int(length[c])
	}
	expand := func(c int) {
		n := lenOf(c)
		start := len(out)
		out = append(out, make([]byte, n)...)
		for i := n - 1; i >= 0; i-- {
			if c < 256 {
				out[start+i] = byte(c)
			} else {
				out[start+i] = suffix[c]
				c = int(prefix[c])
			}
		}
	}
	next, width, prev := 258, uint(9), -1
	var buf uint32
	var nbits uint
	pos := 0
	for len(out) < want {
		for nbits < width {
			if pos >= len(src) {
				return out, errors.New("terrain: truncated LZW data")
			}
			buf = buf<<8 | uint32(src[pos])
			pos++
			nbits += 8
		}
		code := int(buf>>(nbits-width)) & (1<<width - 1)
		nbits -= width
		buf &= 1<<nbits - 1
		if code == 257 {
			break
		}
		if code == 256 {
			next, width, prev = 258, 9, -1
			continue
		}
		start := len(out)
		if prev < 0 {
			if code > 255 {
				return out, errors.New("terrain: corrupt LZW data (bad first code)")
			}
			out = append(out, byte(code))
			prev = code
			continue
		}
		switch {
		case code < next:
			expand(code)
		case code == next:
			expand(prev)
			out = append(out, out[start])
		default:
			return out, errors.New("terrain: corrupt LZW data (code beyond table)")
		}
		if next < 4096 {
			prefix[next] = uint16(prev)
			suffix[next] = out[start]
			length[next] = uint16(lenOf(prev) + 1)
			next++
			switch next {
			case 511:
				width = 10
			case 1023:
				width = 11
			case 2047:
				width = 12
			}
		}
		prev = code
	}
	if len(out) > want {
		out = out[:want]
	}
	return out, nil
}
