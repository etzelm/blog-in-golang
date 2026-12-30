package weather

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/smoke"
	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

// The provider URLs by date, shared by the live service and dev/cmd/moments
// (recorded days).

// HMSURL is the smoke file of one UTC day.
func HMSURL(day time.Time) string {
	y, m, d := day.UTC().Date()
	return fmt.Sprintf(urlHMS, y, int(m), y, int(m), d)
}

// SnodasURL is the SNODAS tar of one UTC day.
func SnodasURL(day time.Time) string {
	y, m, d := day.UTC().Date()
	return fmt.Sprintf(urlSnodas, y, int(m), monthAbbr[m-1], y, int(m), d)
}

// SnotelURL asks for hourly snow depth at the SNOTEL sites, with temps also
// for air temperature and the high sites that report it.
func SnotelURL(from, to time.Time, temps bool) string {
	f := func(t time.Time) string {
		return strings.ReplaceAll(t.In(snotelZone).Format("2006-01-02 15:04"), " ", "%20")
	}
	u := fmt.Sprintf(urlSnotel, snow.Triplets(), f(from), f(to))
	if temps {
		u = withTemps(u)
	}
	return u
}

// OWRDURL asks for one gauge's 15 minute flows, whole days in station standard
// time.
func OWRDURL(id string, from, to time.Time) string {
	return fmt.Sprintf(urlOWRD, id, from.Format("01/02/2006"), to.Format("01/02/2006"))
}

// NearSmoke parses an HMS file and keeps the polygons near the terrain box.
func NearSmoke(kml []byte) ([]smoke.Polygon, error) {
	b, err := decodeHMS(kml)
	if err != nil {
		return nil, err
	}
	var ps []smoke.Polygon
	return ps, json.Unmarshal(b, &ps)
}

// SmokeKeep is the terrain box with a margin of one degree.
func SmokeKeep() smoke.Box { return smokeKeep }

// InBox says whether a point is over the terrain box.
func InBox(lat, lon float64) bool { return inFireBox(lat, lon) }
