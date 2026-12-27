// Package smoke reads NOAA Hazard Mapping System (HMS) smoke polygons (KML)
// and says how dense the smoke is over the terrain box and over Bend. HMS
// analysts draw smoke they see in satellite images: smoke in the air column
// seen from above, not smoke at the ground. The fetching is package
// upstream's, wired up in package weather.
package smoke

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Density levels, ordered.
const (
	None   = 0
	Light  = 1
	Medium = 2
	Heavy  = 3
)

// Names of the levels as HMS writes them, lower case.
var Names = [...]string{"none", "light", "medium", "heavy"}

// Polygon is one analysed smoke area.
type Polygon struct {
	Density int            `json:"density"`
	Start   time.Time      `json:"start"`
	End     time.Time      `json:"end"`
	Outer   [][2]float64   `json:"outer"` // lon, lat
	Inner   [][][2]float64 `json:"inner,omitempty"`
}

// Limits, reasons next to each.
const (
	// A busy fire day has a few hundred polygons nationally.
	maxPlacemarks = 20000
	// Rings drawn by analysts have tens to a few hundred points.
	maxRing = 50000
	// All points in a file.
	maxPoints = 2000000
)

type kmlRing struct {
	Coords string `xml:"LinearRing>coordinates"`
}

type kmlPolygon struct {
	Outer kmlRing   `xml:"outerBoundaryIs"`
	Inner []kmlRing `xml:"innerBoundaryIs"`
}

type kmlPlacemark struct {
	Description string       `xml:"description"`
	StyleURL    string       `xml:"styleUrl"`
	Polygons    []kmlPolygon `xml:"Polygon"`
	Multi       []kmlPolygon `xml:"MultiGeometry>Polygon"`
}

var (
	reDensity = regexp.MustCompile(`(?i)Density:\s*(Light|Medium|Heavy)`)
	reStart   = regexp.MustCompile(`(?i)Start Time:\s*(\d{7})\s+(\d{4})\s*UTC`)
	reEnd     = regexp.MustCompile(`(?i)End Time:\s*(\d{7})\s+(\d{4})\s*UTC`)
	reStyle   = regexp.MustCompile(`(?i)^#Smoke_(Light|Medium|Heavy)`)
)

// Parse reads an HMS smoke KML file. It is strict where it matters: the root
// must be a KML document, every placemark must have a density (from its
// description, else its style), valid times and closed rings of valid
// coordinates; anything else is an error and the file is not used. A file
// with no placemarks (a clean day) is valid and empty.
func Parse(body []byte) ([]Polygon, error) {
	d := xml.NewDecoder(bytes.NewReader(body))
	d.Strict = true
	root := true
	var out []Polygon
	points, marks := 0, 0
	for {
		tok, err := d.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("smoke: kml: %w", err)
		}
		se, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		if root {
			if se.Name.Local != "kml" {
				return nil, fmt.Errorf("smoke: root element %q, want kml", se.Name.Local)
			}
			root = false
			continue
		}
		if se.Name.Local != "Placemark" {
			continue
		}
		if marks++; marks > maxPlacemarks {
			return nil, errors.New("smoke: too many placemarks")
		}
		var pm kmlPlacemark
		if err := d.DecodeElement(&pm, &se); err != nil {
			return nil, fmt.Errorf("smoke: placemark: %w", err)
		}
		dens, err := density(pm)
		if err != nil {
			return nil, err
		}
		start, err1 := hmsTime(reStart, pm.Description)
		end, err2 := hmsTime(reEnd, pm.Description)
		if err1 != nil || err2 != nil || end.Before(start) {
			return nil, fmt.Errorf("smoke: placemark times in %q", trim(pm.Description))
		}
		polys := append(append([]kmlPolygon{}, pm.Polygons...), pm.Multi...)
		if len(polys) == 0 {
			return nil, errors.New("smoke: placemark without a polygon")
		}
		for _, kp := range polys {
			p := Polygon{Density: dens, Start: start, End: end}
			if p.Outer, err = ring(kp.Outer.Coords); err != nil {
				return nil, err
			}
			points += len(p.Outer)
			for _, in := range kp.Inner {
				r, err := ring(in.Coords)
				if err != nil {
					return nil, err
				}
				points += len(r)
				p.Inner = append(p.Inner, r)
			}
			if points > maxPoints {
				return nil, errors.New("smoke: too many points")
			}
			out = append(out, p)
		}
	}
	if root {
		return nil, errors.New("smoke: empty document")
	}
	return out, nil
}

func trim(s string) string {
	if len(s) > 120 {
		return s[:120]
	}
	return s
}

func density(pm kmlPlacemark) (int, error) {
	name := ""
	if m := reDensity.FindStringSubmatch(pm.Description); m != nil {
		name = m[1]
	} else if m := reStyle.FindStringSubmatch(strings.TrimSpace(pm.StyleURL)); m != nil {
		name = m[1]
	}
	switch strings.ToLower(name) {
	case "light":
		return Light, nil
	case "medium":
		return Medium, nil
	case "heavy":
		return Heavy, nil
	}
	return None, fmt.Errorf("smoke: placemark without a density: %q", trim(pm.Description))
}

// hmsTime reads "2026361 1300UTC": year, day of year, hour and minute, UTC.
func hmsTime(re *regexp.Regexp, s string) (time.Time, error) {
	m := re.FindStringSubmatch(s)
	if m == nil {
		return time.Time{}, errors.New("no time")
	}
	y, _ := strconv.Atoi(m[1][:4])
	doy, _ := strconv.Atoi(m[1][4:])
	hh, _ := strconv.Atoi(m[2][:2])
	mm, _ := strconv.Atoi(m[2][2:])
	if y < 2000 || y > 2099 || doy < 1 || doy > 366 || hh > 24 || mm > 59 {
		return time.Time{}, errors.New("time out of range")
	}
	t := time.Date(y, 1, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, doy-1).Add(time.Duration(hh)*time.Hour + time.Duration(mm)*time.Minute)
	if t.Year() != y && !(hh == 24 && t.Year() == y+1) {
		return time.Time{}, errors.New("day of year out of range")
	}
	return t, nil
}

// ring parses "lon,lat[,alt] lon,lat[,alt] ..." into a ring of at least 3
// distinct points with valid coordinates. A closing point equal to the
// first is dropped.
func ring(s string) ([][2]float64, error) {
	f := strings.Fields(s)
	if len(f) > maxRing {
		return nil, errors.New("smoke: ring too long")
	}
	out := make([][2]float64, 0, len(f))
	for _, c := range f {
		parts := strings.Split(c, ",")
		if len(parts) < 2 || len(parts) > 3 {
			return nil, fmt.Errorf("smoke: coordinate %q", trim(c))
		}
		lon, err1 := strconv.ParseFloat(parts[0], 64)
		lat, err2 := strconv.ParseFloat(parts[1], 64)
		if err1 != nil || err2 != nil || math.IsNaN(lon) || math.IsNaN(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90 {
			return nil, fmt.Errorf("smoke: coordinate %q", trim(c))
		}
		out = append(out, [2]float64{lon, lat})
	}
	if n := len(out); n > 1 && out[0] == out[n-1] {
		out = out[:n-1]
	}
	if len(out) < 3 {
		return nil, errors.New("smoke: ring with fewer than 3 points")
	}
	return out, nil
}
