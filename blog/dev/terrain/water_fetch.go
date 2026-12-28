package terrain

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// NHDService is the USGS National Hydrography Dataset map service. Its data
// are public domain (USGS). It is slow (20 to 80 s a query), so the water
// asset is pulled once, by hand, and the raw answers are kept.
const NHDService = "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer"

// NHDUserAgent names this tool and where to reach its owner.
const NHDUserAgent = "blog-in-golang terrain data tool (one-time build pull; https://github.com/etzelm/blog-in-golang)"

// WaterRivers are the named rivers drawn in the scene.
var WaterRivers = []string{
	"Deschutes River", "Little Deschutes River", "Tumalo Creek", "Whychus Creek",
	"Paulina Creek", "Metolius River", "McKenzie River",
}

// WaterQuery is one map service request and the file its answer goes to.
type WaterQuery struct {
	Name string // file name in the fetch directory
	URL  string
}

// WaterQueries returns the two requests for a box: lakes and reservoirs of
// minKm2 and up (layer 12, Waterbody Large Scale) and the named rivers
// (layer 6, Flowline Large Scale, stream/river 460 and artificial path 558:
// wide stretches of the Deschutes, Little Deschutes and Metolius are areas
// with a 558 centre line; the parts inside lakes are dropped at build time).
// Geometry is WGS84, thinned by the service to offsetDeg.
func WaterQueries(box Box, minKm2, offsetDeg float64) []WaterQuery {
	env := fmt.Sprintf("%g,%g,%g,%g", box.West, box.South, box.East, box.North)
	q := func(layer int, where, fields string) string {
		v := url.Values{}
		v.Set("where", where)
		v.Set("geometry", env)
		v.Set("geometryType", "esriGeometryEnvelope")
		v.Set("inSR", "4326")
		v.Set("spatialRel", "esriSpatialRelIntersects")
		v.Set("outFields", fields)
		v.Set("returnGeometry", "true")
		v.Set("outSR", "4326")
		v.Set("maxAllowableOffset", strconv.FormatFloat(offsetDeg, 'g', -1, 64))
		v.Set("geometryPrecision", "6")
		v.Set("f", "json")
		return fmt.Sprintf("%s/%d/query?%s", NHDService, layer, v.Encode())
	}
	names := make([]string, len(WaterRivers))
	for i, n := range WaterRivers {
		names[i] = "'" + strings.ReplaceAll(n, "'", "''") + "'"
	}
	return []WaterQuery{
		{"nhd-lakes.json", q(12, fmt.Sprintf("FTYPE IN (390,436) AND AREASQKM>=%g", minKm2), "GNIS_NAME,AREASQKM,FTYPE,PERMANENT_IDENTIFIER")},
		{"nhd-rivers.json", q(6, "FTYPE IN (460,558) AND GNIS_NAME IN ("+strings.Join(names, ",")+")", "GNIS_NAME,FTYPE,LENGTHKM,PERMANENT_IDENTIFIER")},
	}
}

// FetchRecord is what the fetch writes next to the answers (fetch.json).
type FetchRecord struct {
	Fetched string        `json:"fetched"`
	Service string        `json:"service"`
	Licence string        `json:"licence"`
	Files   []FetchedFile `json:"files"`
}

// FetchedFile describes one saved answer.
type FetchedFile struct {
	Name     string `json:"name"`
	URL      string `json:"url"`
	Bytes    int    `json:"bytes"`
	SHA256   string `json:"sha256"`
	Features int    `json:"features"`
	Seconds  int    `json:"seconds"`
}

// arcgisAnswer is the part of a map service answer the fetch checks.
type arcgisAnswer struct {
	Error *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
	Exceeded bool              `json:"exceededTransferLimit"`
	Features []json.RawMessage `json:"features"`
}

// FetchWater asks each query once (no retries, no paging) and saves the
// answers and fetch.json in dir. It fails on an HTTP error, an ArcGIS
// error, a cut answer (exceededTransferLimit) or an empty one.
func FetchWater(c *http.Client, qs []WaterQuery, dir string, now time.Time, log io.Writer) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	rec := FetchRecord{Fetched: now.UTC().Format("2006-01-02"), Service: NHDService, Licence: "USGS NHD, public domain"}
	for _, q := range qs {
		t0 := time.Now()
		req, err := http.NewRequest(http.MethodGet, q.URL, nil)
		if err != nil {
			return err
		}
		req.Header.Set("User-Agent", NHDUserAgent)
		resp, err := c.Do(req)
		if err != nil {
			return fmt.Errorf("water: %s: %w", q.Name, err)
		}
		b, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if err != nil {
			return fmt.Errorf("water: %s: %w", q.Name, err)
		}
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("water: %s: HTTP %d", q.Name, resp.StatusCode)
		}
		var a arcgisAnswer
		if err := json.Unmarshal(b, &a); err != nil {
			return fmt.Errorf("water: %s: %w", q.Name, err)
		}
		if a.Error != nil {
			return fmt.Errorf("water: %s: service error %d: %s", q.Name, a.Error.Code, a.Error.Message)
		}
		if a.Exceeded {
			return fmt.Errorf("water: %s: answer cut at %d features (exceededTransferLimit)", q.Name, len(a.Features))
		}
		if len(a.Features) == 0 {
			return fmt.Errorf("water: %s: no features", q.Name)
		}
		if err := os.WriteFile(filepath.Join(dir, q.Name), b, 0o644); err != nil {
			return err
		}
		sum := sha256.Sum256(b)
		f := FetchedFile{Name: q.Name, URL: q.URL, Bytes: len(b), SHA256: hex.EncodeToString(sum[:]), Features: len(a.Features), Seconds: int(time.Since(t0).Seconds())}
		fmt.Fprintf(log, "water: %s %d features %d bytes %d s\n", f.Name, f.Features, f.Bytes, f.Seconds)
		rec.Files = append(rec.Files, f)
	}
	b, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "fetch.json"), append(b, '\n'), 0o644)
}
