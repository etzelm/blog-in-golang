// Package snow reads snow on the ground for the terrain box: NOAA SNODAS
// daily snow depth (product 1036, from the national tar NSIDC serves) and
// NRCS SNOTEL hourly station depth. It holds the byte parsers only; the
// fetching (range requests, limits, cache) is package upstream's, wired up
// in package weather.
package snow

import (
	"bytes"
	"errors"
	"fmt"
	"strconv"
)

// Header is one tar member header.
type Header struct {
	Name string
	Size int64 // member data bytes
	Off  int64 // offset of the 512-byte header block
}

// Data is the offset of the member's data.
func (h Header) Data() int64 { return h.Off + block }

// Next is the offset of the header after this member.
func (h Header) Next() int64 { return h.Data() + (h.Size+block-1)/block*block }

const block = 512

// maxMember bounds a member size we accept (the national tar is about 20 MB).
const maxMember = 64 << 20

// ParseHeader parses a ustar (POSIX or GNU) header block at offset off. It
// is strict: the checksum must match, the magic must be ustar, the type a
// regular file, the name printable and the size plain octal.
func ParseHeader(b []byte, off int64) (Header, error) {
	if len(b) < block {
		return Header{}, errors.New("snow: short tar header")
	}
	b = b[:block]
	magic := string(b[257:263])
	if magic != "ustar\x00" && magic != "ustar " {
		return Header{}, errors.New("snow: not a ustar header")
	}
	want, err := octal(b[148:156])
	if err != nil {
		return Header{}, fmt.Errorf("snow: tar checksum field: %w", err)
	}
	var sum int64
	for i, c := range b {
		if i >= 148 && i < 156 {
			c = ' '
		}
		sum += int64(c)
	}
	if sum != want {
		return Header{}, errors.New("snow: tar checksum mismatch")
	}
	if t := b[156]; t != '0' && t != 0 {
		return Header{}, fmt.Errorf("snow: tar member type %q", t)
	}
	name := b[:100]
	if i := bytes.IndexByte(name, 0); i >= 0 {
		name = name[:i]
	}
	if len(name) == 0 {
		return Header{}, errors.New("snow: empty tar member name")
	}
	for _, c := range name {
		if c < 0x21 || c > 0x7e {
			return Header{}, errors.New("snow: tar member name not printable")
		}
	}
	size, err := octal(b[124:136])
	if err != nil {
		return Header{}, fmt.Errorf("snow: tar size field: %w", err)
	}
	if size > maxMember {
		return Header{}, fmt.Errorf("snow: tar member of %d bytes", size)
	}
	return Header{Name: string(name), Size: size, Off: off}, nil
}

// octal parses a NUL or space terminated octal field.
func octal(f []byte) (int64, error) {
	s := string(bytes.TrimRight(bytes.TrimLeft(f, " "), " \x00"))
	if s == "" {
		return 0, errors.New("empty")
	}
	n, err := strconv.ParseInt(s, 8, 64)
	if err != nil || n < 0 {
		return 0, errors.New("not octal")
	}
	return n, nil
}

// Scan returns every valid header in buf, which starts at offset base of
// the tar. Headers sit on 512-byte boundaries of the tar, so only those are
// tried.
func Scan(buf []byte, base int64) []Header {
	var out []Header
	start := (block - base%block) % block
	for i := start; i+block <= int64(len(buf)); i += block {
		if h, err := ParseHeader(buf[i:], base+i); err == nil {
			out = append(out, h)
		}
	}
	return out
}

// RangeReader reads parts of the tar (upstream.Ranger in production).
type RangeReader interface {
	ReadAt(off, n int64) ([]byte, error)
}

// Tunables of the walk, reasons next to each.
const (
	// One step: a header, a small .txt.gz member (about 1 KB) and the
	// header after it, so each product (a .txt.gz and .dat.gz pair) costs
	// one request.
	step = 4 * block
	// Members in a SNODAS tar: 8 products, each a .dat.gz and a .txt.gz.
	maxMembers = 64
)

// ErrNotFound means the tar has no member the matcher accepts.
var ErrNotFound = errors.New("snow: member not in tar")

// Find walks the tar headers from the start and returns the header and data
// of the first member match accepts. Each step is one read of a few
// kilobytes; the member's data is one more read. In a SNODAS tar the depth
// grid is the fifth product, so it costs 6 reads and about 4 MB.
func Find(r RangeReader, match func(name string) bool) (Header, []byte, error) {
	pos := int64(0)
	var buf []byte
	var bufBase int64
	for range maxMembers {
		// one read covers a header, a small member and the next header
		if buf == nil || pos < bufBase || pos+block > bufBase+int64(len(buf)) {
			b, err := r.ReadAt(pos, step)
			if err != nil {
				return Header{}, nil, err
			}
			buf, bufBase = b, pos
			if len(buf) < block {
				return Header{}, nil, fmt.Errorf("snow: tar ends inside a header at %d", pos)
			}
		}
		hb := buf[pos-bufBase:]
		h, err := ParseHeader(hb, pos)
		if err != nil {
			if isZero(hb[:block]) {
				return Header{}, nil, ErrNotFound // end of archive
			}
			return Header{}, nil, fmt.Errorf("snow: walk at %d: %w", pos, err)
		}
		if match(h.Name) {
			d, err := dataOf(r, h, buf, bufBase)
			return h, d, err
		}
		pos = h.Next()
	}
	return Header{}, nil, ErrNotFound
}

func isZero(b []byte) bool {
	for _, c := range b {
		if c != 0 {
			return false
		}
	}
	return len(b) > 0
}

// dataOf returns the member's data: from buf (which starts at base) as far
// as it holds it, the rest with one more read.
func dataOf(r RangeReader, h Header, buf []byte, base int64) ([]byte, error) {
	start, end := h.Data(), h.Data()+h.Size
	have := []byte{}
	if bufEnd := base + int64(len(buf)); start < bufEnd {
		have = buf[start-base : min(end, bufEnd)-base]
	}
	if int64(len(have)) == h.Size {
		return have, nil
	}
	rest, err := r.ReadAt(start+int64(len(have)), h.Size-int64(len(have)))
	if err != nil {
		return nil, err
	}
	if int64(len(have)+len(rest)) != h.Size {
		return nil, fmt.Errorf("snow: member %s truncated", h.Name)
	}
	out := make([]byte, 0, h.Size)
	return append(append(out, have...), rest...), nil
}
