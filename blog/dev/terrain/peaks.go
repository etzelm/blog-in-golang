package terrain

import (
	"bufio"
	"fmt"
	"io"
	"math"
	"sort"
	"strconv"
	"strings"
)

// Feature is one GNIS Domestic Names record.
type Feature struct {
	ID, Name, Class, State, County string
	Lat, Lon                       float64
}

// ParseGNIS reads a pipe-separated GNIS Domestic Names text file. Columns are
// found by header name. Rows without a primary coordinate are skipped.
func ParseGNIS(r io.Reader) ([]Feature, error) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 1<<16), 1<<20)
	if !sc.Scan() {
		if err := sc.Err(); err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("terrain: GNIS file is empty")
	}
	head := strings.Split(strings.TrimPrefix(sc.Text(), "\ufeff"), "|")
	col := map[string]int{}
	for i, h := range head {
		col[strings.TrimSpace(h)] = i
	}
	need := []string{"feature_id", "feature_name", "feature_class", "state_name", "county_name", "prim_lat_dec", "prim_long_dec"}
	for _, n := range need {
		if _, ok := col[n]; !ok {
			return nil, fmt.Errorf("terrain: GNIS header lacks column %q", n)
		}
	}
	var out []Feature
	for line := 2; sc.Scan(); line++ {
		f := strings.Split(sc.Text(), "|")
		if len(f) < len(head) {
			return nil, fmt.Errorf("terrain: GNIS line %d has %d fields, want %d", line, len(f), len(head))
		}
		la, lo := f[col["prim_lat_dec"]], f[col["prim_long_dec"]]
		if la == "" || lo == "" {
			continue
		}
		lat, err1 := strconv.ParseFloat(la, 64)
		lon, err2 := strconv.ParseFloat(lo, 64)
		if err1 != nil || err2 != nil {
			return nil, fmt.Errorf("terrain: GNIS line %d has a bad coordinate %q, %q", line, la, lo)
		}
		out = append(out, Feature{
			ID: f[col["feature_id"]], Name: f[col["feature_name"]], Class: f[col["feature_class"]],
			State: f[col["state_name"]], County: f[col["county_name"]], Lat: lat, Lon: lon,
		})
	}
	return out, sc.Err()
}

// PeakSpec names a feature to place. Kind "summit" snaps to the highest native
// pixel near the GNIS point; kind "place" samples the DEM at the GNIS point.
type PeakSpec struct{ Name, Class, Kind string }

// Select finds the single feature with the given name and class inside box.
func Select(fs []Feature, name, class string, box Box) (Feature, error) {
	var hit []Feature
	for _, f := range fs {
		if f.Name == name && f.Class == class && box.Contains(f.Lat, f.Lon) {
			hit = append(hit, f)
		}
	}
	switch len(hit) {
	case 1:
		return hit[0], nil
	case 0:
		return Feature{}, fmt.Errorf("terrain: no GNIS %s named %q inside the box", class, name)
	}
	return Feature{}, fmt.Errorf("terrain: %d GNIS %s features named %q inside the box", len(hit), class, name)
}

// Peak is one entry of peaks.json.
type Peak struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Kind    string  `json:"kind"`
	GNISLat float64 `json:"gnisLat"`
	GNISLon float64 `json:"gnisLon"`
	Lat     float64 `json:"lat"`
	Lon     float64 `json:"lon"`
	ElevM   float64 `json:"elevM"`
	ElevFt  int     `json:"elevFt"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
}

func round(v float64, places int) float64 {
	p := math.Pow10(places)
	return math.Round(v*p) / p
}

// BuildPeaks resolves the specs against the GNIS features and the DEM, in the
// local projection p. Results are ordered north to south.
func BuildPeaks(m *Mosaic, fs []Feature, specs []PeakSpec, box Box, p Proj, snapM float64) ([]Peak, error) {
	var out []Peak
	for _, s := range specs {
		f, err := Select(fs, s.Name, s.Class, box)
		if err != nil {
			return nil, err
		}
		pk := Peak{ID: f.ID, Name: f.Name, Kind: s.Kind, GNISLat: f.Lat, GNISLon: f.Lon, Lat: f.Lat, Lon: f.Lon}
		var z float64
		switch s.Kind {
		case "summit":
			la, lo, v, ok := m.HighestWithin(f.Lat, f.Lon, snapM)
			if !ok {
				return nil, fmt.Errorf("terrain: no DEM pixel within %v m of %s", snapM, f.Name)
			}
			pk.Lat, pk.Lon, z = la, lo, v
		case "place":
			v, ok := m.Elev(f.Lat, f.Lon)
			if !ok {
				return nil, fmt.Errorf("terrain: no DEM elevation at %s", f.Name)
			}
			z = v
		default:
			return nil, fmt.Errorf("terrain: unknown peak kind %q", s.Kind)
		}
		x, y := p.XY(pk.Lat, pk.Lon)
		pk.ElevM = round(z, 1)
		pk.ElevFt = int(math.Round(z / 0.3048))
		pk.X, pk.Y = round(x, 1), round(y, 1)
		pk.Lat, pk.Lon = round(pk.Lat, 6), round(pk.Lon, 6)
		out = append(out, pk)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].GNISLat > out[j].GNISLat })
	return out, nil
}
