package weather

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
)

// RadarGrid is the stored, compact form of one MRMS product over the scene
// box: one byte per 0.01 degree cell, rows north to south.
type RadarGrid struct {
	Product string    `json:"product"`
	Time    time.Time `json:"time"`
	Rows    int       `json:"rows"`
	Cols    int       `json:"cols"`
	North   float64   `json:"north"`
	West    float64   `json:"west"`
	Step    float64   `json:"step"`
	Cells   []byte    `json:"cells"`
}

// Cell codes shared by both products.
const (
	CellNoCoverage = 254 // radar cannot see this cell: NOT "no precipitation"
	CellMissing    = 255
)

// Reflectivity cells: 0 = no echo (below 5 dBZ, or the product's "missing"
// code -99, which MRMS writes wherever no echo is detected), CellNoCoverage
// for the "no coverage" code -999 (MRMS GRIB2 table: Missing -99, No Coverage
// -999 for ReflectivityAtLowestAltitude), else round(dBZ*2) in [10, 200],
// i.e. 5 to 100 dBZ in 0.5 dB steps.
func encodeDBZ(v float32) byte {
	switch {
	case v <= -999:
		return CellNoCoverage
	case math.IsNaN(float64(v)) || v < 5:
		return 0
	}
	x := math.Round(float64(v) * 2)
	return byte(math.Min(x, 200))
}

// Precipitation type cells (from MRMS PrecipFlag).
const (
	KindNone = 0
	KindRain = 1
	KindSnow = 2
	KindHail = 3 // convective with hail
)

// decodeGRIB converts a gzipped GRIB2 body into a RadarGrid for the box.
// Set by grib.go (package grib2); nil means radar is not available.
var decodeGRIB func(gz []byte, product string) (*RadarGrid, error)

func radarSource(product string) *upstream.Source {
	s := *srcRadar
	s.Name = "mrms-" + map[string]string{productRAL: "ral", productPF: "pflag"}[product]
	s.Decode = func(b []byte) ([]byte, error) {
		if decodeGRIB == nil {
			return nil, errors.New("radar decoder not built")
		}
		g, err := decodeGRIB(b, product)
		if err != nil {
			return nil, err
		}
		return json.Marshal(g)
	}
	return &s
}

var (
	srcRadarRAL = radarSource(productRAL)
	srcRadarPF  = radarSource(productPF)
)

type listResult struct {
	XMLName  xml.Name `xml:"ListBucketResult"`
	Contents []struct {
		Key string `xml:"Key"`
	} `xml:"Contents"`
}

// ListEntry is the stored form of a listing: the newest object.
type ListEntry struct {
	Key  string    `json:"key"`
	Time time.Time `json:"time"`
}

var reKey = regexp.MustCompile(`^CONUS/(` + regexp.QuoteMeta(productRAL) + `|` + regexp.QuoteMeta(productPF) + `)/(\d{8})/MRMS_(` +
	regexp.QuoteMeta(productRAL) + `|` + regexp.QuoteMeta(productPF) + `)_(\d{8}-\d{6})\.grib2\.gz$`)

func decodeS3List(body []byte) ([]byte, error) {
	var r listResult
	d := xml.NewDecoder(bytes.NewReader(body))
	d.Strict = true
	if err := d.Decode(&r); err != nil {
		return nil, fmt.Errorf("s3 list: %w", err)
	}
	var best ListEntry
	for _, c := range r.Contents {
		m := reKey.FindStringSubmatch(c.Key)
		if m == nil || m[1] != m[3] {
			continue
		}
		t, err := time.Parse("20060102-150405", m[4])
		if err != nil || m[2] != m[4][:8] {
			continue
		}
		if t.After(best.Time) {
			best = ListEntry{Key: c.Key, Time: t.UTC()}
		}
	}
	if best.Key == "" {
		return nil, errors.New("s3 list: no recent objects")
	}
	return json.Marshal(best)
}

// listURL lists the product's objects of the last 30 minutes (today's
// prefix; just after midnight UTC, yesterday's).
func listURL(product string, now time.Time) string {
	day := now.Add(-10 * time.Minute).UTC()
	prefix := "CONUS/" + product + "/" + day.Format("20060102") + "/"
	from := now.Add(-30 * time.Minute).UTC()
	after := prefix
	if from.Format("20060102") == day.Format("20060102") {
		after = prefix + "MRMS_" + product + "_" + from.Format("20060102-150405")
	}
	return fmt.Sprintf(urlS3List, url.QueryEscape(prefix), url.QueryEscape(after))
}

func objectURL(key string) (string, error) {
	if !reKey.MatchString(key) {
		return "", errors.New("s3 key rejected")
	}
	return fmt.Sprintf(urlS3Obj, key), nil
}
