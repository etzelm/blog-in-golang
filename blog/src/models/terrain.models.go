package models

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
)

// TerrainPeak is one entry of public/terrain/peaks.json, written by
// dev/cmd/terrain from USGS GNIS positions and the USGS 3DEP DEM.
type TerrainPeak struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Kind    string  `json:"kind"`
	GnisLat float64 `json:"gnisLat"`
	GnisLon float64 `json:"gnisLon"`
	Lat     float64 `json:"lat"`
	Lon     float64 `json:"lon"`
	ElevM   float64 `json:"elevM"`
	ElevFt  int     `json:"elevFt"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
}

// Terrain is what the home hero needs: the skyline peaks west of town,
// ordered left to right as seen from Bend (south to north), and Bend itself.
type Terrain struct {
	Peaks []TerrainPeak
	Bend  TerrainPeak
	// Places holds every entry of peaks.json by name (vista captions).
	Places map[string]TerrainPeak
}

// TerrainDir is public/terrain relative to the working directory (blog/ in
// dev and tests, /app in the container), like ResumeDataPath.
const TerrainDir = "public/terrain"

// skylineMinWestM keeps summits at least this far west of Bend: the range,
// not the buttes in town.
const skylineMinWestM = 10000

// LoadTerrain reads peaks.json from dir.
func LoadTerrain(dir string) (*Terrain, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "peaks.json"))
	if err != nil {
		return nil, err
	}
	var doc struct {
		Peaks []TerrainPeak `json:"peaks"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	t := &Terrain{Places: map[string]TerrainPeak{}}
	for _, p := range doc.Peaks {
		if p.Kind == "place" {
			t.Bend = p
		}
		t.Places[p.Name] = p
	}
	for _, p := range doc.Peaks {
		if p.Kind != "summit" || p.X > t.Bend.X-skylineMinWestM {
			continue
		}
		t.Peaks = append(t.Peaks, p)
	}
	sort.SliceStable(t.Peaks, func(i, j int) bool { return t.Peaks[i].Y < t.Peaks[j].Y })
	return t, nil
}
