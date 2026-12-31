package grib2

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Limits for .idx files. The full HRRR and GFS files have under 1000 lines.
const (
	maxIndexLines = 20000
	maxIndexLine  = 1024
	maxIndexPos   = 1 << 40
)

// IndexRecord is one field listed in a .idx file. Submessages share the Offset
// and Length of the message that holds them.
type IndexRecord struct {
	Number, Sub int   // "193.2" gives 193 and 2, "193" gives 193 and 0
	Offset      int64 // first byte of the message
	Length      int64 // bytes to the next message, 0 when unknown (last message)
	RefTime     time.Time
	Var         string // "TMP"
	Level       string // "850 mb"
	Forecast    string // "anl", "1 hour fcst", "6-9 hour ave fcst"
}

// Range is the value of an HTTP Range header that fetches the message.
func (r IndexRecord) Range() string {
	if r.Length <= 0 {
		return fmt.Sprintf("bytes=%d-", r.Offset)
	}
	return fmt.Sprintf("bytes=%d-%d", r.Offset, r.Offset+r.Length-1)
}

// Index is a parsed wgrib2 style .idx file in file order.
type Index struct {
	Records []IndexRecord
}

// Find returns the first record with this variable and level text. A few
// fields are listed twice, as an instant and as an average: look through
// Records to tell them apart by Forecast.
func (x *Index) Find(variable, level string) (IndexRecord, bool) {
	if x != nil {
		for _, r := range x.Records {
			if r.Var == variable && r.Level == level {
				return r, true
			}
		}
	}
	return IndexRecord{}, false
}

// ParseIndex reads a .idx file. Blank lines are skipped, any other line that
// is not an index line is an error.
func ParseIndex(r io.Reader) (*Index, error) {
	if r == nil {
		return nil, fmt.Errorf("%w: nil reader", ErrCorrupt)
	}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, maxIndexLine), maxIndexLine)
	x := &Index{}
	var offsets []int64
	for n := 1; sc.Scan(); n++ {
		if n > maxIndexLines {
			return nil, fmt.Errorf("%w: more than %d index lines", ErrTooLarge, maxIndexLines)
		}
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		rec, err := parseIndexLine(line)
		if err != nil {
			return nil, fmt.Errorf("index line %d: %w", n, err)
		}
		x.Records = append(x.Records, rec)
		offsets = append(offsets, rec.Offset)
	}
	if err := sc.Err(); errors.Is(err, bufio.ErrTooLong) {
		return nil, fmt.Errorf("%w: index line over %d bytes", ErrTooLarge, maxIndexLine)
	} else if err != nil {
		return nil, fmt.Errorf("grib2: reading index: %w", err)
	}
	if len(x.Records) == 0 {
		return nil, corrupt("empty index")
	}
	slices.Sort(offsets)
	offsets = slices.Compact(offsets)
	for i := range x.Records {
		rec := &x.Records[i]
		if j, _ := slices.BinarySearch(offsets, rec.Offset+1); j < len(offsets) {
			rec.Length = offsets[j] - rec.Offset
		}
	}
	return x, nil
}

func parseIndexLine(line string) (IndexRecord, error) {
	var r IndexRecord
	f := strings.Split(line, ":")
	if len(f) < 6 {
		return r, corrupt("%d fields, want at least 6", len(f))
	}
	num, sub, hasSub := strings.Cut(f[0], ".")
	var err error
	if r.Number, err = parseCount(num); err != nil {
		return r, corrupt("message number %q", f[0])
	}
	if hasSub {
		if r.Sub, err = parseCount(sub); err != nil {
			return r, corrupt("message number %q", f[0])
		}
	}
	off, err := strconv.ParseUint(f[1], 10, 63)
	if err != nil || off > maxIndexPos {
		return r, corrupt("offset %q", f[1])
	}
	r.Offset = int64(off)
	date, ok := strings.CutPrefix(f[2], "d=")
	if r.RefTime, err = time.Parse("2006010215", date); !ok || err != nil {
		return r, corrupt("date %q", f[2])
	}
	r.Var, r.Level, r.Forecast = f[3], f[4], f[5]
	if r.Var == "" {
		return r, corrupt("empty variable name")
	}
	return r, nil
}

func parseCount(s string) (int, error) {
	n, err := strconv.ParseUint(s, 10, 31)
	return int(n), err
}
