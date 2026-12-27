// Package weather builds the live weather snapshot for the terrain scene
// from NOAA/NWS data, fetched only through package upstream.
//
// Latency bound: /api/weather answers within answerBudget plus serialization
// in every scenario; with a snapshot in memory it never waits on upstream.
// A stale snapshot is served as is while one detached build refreshes it,
// and on a cold start a request that outlasts answerBudget gets a small
// "unavailable" answer with reason "warming" (Cache-Control: no-store).
package weather

import (
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
)

// Station is a surface observation site around the scene. Coordinates and
// elevations are from api.weather.gov station metadata (2026-12-27).
type Station struct {
	ID       string
	Name     string
	Lat, Lon float64
	ElevM    float64
}

// Stations in priority order: the first one with a usable observation is
// "Bend" in the readout. Ids are constants: no visitor input reaches a URL.
var Stations = []Station{
	{"KBDN", "Bend", 44.09, -121.20, 1055},
	{"KRDM", "Redmond", 44.25, -121.15, 938},
	{"K6K5", "Sisters", 44.30, -121.54, 965.6},
	{"KS39", "Prineville", 44.28, -120.90, 991},
}

// Upstream hosts (allow-list).
const (
	hostNWS  = "api.weather.gov"
	hostMRMS = "noaa-mrms-pds.s3.amazonaws.com"
)

// URLs, built from constants only.
const (
	urlObs     = "https://" + hostNWS + "/stations/%s/observations/latest"
	urlGrid    = "https://" + hostNWS + "/gridpoints/PDT/35,41" // NWS points API for Bend (44.0582,-121.3153): office PDT, grid 35,41
	urlS3List  = "https://" + hostMRMS + "/?list-type=2&prefix=%s&start-after=%s"
	urlS3Obj   = "https://" + hostMRMS + "/%s"
	productRAL = "ReflectivityAtLowestAltitude_00.50"
	productPF  = "PrecipFlag_00.00"
)

// Scene box for radar (same as the wide terrain grid): 0.01 deg MRMS cells.
const (
	BoxNorth = 44.45
	BoxWest  = -122.40
	BoxRows  = 75  // to 43.70 N
	BoxCols  = 145 // to -120.95 W
	BoxStep  = 0.01
)

// Refresh intervals and limits, one place, reason next to each.
var (
	// Station observations: NWS answers s-maxage=300; METAR/AWOS reports
	// change every 5 to 60 minutes. Never more often than every 5 minutes.
	srcObs = &upstream.Source{
		Name: "nws-obs", Hosts: []string{hostNWS},
		MinInterval: 5 * time.Minute,
		MaxStale:    2 * time.Hour, // an observation older than 2 h is not "current"
		Timeout:     8 * time.Second, MaxBytes: 256 << 10,
		HourlyCeiling: 14, // 12 at the 5-minute floor, plus margin for 304 revalidation timing
		Accept:        "application/geo+json",
		Decode:        decodeObs,
	}
	// Forecast grid: NWS answers s-maxage=3600; the grid updates about hourly.
	srcGrid = &upstream.Source{
		Name: "nws-grid", Hosts: []string{hostNWS},
		MinInterval: time.Hour,
		MaxStale:    6 * time.Hour, // the compact form keeps 12 h of values
		Timeout:     10 * time.Second, MaxBytes: 2 << 20,
		HourlyCeiling: 3,
		Accept:        "application/geo+json",
		Decode:        decodeGrid,
	}
	// MRMS listing: products step every 2 minutes; ours refresh no more often
	// than every 5 minutes.
	srcList = &upstream.Source{
		Name: "mrms-list", Hosts: []string{hostMRMS},
		MinInterval: 5 * time.Minute,
		MaxStale:    30 * time.Minute,
		Timeout:     8 * time.Second, MaxBytes: 1 << 20,
		HourlyCeiling: 14,
		Decode:        decodeS3List,
	}
	// MRMS objects are immutable (one per time step), fetched only when the
	// listing shows a newer one, at most every 5 minutes.
	srcRadar = &upstream.Source{
		Name: "mrms-grid", Hosts: []string{hostMRMS},
		MinInterval: 5 * time.Minute,
		MaxStale:    30 * time.Minute,                    // older radar is not shown as current
		Timeout:     20 * time.Second, MaxBytes: 4 << 20, // RALA files are about 1.1 MB
		HourlyCeiling: 14,
	}
)

// Snapshot rebuild interval for our own endpoint (no upstream effect: the
// sources above decide when upstream is called).
const snapshotTTL = 30 * time.Second
