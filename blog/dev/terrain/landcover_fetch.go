package terrain

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// LandCoverSource is one file of the land cover pull: what to ask and how the
// answer must start.
type LandCoverSource struct {
	Name  string // file name in the fetch directory
	URL   string
	Magic []string // accepted first bytes
}

// LandCoverSources returns the four requests for a box: Annual NLCD 2024
// classes and LANDFIRE 2024 existing vegetation types (both from the MRLC
// coverage service, resampled by it to WGS84), the LANDFIRE legend, and one
// orthoimage of the box from The National Map for the class colours. All are
// US government works, no key or login.
func LandCoverSources(box Box) []LandCoverSource {
	const crs = "http://www.opengis.net/def/crs/EPSG/0/4326"
	wcs := func(id string) string {
		return fmt.Sprintf("https://www.mrlc.gov/geoserver/ows?service=WCS&version=2.0.1&request=GetCoverage&coverageId=%s&subsettingCrs=%s&outputCrs=%s&subset=Lat(%g,%g)&subset=Long(%g,%g)&format=image/geotiff",
			id, crs, crs, box.South, box.North, box.West, box.East)
	}
	// the image has square pixels in degrees, 2048 wide
	h := int(2048 * (box.North - box.South) / (box.East - box.West))
	tif := []string{"II*\x00", "MM\x00*"}
	return []LandCoverSource{
		{"nlcd.tif", wcs("mrlc_display__Annual_NLCD_LndCov_2024_CU_C1V1-wmstest"), tif},
		{"evt.tif", wcs("landfire_wcs__LF2024_EVT_CONUS"), tif},
		{"evt.csv", "https://landfire.gov/sites/default/files/CSV/2024/LF2024_EVT.csv", []string{"VALUE,", "\ufeffVALUE,"}},
		{"imagery.jpg", fmt.Sprintf("https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export?bbox=%g,%g,%g,%g&bboxSR=4326&imageSR=4326&size=2048,%d&format=jpg&f=image",
			box.West, box.South, box.East, box.North, h), []string{"\xff\xd8"}},
	}
}

// FetchLandCover asks for each source once (no retries) and saves the answers
// and fetch.json in dir. It fails on an HTTP error or on an answer that is not
// the expected kind of file (the services report errors as XML or HTML).
func FetchLandCover(c *http.Client, src []LandCoverSource, dir string, now time.Time, log io.Writer) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	rec := FetchRecord{Fetched: now.UTC().Format("2006-01-02"), Service: "MRLC, LANDFIRE, The National Map", Licence: "US government works, public domain"}
	for _, s := range src {
		t0 := time.Now()
		req, err := http.NewRequest(http.MethodGet, s.URL, nil)
		if err != nil {
			return err
		}
		req.Header.Set("User-Agent", NHDUserAgent)
		resp, err := c.Do(req)
		if err != nil {
			return fmt.Errorf("landcover: %s: %w", s.Name, err)
		}
		b, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if err != nil {
			return fmt.Errorf("landcover: %s: %w", s.Name, err)
		}
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("landcover: %s: HTTP %d", s.Name, resp.StatusCode)
		}
		ok := false
		for _, m := range s.Magic {
			ok = ok || strings.HasPrefix(string(b), m)
		}
		if !ok {
			return fmt.Errorf("landcover: %s: unexpected answer %q", s.Name, b[:min(len(b), 80)])
		}
		if err := os.WriteFile(filepath.Join(dir, s.Name), b, 0o644); err != nil {
			return err
		}
		sum := sha256.Sum256(b)
		f := FetchedFile{Name: s.Name, URL: s.URL, Bytes: len(b), SHA256: hex.EncodeToString(sum[:]), Seconds: int(time.Since(t0).Seconds())}
		fmt.Fprintf(log, "landcover: %s %d bytes %d s %s\n", f.Name, f.Bytes, f.Seconds, f.SHA256)
		rec.Files = append(rec.Files, f)
	}
	b, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "fetch.json"), append(b, '\n'), 0o644)
}
