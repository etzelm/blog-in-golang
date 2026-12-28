package main

import (
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/flow"
)

// day is one recorded day and the files that hold its records. Files of the
// site's own recorded fixtures are named one by one: some fixtures there are
// constructed and must never be read here.
type day struct {
	ID, Title, Label string
	From, To, At     time.Time
	// the span when no station archive is there and only one moment is known
	HourFrom, HourTo time.Time

	Kp        string   // recorded fixture: planetary Kp
	Fires     []string // recorded fixtures: FIRMS rows
	Inversion string   // recorded fixture: one moment of stations and SNOTEL

	Smoke  []time.Time // UTC days of the smoke files
	Snodas time.Time   // UTC day of the snow model; zero = no snow archive asked for
	Temps  bool        // hourly SNOTEL air temperature too
	Recent bool        // the Aviation Weather Center may still hold its reports
}

func utc(s string) time.Time {
	t, err := time.Parse("2006-01-02 15:04", s)
	if err != nil {
		panic(err)
	}
	return t
}

var pacific = func() *time.Location {
	l, err := time.LoadLocation("America/Los_Angeles")
	if err != nil {
		panic(err)
	}
	return l
}()

var days = []day{
	{
		// 6 PM to 6 AM PDT, opens at 11:45 PM
		ID: "2024-05-10", Title: "Northern lights", Label: "May 10, 2024",
		From: utc("2024-05-11 01:00"), To: utc("2024-05-11 13:00"), At: utc("2024-05-11 06:45"),
		Kp:    "kp-20240511.json",
		Smoke: []time.Time{utc("2024-05-10 00:00"), utc("2024-05-11 00:00")},
		// valid the evening before; the next one is valid after the span starts
		Snodas: utc("2024-05-10 00:00"),
	},
	{
		// 3 PM to 3 PM PDT. Opens at 3:20 AM, just after the pass of 3:13 AM: it
		// saw the most (over half of all the detections), and fire shows best in
		// the dark.
		ID: "2024-09-10", Title: "Wildfires", Label: "September 10, 2024",
		From: utc("2024-09-09 22:00"), To: utc("2024-09-10 22:00"), At: utc("2024-09-10 10:20"),
		Fires: []string{"firms-viirs-20240910.csv", "firms-modis-20240910.csv"},
		Smoke: []time.Time{utc("2024-09-09 00:00"), utc("2024-09-10 00:00")},
		// valid the evening before, as for May
		Snodas: utc("2024-09-09 00:00"),
	},
	{
		// the whole day PST, or the one moment of the station reports of 10:55
		// and 10:56 AM while only those are known: the mountain temperatures
		// that show the trapped cold air are from 10 AM and stand for an hour
		ID: "2026-12-20", Title: "Valley fog", Label: "December 20, 2026",
		From: utc("2026-12-20 08:00"), To: utc("2026-12-21 08:00"), At: utc("2026-12-20 18:56"),
		HourFrom: utc("2026-12-20 18:55"), HourTo: utc("2026-12-20 18:59"),
		Inversion: "inversion-20261220.json",
		Smoke:     []time.Time{utc("2026-12-20 00:00"), utc("2026-12-21 00:00")},
		Snodas:    utc("2026-12-20 00:00"),
		Temps:     true,
		Recent:    true,
	},
}

// Names of a day's raw files, below its own directory.
const snotelFile = "snotel.json"

func asosFile(id string) string     { return "asos-" + id + ".csv" }
func smokeFile(d time.Time) string  { return "hms-smoke-" + d.Format("20060102") + ".kml" }
func snodasFile(d time.Time) string { return "snodas-" + d.Format("20060102") + ".bin.gz" }
func owrdFile(id string) string     { return "owrd-" + id + ".tsv" }
func owrdGauges() []string          { return flow.IDs(flow.OWRD) }
func local(t time.Time) string      { return t.In(pacific).Format("3:04 PM") }
func within(t, a, b time.Time) bool { return !t.Before(a) && !t.After(b) }
func holds(data, at time.Time) bool { return !data.After(at) && at.Sub(data) < hold }

// hold is how long a record stands for the time after it. A frame that would
// go past it is replaced by one without that record.
const hold = time.Hour

// reportHold is the same for an airport report, as long as the site lets one
// speak for the valley today. Its own time is always said beside it.
const reportHold = 2 * time.Hour
