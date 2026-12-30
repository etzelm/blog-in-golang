// Package fires reads the public NASA FIRMS active fire CSV files (VIIRS
// 375 m and MODIS 1 km detections). Pure: no I/O.
package fires

import (
	"bytes"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"
)

// Nominal pixel sizes at nadir, metres.
const (
	VIIRS = 375
	MODIS = 1000
)

// Detection is one satellite pixel flagged as burning. Lat and Lon are the
// pixel centre; Scan and Track its real size in km (larger off nadir).
type Detection struct {
	Lat     float64   `json:"lat"`
	Lon     float64   `json:"lon"`
	Scan    float64   `json:"scan"`
	Track   float64   `json:"track"`
	Time    time.Time `json:"time"`
	Nominal int       `json:"nom"` // VIIRS or MODIS
	FRP     float64   `json:"frp"` // fire radiative power, MW
}

// MaxRows bounds one file (a whole-country day in fire season is far less).
const MaxRows = 200000

// MinMODISConfidence: MODIS confidence below this is FIRMS' "low" class.
const MinMODISConfidence = 30

var errFormat = errors.New("fires: not a FIRMS CSV file")

// Parse reads a FIRMS CSV file (24 hour or archive form; columns are found
// by name). Low confidence detections are dropped. keep selects by place.
// Any malformed row rejects the whole file. A file with only the header
// line is valid: that satellite saw no fire.
func Parse(body []byte, keep func(lat, lon float64) bool) ([]Detection, error) {
	r := csv.NewReader(bytes.NewReader(body))
	r.ReuseRecord = true
	head, err := r.Read()
	if err != nil {
		return nil, errFormat
	}
	col := map[string]int{}
	for i, h := range head {
		col[h] = i
	}
	for _, need := range []string{"latitude", "longitude", "scan", "track", "acq_date", "acq_time", "confidence", "frp"} {
		if _, ok := col[need]; !ok {
			return nil, errFormat
		}
	}
	nominal := 0
	if _, ok := col["bright_ti4"]; ok {
		nominal = VIIRS
	} else if _, ok := col["brightness"]; ok {
		nominal = MODIS
	} else {
		return nil, errFormat
	}
	out := []Detection{}
	for n := 0; ; n++ {
		rec, err := r.Read()
		if err == io.EOF {
			return out, nil
		}
		if err != nil || n >= MaxRows {
			return nil, errFormat
		}
		d := Detection{Nominal: nominal}
		for _, f := range []struct {
			v      *float64
			name   string
			lo, hi float64
		}{{&d.Lat, "latitude", -90, 90}, {&d.Lon, "longitude", -180, 180}, {&d.Scan, "scan", 0.1, 10}, {&d.Track, "track", 0.1, 10}, {&d.FRP, "frp", 0, 1e5}} {
			v, err := strconv.ParseFloat(rec[col[f.name]], 64)
			if err != nil || math.IsNaN(v) || v < f.lo || v > f.hi {
				return nil, fmt.Errorf("fires: row %d: bad %s", n+1, f.name)
			}
			*f.v = v
		}
		hm := rec[col["acq_time"]]
		if len(hm) < 1 || len(hm) > 4 || strings.Trim(hm, "0123456789") != "" {
			return nil, fmt.Errorf("fires: row %d: bad acq_time", n+1)
		}
		d.Time, err = time.Parse("2006-01-02 1504", rec[col["acq_date"]]+" "+strings.Repeat("0", 4-len(hm))+hm)
		if err != nil || d.Time.Year() < 2000 || d.Time.Year() > 2099 {
			return nil, fmt.Errorf("fires: row %d: bad time", n+1)
		}
		low, err := lowConfidence(rec[col["confidence"]], nominal)
		if err != nil {
			return nil, fmt.Errorf("fires: row %d: bad confidence", n+1)
		}
		if !low && keep(d.Lat, d.Lon) {
			out = append(out, d)
		}
	}
}

// VIIRS confidence is a class (the 24 hour files spell it out, the archive
// uses one letter); MODIS confidence is 0 to 100.
func lowConfidence(s string, nominal int) (bool, error) {
	if nominal == VIIRS {
		switch s {
		case "low", "l":
			return true, nil
		case "nominal", "n", "high", "h":
			return false, nil
		}
		return false, errFormat
	}
	v, err := strconv.Atoi(s)
	if err != nil || v < 0 || v > 100 {
		return false, errFormat
	}
	return v < MinMODISConfidence, nil
}
