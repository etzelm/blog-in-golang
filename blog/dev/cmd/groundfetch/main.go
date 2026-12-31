// Command groundfetch downloads the public records that the real trees and
// buildings of the home page are measured from and checked against. It only
// reads the public services listed below and only writes files under -out.
//
//		cd blog && go run ./dev/cmd/groundfetch -out <empty dir>
//
//	  - photos/   Oregon Statewide Imagery Program, summer 2024: colour and
//	    near infrared as JPEG squares in UTM zone 10 (EPSG:26910), and the
//	    footprints with the days flown
//	  - records/  fire perimeters (National Interagency Fire Center), timber
//	    harvests (US Forest Service), existing vegetation (LANDFIRE 2024)
//	  - sealed/   Forest Inventory and Analysis plots of Deschutes County, used
//	    once, to check the result: do not read them while building
//
// A file that is already there is kept, so a run that was cut off goes on.
package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/csv"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

var client = &http.Client{Timeout: 10 * time.Minute}

// get asks for one address, up to four times
func get(u string, limit int64) ([]byte, error) {
	var last error
	for try := 0; try < 4; try++ {
		if try > 0 {
			time.Sleep(time.Duration(try*try) * 3 * time.Second)
		}
		b, err := once(u, limit)
		if err == nil {
			return b, nil
		}
		last = err
	}
	return nil, last
}

func once(u string, limit int64) ([]byte, error) {
	req, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "real-ground-fetch/1.0")
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", res.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err == nil && int64(len(b)) > limit {
		err = errors.New("longer than expected")
	}
	return b, err
}

func save(path string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(path+".part", b, 0o644); err != nil {
		return err
	}
	return os.Rename(path+".part", path)
}

func have(path string) bool {
	s, err := os.Stat(path)
	return err == nil && s.Size() > 0
}

// utm: longitude, latitude to UTM zone 10 (GRS80), metres
func utm(lon, lat float64) (float64, float64) {
	const a, f, k0 = 6378137.0, 1 / 298.257222101, 0.9996
	e2 := f * (2 - f)
	ep := e2 / (1 - e2)
	r := math.Pi / 180
	p, l := lat*r, (lon+123)*r
	n := a / math.Sqrt(1-e2*math.Sin(p)*math.Sin(p))
	t, c, A := math.Tan(p)*math.Tan(p), ep*math.Cos(p)*math.Cos(p), math.Cos(p)*l
	m := a * ((1-e2/4-3*e2*e2/64-5*e2*e2*e2/256)*p - (3*e2/8+3*e2*e2/32+45*e2*e2*e2/1024)*math.Sin(2*p) + (15*e2*e2/256+45*e2*e2*e2/1024)*math.Sin(4*p) - (35*e2*e2*e2/3072)*math.Sin(6*p))
	x := k0*n*(A+(1-t+c)*A*A*A/6+(5-18*t+t*t+72*c-58*ep)*math.Pow(A, 5)/120) + 500000
	y := k0 * (m + n*math.Tan(p)*(A*A/2+(5-t+9*c+4*c*c)*math.Pow(A, 4)/24+(61-58*t+t*t+600*c-330*ep)*math.Pow(A, 6)/720))
	return x, y
}

type job struct {
	path string
	run  func(path string) error
}

const photoURL = "https://imagery.oregonexplorer.info/arcgis/rest/services/OSIP_2024/OSIP_2024_WM/ImageServer"

// squares of side px pixels of m metres over a box of longitudes and latitudes
func photos(dir, name string, west, south, east, north, m float64) []job {
	const px = 4000
	side := m * px
	x0, y0, x1, y1 := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for _, c := range [][2]float64{{west, south}, {west, north}, {east, south}, {east, north}} {
		x, y := utm(c[0], c[1])
		x0, y0, x1, y1 = math.Min(x0, x), math.Min(y0, y), math.Max(x1, x), math.Max(y1, y)
	}
	var jobs []job
	for y := math.Floor(y0/side) * side; y < y1; y += side {
		for x := math.Floor(x0/side) * side; x < x1; x += side {
			for _, b := range [][2]string{{"rgb", "0,1,2"}, {"nir", "3"}} {
				q := url.Values{
					"bbox": {fmt.Sprintf("%.0f,%.0f,%.0f,%.0f", x, y, x+side, y+side)}, "bboxSR": {"26910"}, "imageSR": {"26910"},
					"size": {fmt.Sprintf("%d,%d", px, px)}, "format": {"jpg"}, "compressionQuality": {"78"}, "bandIds": {b[1]},
					"interpolation": {"RSP_BilinearInterpolation"}, "f": {"image"},
				}
				u := photoURL + "/exportImage?" + q.Encode()
				p := filepath.Join(dir, "photos", name, fmt.Sprintf("%.0f_%.0f_%s.jpg", x, y, b[0]))
				jobs = append(jobs, job{p, func(p string) error {
					d, err := get(u, 60<<20)
					if err != nil {
						return err
					}
					if !bytes.HasPrefix(d, []byte{0xff, 0xd8, 0xff}) {
						return fmt.Errorf("not a JPEG: %.200q", d)
					}
					return save(p, d)
				}})
			}
		}
	}
	return jobs
}

// features reads an ArcGIS layer page by page, as GeoJSON lines
func features(layer, where, fields string) func(string) error {
	return func(p string) error {
		var out bytes.Buffer
		z := gzip.NewWriter(&out)
		for off, n := 0, 0; ; off += n {
			q := url.Values{"where": {where}, "outFields": {fields}, "geometry": {"-122.0,43.65,-120.95,44.45"}, "geometryType": {"esriGeometryEnvelope"}, "inSR": {"4326"}, "outSR": {"4326"},
				"spatialRel": {"esriSpatialRelIntersects"}, "geometryPrecision": {"5"}, "maxAllowableOffset": {"0.0001"}, "resultOffset": {fmt.Sprint(off)}, "resultRecordCount": {"500"}, "f": {"geojson"}}
			d, err := get(layer+"/query?"+q.Encode(), 200<<20)
			if err != nil {
				return err
			}
			var page struct {
				Features []json.RawMessage
				Error    json.RawMessage
			}
			if err := json.Unmarshal(d, &page); err != nil || page.Error != nil {
				return fmt.Errorf("answer: %.300q", d)
			}
			for _, f := range page.Features {
				z.Write(f)
				z.Write([]byte("\n"))
			}
			if n = len(page.Features); n == 0 {
				break
			}
		}
		z.Close()
		return save(p, out.Bytes())
	}
}

func plain(u string) func(string) error {
	return func(p string) error {
		d, err := get(u, 400<<20)
		if err != nil {
			return err
		}
		return save(p, d)
	}
}

const fia = "https://apps.fs.usda.gov/fia/datamart/CSV/OR_"

// table reads one state table and keeps the rows that keep() wants
func table(name string, keep func(col map[string]int, row []string) bool) func(string) error {
	return func(p string) error {
		tmp, err := os.CreateTemp("", "fia")
		if err != nil {
			return err
		}
		defer os.Remove(tmp.Name())
		defer tmp.Close()
		var src io.Reader
		for _, ext := range []string{".zip", ".csv"} {
			var res *http.Response
			if res, err = client.Get(fia + name + ext); err != nil {
				continue
			}
			if res.StatusCode != http.StatusOK {
				err = fmt.Errorf("status %d", res.StatusCode)
				res.Body.Close()
				continue
			}
			tmp.Truncate(0)
			tmp.Seek(0, io.SeekStart)
			_, err = io.Copy(tmp, res.Body)
			res.Body.Close()
			if err != nil {
				continue
			}
			size, _ := tmp.Seek(0, io.SeekCurrent)
			tmp.Seek(0, io.SeekStart)
			src = tmp
			if ext == ".zip" {
				var z *zip.Reader
				if z, err = zip.NewReader(tmp, size); err != nil || len(z.File) != 1 {
					err = fmt.Errorf("zip: %v", err)
					continue
				}
				if src, err = z.File[0].Open(); err != nil {
					continue
				}
			}
			break
		}
		if err != nil {
			return err
		}
		r := csv.NewReader(src)
		r.ReuseRecord = true
		head, err := r.Read()
		if err != nil {
			return err
		}
		col := map[string]int{}
		for i, h := range head {
			col[h] = i
		}
		var out bytes.Buffer
		g := gzip.NewWriter(&out)
		w := csv.NewWriter(g)
		w.Write(head)
		for {
			row, err := r.Read()
			if err == io.EOF {
				break
			}
			if err != nil {
				return err
			}
			if keep(col, row) {
				w.Write(row)
			}
		}
		w.Flush()
		g.Close()
		return save(p, out.Bytes())
	}
}

func inCounty(col map[string]int, row []string) bool {
	i, ok := col["COUNTYCD"]
	return ok && row[i] == "17"
}

func run() error {
	out := flag.String("out", "", "where the files go")
	flag.Parse()
	if *out == "" {
		return errors.New("-out is needed")
	}
	rec := func(n string) string { return filepath.Join(*out, "records", n) }
	seal := func(n string) string { return filepath.Join(*out, "sealed", n) }
	jobs := []job{
		{rec("fires.geojsonl.gz"), features("https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/InterAgencyFirePerimeterHistory_All_Years_View/FeatureServer/0", "FIRE_YEAR_INT>=1975", "INCIDENT,FIRE_YEAR_INT,GIS_ACRES,FEATURE_CA")},
		{rec("harvest.geojsonl.gz"), features("https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_TimberHarvest_01/MapServer/8", "FY_COMPLETED>='1980'", "ACTIVITY_NAME,FY_COMPLETED,DATE_COMPLETED")},
		{rec("evt.tif"), plain("https://www.mrlc.gov/geoserver/ows?service=WCS&version=2.0.1&request=GetCoverage&coverageId=landfire_wcs__LF2024_EVT_CONUS&subsettingCrs=http://www.opengis.net/def/crs/EPSG/0/4326&outputCrs=http://www.opengis.net/def/crs/EPSG/0/4326&subset=Lat(43.7,44.45)&subset=Long(-122.0,-120.95)&format=image/geotiff")},
		{rec("evt.csv"), plain("https://landfire.gov/sites/default/files/CSV/2024/LF2024_EVT.csv")},
		{filepath.Join(*out, "photos", "service.json"), plain(photoURL + "?f=json")},
		{filepath.Join(*out, "photos", "footprints.json"), plain(photoURL + "/query?where=1%3D1&geometry=-121.95,43.8,-120.95,44.35&geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326&outFields=*&returnGeometry=true&geometryPrecision=5&f=json")},
		{seal("fia_plot.csv.gz"), table("PLOT", inCounty)},
		{seal("fia_cond.csv.gz"), table("COND", inCounty)},
		{seal("fia_tree.csv.gz"), table("TREE", inCounty)},
	}
	jobs = append(jobs, photos(*out, "town1m", -121.55, 43.95, -121.18, 44.17, 1)...)
	jobs = append(jobs, photos(*out, "forest2m", -121.80, 43.90, -121.55, 44.20, 2)...)
	jobs = append(jobs, photos(*out, "all8m", -122.40, 43.70, -120.95, 44.45, 8)...)

	var wg sync.WaitGroup
	var mu sync.Mutex
	var failed []string
	next := make(chan job)
	done := 0
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range next {
				var err error
				if !have(j.path) {
					err = j.run(j.path)
				}
				mu.Lock()
				done++
				if err != nil {
					failed = append(failed, fmt.Sprintf("%s: %v", j.path, err))
				}
				log.Printf("%d of %d %s %v", done, len(jobs), filepath.Base(j.path), err)
				mu.Unlock()
			}
		}()
	}
	for _, j := range jobs {
		next <- j
	}
	close(next)
	wg.Wait()

	// what came, with its checksum
	var list []string
	for _, j := range jobs {
		if b, err := os.ReadFile(j.path); err == nil {
			rel, _ := filepath.Rel(*out, j.path)
			list = append(list, fmt.Sprintf("%x  %s  %d", sha256.Sum256(b), rel, len(b)))
		}
	}
	sort.Strings(list)
	note := "fetched " + time.Now().UTC().Format(time.RFC3339) + "\n" + strings.Join(list, "\n") + "\n\nfailed\n" + strings.Join(failed, "\n") + "\n"
	if err := save(filepath.Join(*out, "MANIFEST.txt"), []byte(note)); err != nil {
		return err
	}
	log.Printf("%d files here, %d failed (listed in MANIFEST.txt)", len(list), len(failed))
	return nil
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
