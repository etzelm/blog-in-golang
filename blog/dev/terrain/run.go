package terrain

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Options configures Run. DefaultOptions holds the values used for the site.
type Options struct {
	DEMPaths   []string
	GNISPath   string
	OutDir     string
	Box        Box
	ContourBox Box
	MainCellM  float64
	SmallCellM float64
	StepM      float64
	SnapM      float64
	Specs      []PeakSpec
	Observer   string

	AzFrom, AzTo, AzStep float64
	EyeM, MaxDistM       float64
	RayStepM, Refraction float64
	Vexag, SkylineTol    float64
	SkylineMaxPts        int
	SkylineMaxBytes      int

	ContourInterval, ContourTol, ContourUnitM float64
	ContourMaxBytes                           int

	Downloaded   string
	LastModified map[string]string
	Log          io.Writer
}

// DefaultOptions returns the settings for the Bend and Three Sisters assets.
func DefaultOptions() Options {
	return Options{
		OutDir:     "public/terrain",
		Box:        Box{West: -121.99, East: -121.25, South: 43.90, North: 44.24},
		ContourBox: Box{West: -121.85, East: -121.65, South: 44.05, North: 44.20},
		MainCellM:  150, SmallCellM: 300, StepM: 1, SnapM: 250,
		Specs: []PeakSpec{
			{"South Sister", "Summit", "summit"},
			{"Middle Sister", "Summit", "summit"},
			{"North Sister", "Summit", "summit"},
			{"Broken Top", "Summit", "summit"},
			{"Mount Bachelor", "Summit", "summit"},
			{"Tumalo Mountain", "Summit", "summit"},
			{"Pilot Butte", "Summit", "summit"},
			{"Bend", "Populated Place", "place"},
		},
		Observer: "Bend",
		AzFrom:   225, AzTo: 315, AzStep: 0.1,
		EyeM: 1.7, MaxDistM: 90000, RayStepM: 30, Refraction: 0.13,
		Vexag: 4, SkylineTol: 0.4, SkylineMaxPts: 600, SkylineMaxBytes: 12 * 1024,
		ContourInterval: 100, ContourTol: 0.5, ContourUnitM: 10, ContourMaxBytes: 40000,
		Downloaded: "2026-12-26",
		LastModified: map[string]string{
			"USGS_1_n45w122.tif": "2026-02-02",
			"USGS_1_n44w122.tif": "2026-10-30",
		},
		Log: io.Discard,
	}
}

// TileSource describes one input DEM tile in peaks.json.
type TileSource struct {
	File         string `json:"file"`
	URL          string `json:"url,omitempty"`
	SHA256       string `json:"sha256"`
	LastModified string `json:"lastModified,omitempty"`
}

// PeaksFile is the layout of peaks.json.
type PeaksFile struct {
	Source struct {
		DEM        string       `json:"dem"`
		Tiles      []TileSource `json:"tiles"`
		Names      string       `json:"names"`
		NamesFile  string       `json:"namesFile"`
		NamesURL   string       `json:"namesUrl"`
		NamesSHA   string       `json:"namesSha256"`
		Downloaded string       `json:"downloaded"`
		Methods    []string     `json:"methods"`
	} `json:"source"`
	Projection struct {
		Kind     string  `json:"kind"`
		Lon0     float64 `json:"lon0"`
		Lat0     float64 `json:"lat0"`
		RadiusM  float64 `json:"radiusM"`
		Box      Box     `json:"box"`
		MainCell float64 `json:"mainCellM"`
	} `json:"projection"`
	Peaks []Peak `json:"peaks"`
}

// SkylineFile is the layout of skyline.json.
type SkylineFile struct {
	AzFrom    float64   `json:"azFrom"`
	AzTo      float64   `json:"azTo"`
	Step      float64   `json:"step"`
	AnglesDeg []float64 `json:"anglesDeg"`
}

var tileName = regexp.MustCompile(`^USGS_1_(n\d+w\d+)\.tif$`)

func sha256File(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func gzipSize(b []byte) int {
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	_, _ = zw.Write(b)
	_ = zw.Close()
	return buf.Len()
}

// Run builds every asset into o.OutDir.
func Run(o Options) error {
	if len(o.DEMPaths) == 0 {
		return fmt.Errorf("terrain: no DEM tiles given")
	}
	logf := func(f string, a ...any) { fmt.Fprintf(o.Log, f+"\n", a...) }
	m := &Mosaic{}
	var pf PeaksFile
	for _, p := range o.DEMPaths {
		r, err := ReadTIFF(p)
		if err != nil {
			return err
		}
		m.Tiles = append(m.Tiles, r)
		sum, err := sha256File(p)
		if err != nil {
			return err
		}
		ts := TileSource{File: filepath.Base(p), SHA256: sum, LastModified: o.LastModified[filepath.Base(p)]}
		if mm := tileName.FindStringSubmatch(ts.File); mm != nil {
			ts.URL = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/" + mm[1] + "/" + ts.File
		}
		pf.Source.Tiles = append(pf.Source.Tiles, ts)
		logf("tile %s %dx%d sha256 %s", ts.File, r.W, r.H, sum)
	}
	gf, err := os.Open(o.GNISPath)
	if err != nil {
		return err
	}
	feats, err := ParseGNIS(gf)
	gf.Close()
	if err != nil {
		return err
	}
	namesSum, err := sha256File(o.GNISPath)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(o.OutDir, 0o755); err != nil {
		return err
	}
	write := func(name string, b []byte) error {
		logf("%-18s %7d bytes, gzip -9 %7d bytes", name, len(b), gzipSize(b))
		return os.WriteFile(filepath.Join(o.OutDir, name), b, 0o644)
	}

	var main *Grid
	for _, v := range []struct {
		name        string
		cell        float64
		lowGz, hiGz int
	}{{"main", o.MainCellM, 60000, 150000}, {"small", o.SmallCellM, 15000, 45000}} {
		g, err := Resample(m, o.Box, v.cell)
		if err != nil {
			return err
		}
		if v.name == "main" {
			main = g
		}
		lo, hi := g.Range()
		logf("%s grid %dx%d cell %g m, elevation %.1f..%.1f m", v.name, g.W, g.H, v.cell, lo, hi)
		b, err := g.Encode(o.StepM)
		if err != nil {
			return err
		}
		if gz := gzipSize(b); gz < v.lowGz || gz > v.hiGz {
			logf("WARNING: %s gzip size %d is outside the %d..%d target", v.name, gz, v.lowGz, v.hiGz)
		}
		if err := write("terrain-"+v.name+".bin", b); err != nil {
			return err
		}
	}

	proj := main.Proj()
	peaks, err := BuildPeaks(m, feats, o.Specs, o.Box, proj, o.SnapM)
	if err != nil {
		return err
	}
	pf.Peaks = peaks
	pf.Source.DEM = "USGS 3D Elevation Program (3DEP) 1 arc-second DEM"
	pf.Source.Names = "USGS Geographic Names Information System (GNIS), Domestic Names, Oregon"
	pf.Source.NamesFile = filepath.Base(o.GNISPath)
	pf.Source.NamesURL = "https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_OR_Text.zip"
	pf.Source.NamesSHA = namesSum
	pf.Source.Downloaded = o.Downloaded
	pf.Source.Methods = []string{
		fmt.Sprintf("summit position and elevation: highest native DEM pixel centre within %g m of the GNIS point (not a surveyed elevation)", o.SnapM),
		"place elevation: bilinear DEM sample at the GNIS point",
		"x and y: local equirectangular metres about lon0, lat0 (x east, y north), sphere radius 6371008.8 m",
		fmt.Sprintf("grids: area mean of native pixels per %g m and %g m cell, quantised to %g m, delta coded", o.MainCellM, o.SmallCellM, o.StepM),
		"elevFt = round(elevM / 0.3048)",
	}
	pf.Projection.Kind = "equirectangular"
	pf.Projection.Lon0, pf.Projection.Lat0 = main.Lon0, main.Lat0
	pf.Projection.RadiusM, pf.Projection.Box, pf.Projection.MainCell = EarthRadiusM, o.Box, o.MainCellM
	b, err := json.MarshalIndent(pf, "", "  ")
	if err != nil {
		return err
	}
	if err := write("peaks.json", append(b, '\n')); err != nil {
		return err
	}

	var obs *Peak
	for i := range peaks {
		if peaks[i].Name == o.Observer {
			obs = &peaks[i]
		}
	}
	if obs == nil {
		return fmt.Errorf("terrain: observer %q is not among the peaks", o.Observer)
	}
	angles, err := Skyline(m, obs.GNISLat, obs.GNISLon, SkylineParams{
		AzFrom: o.AzFrom, AzTo: o.AzTo, AzStep: o.AzStep, EyeM: o.EyeM,
		MaxDistM: o.MaxDistM, StepM: o.RayStepM, Refraction: o.Refraction,
	})
	if err != nil {
		return err
	}
	b, err = json.Marshal(SkylineFile{AzFrom: o.AzFrom, AzTo: o.AzTo, Step: o.AzStep, AnglesDeg: angles})
	if err != nil {
		return err
	}
	if err := write("skyline.json", append(b, '\n')); err != nil {
		return err
	}
	svg, err := SkylineSVG(angles, o.AzFrom, o.AzStep, o.Vexag, o.SkylineTol, o.SkylineMaxPts, o.SkylineMaxBytes)
	if err != nil {
		return err
	}
	if err := write("skyline.svg", svg); err != nil {
		return err
	}

	x0, y1 := proj.XY(o.ContourBox.South, o.ContourBox.West)
	x1, y0 := proj.XY(o.ContourBox.North, o.ContourBox.East)
	c0 := int(math.Ceil((x0 - main.X0M) / main.CellM))
	c1 := int(math.Floor((x1 - main.X0M) / main.CellM))
	r0 := int(math.Ceil((main.Y0M - y0) / main.CellM))
	r1 := int(math.Floor((main.Y0M - y1) / main.CellM))
	svg, err = ContourSVG(main, c0, r0, c1, r1, o.ContourInterval, o.ContourUnitM, o.ContourTol, o.ContourMaxBytes)
	if err != nil {
		return err
	}
	return write("contours.svg", svg)
}

// ParseDEMList splits a comma separated tile list.
func ParseDEMList(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
