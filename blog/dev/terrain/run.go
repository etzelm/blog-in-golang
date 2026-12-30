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
	"strconv"
	"strings"
)

// Options configures Run. DefaultOptions holds the values used for the site.
type Options struct {
	DEMPaths   []string
	GridDEMs   []string // extra tiles used only by Grids
	FineDEMs   []string // 1/3 arc-second tiles: peaks, skyline, FineGrids and Detail
	FineGrids  []GridSpec
	Detail     *DetailOptions
	Centre     *Proj // projection centre; nil means the centre of Box
	Grids      []GridSpec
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
			"USGS_1_n45w122.tif":  "2026-02-02",
			"USGS_1_n44w122.tif":  "2026-10-30",
			"USGS_1_n45w123.tif":  "2026-12-01",
			"USGS_1_n44w123.tif":  "2026-12-01",
			"USGS_1_n45w121.tif":  "2026-02-02",
			"USGS_1_n44w121.tif":  "2026-02-02",
			"USGS_13_n45w122.tif": "2026-02-02",
			"USGS_13_n44w122.tif": "2026-10-30",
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
		GridTiles  []TileSource `json:"gridTiles,omitempty"`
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

var tileName = regexp.MustCompile(`^USGS_(1|13)_(n\d+w\d+)\.tif$`)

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
	var pf PeaksFile
	m, tiles, err := loadTiles(o, o.DEMPaths, logf)
	if err != nil {
		return err
	}
	pf.Source.Tiles = tiles
	pm := m // the DEM that peaks and the skyline come from
	var fine *Mosaic
	if len(o.FineDEMs) > 0 {
		var ft []TileSource
		if fine, ft, err = loadTiles(o, o.FineDEMs, logf); err != nil {
			return err
		}
		pm, pf.Source.GridTiles, pf.Source.Tiles = fine, tiles, ft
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
		path := filepath.Join(o.OutDir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		return os.WriteFile(path, b, 0o644)
	}

	centre := Proj{Lon0: (o.Box.West + o.Box.East) / 2, Lat0: (o.Box.South + o.Box.North) / 2}
	if o.Centre != nil {
		centre = *o.Centre
	}
	var main *Grid
	for _, v := range []struct {
		name        string
		cell        float64
		lowGz, hiGz int
	}{{"main", o.MainCellM, 60000, 150000}, {"small", o.SmallCellM, 15000, 45000}} {
		g, err := ResampleAt(m, o.Box, v.cell, centre)
		if err != nil {
			return fmt.Errorf("grid %s: %w", v.name, err)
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
		if b, err = Pack(b); err != nil {
			return err
		}
		if err := write("terrain-"+v.name+".bin", b); err != nil {
			return err
		}
	}

	grids, err := writeExtraGrids(o, centre, fine, logf, write)
	if err != nil {
		return err
	}
	if o.Detail != nil {
		if fine == nil {
			return fmt.Errorf("terrain: detail maps need FineDEMs")
		}
		if err := WriteDetail(o, grids[o.Detail.Grid], fine, logf, write); err != nil {
			return err
		}
	}

	proj := main.Proj()
	peaks, err := BuildPeaks(pm, feats, o.Specs, o.Box, proj, o.SnapM)
	if err != nil {
		return err
	}
	pf.Peaks = peaks
	pf.Source.DEM = "USGS 3D Elevation Program (3DEP) 1 arc-second DEM"
	peakDEM := "1 arc-second"
	if fine != nil {
		pf.Source.DEM = "USGS 3D Elevation Program (3DEP) 1/3 arc-second DEM (peaks, skyline); 1 arc-second DEM (grids, contours)"
		peakDEM = "1/3 arc-second"
	}
	pf.Source.Names = "USGS Geographic Names Information System (GNIS), Domestic Names, Oregon"
	pf.Source.NamesFile = filepath.Base(o.GNISPath)
	pf.Source.NamesURL = "https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_OR_Text.zip"
	pf.Source.NamesSHA = namesSum
	pf.Source.Downloaded = o.Downloaded
	pf.Source.Methods = []string{
		fmt.Sprintf("summit position and elevation: highest native %s DEM pixel centre within %g m of the GNIS point (a DEM summit, not a surveyed elevation)", peakDEM, o.SnapM),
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
	angles, err := Skyline(pm, obs.GNISLat, obs.GNISLon, SkylineParams{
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

// loadTiles reads the tiles and records their checksums for peaks.json.
func loadTiles(o Options, paths []string, logf func(string, ...any)) (*Mosaic, []TileSource, error) {
	m := &Mosaic{}
	var out []TileSource
	for _, p := range paths {
		r, err := ReadTIFF(p)
		if err != nil {
			return nil, nil, err
		}
		m.Tiles = append(m.Tiles, r)
		sum, err := sha256File(p)
		if err != nil {
			return nil, nil, err
		}
		ts := TileSource{File: filepath.Base(p), SHA256: sum, LastModified: o.LastModified[filepath.Base(p)]}
		if mm := tileName.FindStringSubmatch(ts.File); mm != nil {
			ts.URL = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/" + mm[1] + "/TIFF/current/" + mm[2] + "/" + ts.File
		}
		out = append(out, ts)
		logf("tile %s %dx%d sha256 %s", ts.File, r.W, r.H, sum)
	}
	return m, out, nil
}

// writeExtraGrids writes every named grid as terrain-<name>.bin and returns
// the bytes by name. Grids are sampled from the DEM tiles plus GridDEMs, and
// FineGrids from the 1/3 arc-second mosaic fine. All share the projection
// centre.
func writeExtraGrids(o Options, centre Proj, fine *Mosaic, logf func(string, ...any), write func(string, []byte) error) (map[string][]byte, error) {
	out := map[string][]byte{}
	emit := func(m *Mosaic, specs []GridSpec) error {
		for _, gs := range specs {
			step := gs.StepM
			if step == 0 {
				step = o.StepM
			}
			g, err := ResampleAt(m, gs.Box, gs.CellM, centre)
			if err != nil {
				return fmt.Errorf("grid %s: %w", gs.Name, err)
			}
			lo, hi := g.Range()
			logf("%s grid %dx%d (%d vertices, %d triangles) cell %g m, step %g m, elevation %.1f..%.1f m", gs.Name, g.W, g.H, g.W*g.H, 2*(g.W-1)*(g.H-1), gs.CellM, step, lo, hi)
			b, err := g.Encode(step)
			if err != nil {
				return fmt.Errorf("grid %s: %w", gs.Name, err)
			}
			if b, err = Pack(b); err != nil {
				return fmt.Errorf("grid %s: %w", gs.Name, err)
			}
			if err := write("terrain-"+gs.Name+".bin", b); err != nil {
				return err
			}
			out[gs.Name] = b
		}
		return nil
	}
	if len(o.Grids) > 0 {
		m, _, err := loadTiles(o, append(append([]string{}, o.DEMPaths...), o.GridDEMs...), func(f string, a ...any) {
			if len(o.GridDEMs) > 0 {
				logf("grid "+f, a...)
			}
		})
		if err != nil {
			return nil, err
		}
		if err := emit(m, o.Grids); err != nil {
			return nil, err
		}
	}
	if len(o.FineGrids) > 0 {
		if fine == nil {
			return nil, fmt.Errorf("terrain: fine grids need FineDEMs")
		}
		if err := emit(fine, o.FineGrids); err != nil {
			return nil, err
		}
	}
	if o.Detail != nil && out[o.Detail.Grid] == nil {
		return nil, fmt.Errorf("terrain: detail grid %q is not among the grids", o.Detail.Grid)
	}
	return out, nil
}

// GridSpec describes one extra named grid.
type GridSpec struct {
	Name  string
	Box   Box
	CellM float64
	StepM float64 // 0 means the run's step
}

var gridName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)

// ParseGridSpec parses "name:west,south,east,north:cellM[:stepM]".
func ParseGridSpec(s string) (GridSpec, error) {
	parts := strings.Split(s, ":")
	if len(parts) < 3 || len(parts) > 4 {
		return GridSpec{}, fmt.Errorf("terrain: grid %q: want name:west,south,east,north:cellM[:stepM]", s)
	}
	gs := GridSpec{Name: parts[0]}
	if !gridName.MatchString(gs.Name) || gs.Name == "main" || gs.Name == "small" {
		return gs, fmt.Errorf("terrain: grid %q: bad or reserved name %q", s, gs.Name)
	}
	var v [4]float64
	c := strings.Split(parts[1], ",")
	if len(c) != 4 {
		return gs, fmt.Errorf("terrain: grid %q: box needs west,south,east,north", s)
	}
	for i := range v {
		f, err := strconv.ParseFloat(strings.TrimSpace(c[i]), 64)
		if err != nil {
			return gs, fmt.Errorf("terrain: grid %q: %w", s, err)
		}
		v[i] = f
	}
	gs.Box = Box{West: v[0], South: v[1], East: v[2], North: v[3]}
	if err := gs.Box.validate(); err != nil {
		return gs, fmt.Errorf("terrain: grid %q: %w", s, err)
	}
	nums := parts[2:]
	for i, n := range nums {
		f, err := strconv.ParseFloat(strings.TrimSpace(n), 64)
		if err != nil || f <= 0 {
			return gs, fmt.Errorf("terrain: grid %q: cell and step must be positive numbers", s)
		}
		if i == 0 {
			gs.CellM = f
		} else {
			gs.StepM = f
		}
	}
	return gs, nil
}
