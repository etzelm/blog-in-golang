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
	// Static is where the label sits on the pre-rendered image, in percent of
	// the image box, per layout (from static-labels.json).
	Static map[string]LabelPos `json:"-"`
}

// LabelPos is a label anchor on the static image: X and Y of the summit and
// LY of the label top, all in percent of the image width/height.
type LabelPos struct {
	X  float64 `json:"x"`
	Y  float64 `json:"y"`
	LY float64 `json:"ly"`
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

// LoadTerrain reads peaks.json and static-labels.json from dir. A missing
// static-labels.json is not an error (labels then wait for the live view).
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
	static := map[string]map[string]LabelPos{}
	if b, err := os.ReadFile(filepath.Join(dir, "static-labels.json")); err == nil {
		if err := json.Unmarshal(b, &static); err != nil {
			return nil, err
		}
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
		p.Static = map[string]LabelPos{}
		for layout, m := range static {
			if pos, ok := m[p.ID]; ok {
				p.Static[layout] = pos
			}
		}
		t.Peaks = append(t.Peaks, p)
	}
	sort.SliceStable(t.Peaks, func(i, j int) bool { return t.Peaks[i].Y < t.Peaks[j].Y })
	return t, nil
}
