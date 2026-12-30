package terrain

// Star catalogue step: the Yale Bright Star Catalogue, 5th edition (as the
// HEASARC table BSC5P) in, a compact binary file for the home page sky out.
//
// File format STR1 (little endian):
//
//	0   4  magic "STR1"
//	4   2  count n
//	6   1  magnitude cut x 10 (the faintest V magnitude kept)
//	7   1  reserved, 0
//	8   6n records, brightest first:
//	       u16 ra   = round(ra / 360 * 65536), degrees J2000
//	       u16 dec  = round((dec + 90) / 180 * 65535), degrees J2000
//	       u8  vmag = round((V + 2) * 25)
//	       u8  bv   = round((B-V + 0.6) * 100), clamped; 0.6 when the catalogue has none
//
// Positions are the catalogue's J2000 values; precession to the date shown and
// the rotation of the sky happen at run time in the browser. Proper motion is
// not applied (the largest among the stars kept is about 10 arcsec per year,
// well under a pixel on the page for any one frame of the scene).

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"
)

// Star is one catalogue row.
type Star struct {
	HR   int
	Name string
	RA   float64 // degrees, J2000
	Dec  float64 // degrees, J2000
	V    float64 // visual magnitude
	BV   float64 // B-V colour index
	HasB bool
}

// nonStellar lists the HR numbers that the catalogue keeps for objects that
// are not stars (novae, clusters, galaxies); HEASARC bsc5p.html names them.
var nonStellar = map[int]bool{92: true, 95: true, 182: true, 1057: true, 1841: true, 2472: true, 2496: true, 3515: true, 3671: true, 6309: true, 6515: true, 7189: true, 7539: true, 8296: true}

// ParseBSC5 reads a HEASARC .tdat table (plain text) and returns the stars
// with a position and a V magnitude, in catalogue order.
func ParseBSC5(r io.Reader) ([]Star, error) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 1<<16), 1<<20)
	var cols []string
	data := false
	var out []Star
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.HasPrefix(line, "line[1] = "):
			cols = strings.Fields(strings.TrimPrefix(line, "line[1] = "))
		case line == "<DATA>":
			data = true
		case line == "<END>":
			data = false
		case data && cols != nil && line != "":
			s, ok, err := parseRow(cols, line)
			if err != nil {
				return nil, err
			}
			if ok {
				out = append(out, s)
			}
		}
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	if cols == nil {
		return nil, errors.New("stars: no column line in the table")
	}
	return out, nil
}

func parseRow(cols []string, line string) (Star, bool, error) {
	f := strings.Split(line, "|")
	if len(f) < len(cols) {
		return Star{}, false, fmt.Errorf("stars: row has %d fields, want %d", len(f), len(cols))
	}
	get := map[string]string{}
	for i, c := range cols {
		get[c] = strings.TrimSpace(f[i])
	}
	num := func(k string) (float64, bool, error) {
		if get[k] == "" {
			return 0, false, nil
		}
		v, err := strconv.ParseFloat(get[k], 64)
		return v, err == nil, err
	}
	hr, _ := strconv.Atoi(get["hr"])
	if nonStellar[hr] {
		return Star{}, false, nil
	}
	ra, okRA, err := num("ra")
	if err != nil {
		return Star{}, false, err
	}
	dec, okDec, err := num("dec")
	if err != nil {
		return Star{}, false, err
	}
	v, okV, err := num("vmag")
	if err != nil {
		return Star{}, false, err
	}
	if !okRA || !okDec || !okV {
		return Star{}, false, nil
	}
	bv, okB, err := num("bv_color")
	if err != nil {
		return Star{}, false, err
	}
	return Star{HR: hr, Name: get["alt_name"], RA: ra, Dec: dec, V: v, BV: bv, HasB: okB}, true, nil
}

const starRec = 6

// EncodeStars writes the STR1 file for the stars at or brighter than cut,
// brightest first (ties by HR number).
func EncodeStars(stars []Star, cut float64) ([]byte, error) {
	var keep []Star
	for _, s := range stars {
		if s.V <= cut {
			keep = append(keep, s)
		}
	}
	if len(keep) > math.MaxUint16 {
		return nil, errors.New("stars: too many stars for the format")
	}
	sort.SliceStable(keep, func(i, j int) bool {
		if keep[i].V != keep[j].V {
			return keep[i].V < keep[j].V
		}
		return keep[i].HR < keep[j].HR
	})
	b := make([]byte, 8+starRec*len(keep))
	copy(b, "STR1")
	binary.LittleEndian.PutUint16(b[4:], uint16(len(keep)))
	b[6] = byte(math.Round(cut * 10))
	for i, s := range keep {
		o := 8 + starRec*i
		ra := math.Mod(math.Mod(s.RA, 360)+360, 360)
		binary.LittleEndian.PutUint16(b[o:], uint16(math.Round(ra/360*65536))) // 65536 wraps to 0 in uint16
		binary.LittleEndian.PutUint16(b[o+2:], uint16(math.Round((s.Dec+90)/180*65535)))
		b[o+4] = clampByte((s.V + 2) * 25)
		bv := 0.6
		if s.HasB {
			bv = s.BV
		}
		b[o+5] = clampByte((bv + 0.6) * 100)
	}
	return b, nil
}

func clampByte(x float64) byte {
	return byte(math.Max(0, math.Min(255, math.Round(x))))
}

// DecodeStars reads an STR1 file back into stars (HR and Name are not stored).
func DecodeStars(b []byte) ([]Star, error) {
	if len(b) < 8 || string(b[:4]) != "STR1" {
		return nil, errors.New("stars: not an STR1 file")
	}
	n := int(binary.LittleEndian.Uint16(b[4:]))
	if len(b) != 8+starRec*n {
		return nil, errors.New("stars: wrong file length")
	}
	out := make([]Star, n)
	for i := range out {
		o := 8 + starRec*i
		out[i] = Star{
			RA:  float64(binary.LittleEndian.Uint16(b[o:])) / 65536 * 360,
			Dec: float64(binary.LittleEndian.Uint16(b[o+2:]))/65535*180 - 90,
			V:   float64(b[o+4])/25 - 2,
			BV:  float64(b[o+5])/100 - 0.6,
		}
	}
	return out, nil
}

// StarsOptions configures BuildStars.
type StarsOptions struct {
	Src string  // BSC5P .tdat or .tdat.gz
	Out string  // output file
	Cut float64 // faintest V magnitude kept
	Log io.Writer
}

// BuildStars reads the catalogue, writes the STR1 file and logs the source
// checksum, the star count and the sizes.
func BuildStars(o StarsOptions) error {
	raw, err := os.ReadFile(o.Src)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(raw)
	text := raw
	if len(raw) > 2 && raw[0] == 0x1f && raw[1] == 0x8b {
		zr, err := gzip.NewReader(bytes.NewReader(raw))
		if err != nil {
			return err
		}
		if text, err = io.ReadAll(zr); err != nil {
			return err
		}
	}
	stars, err := ParseBSC5(bytes.NewReader(text))
	if err != nil {
		return err
	}
	b, err := EncodeStars(stars, o.Cut)
	if err != nil {
		return err
	}
	if err := os.WriteFile(o.Out, b, 0o644); err != nil {
		return err
	}
	if o.Log != nil {
		var z bytes.Buffer
		zw, _ := gzip.NewWriterLevel(&z, gzip.BestCompression)
		zw.Write(b)
		zw.Close()
		fmt.Fprintf(o.Log, "source sha256 %s\ncatalogue stars %d, kept %d (V <= %.1f)\nwrote %s: %d bytes, %d gzip\n", hex.EncodeToString(sum[:]), len(stars), (len(b)-8)/starRec, o.Cut, o.Out, len(b), z.Len())
	}
	return nil
}
