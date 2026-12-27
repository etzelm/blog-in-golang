# Data sources for the live weather in the terrain scene

Read from each provider's own pages on 2026-12-27 (copies of what was read are
kept with the round 4 report, not in the repo). Only the server calls these
hosts, through `src/upstream`; browsers call only our own `/api/weather`
(CSP `connect-src` stays `'self'`). Nothing here needs a key.

| Source | URL we call | Terms and licence | Usage and rate guidance | Our limits (`sources.go`) |
| --- | --- | --- | --- | --- |
| NWS API, station observations | `https://api.weather.gov/stations/{KBDN,KRDM,K6K5,KS39}/observations/latest` | https://www.weather.gov/documentation/services-web-api and https://www.weather.gov/disclaimer: NWS information is public domain unless noted; do not claim it as your own or imply NWS endorsement | A User-Agent identifying the application with a contact (website or email) is required; "reasonable rate limits ... not public ... a generous amount for typical use"; the FAQ (https://weather-gov.github.io/api/general-faqs) asks clients to honour Cache-Control and Last-Modified and not to cache-bust. Responses carry `s-maxage=300` | Per station: at most every 5 min, 14 calls per hour ceiling, stale up to 2 h |
| NWS API, forecast grid | `https://api.weather.gov/gridpoints/PDT/35,41` (the grid the points API gives for Bend) | as above | Responses carry `s-maxage=3600`; the grid updates about hourly | At most hourly, 3 per hour ceiling, stale up to 6 h; always labelled forecast |
| NOAA MRMS on the NOAA Open Data Dissemination program (AWS bucket `noaa-mrms-pds`) | `https://noaa-mrms-pds.s3.amazonaws.com/?list-type=2&prefix=CONUS/<product>/<day>/...` and the newest object it lists, for `ReflectivityAtLowestAltitude_00.50` and `PrecipFlag_00.00` | https://registry.opendata.aws/noaa-mrms-pds/: "NOAA data disseminated through NODD are open to the public and can be used as desired"; do not imply NOAA endorsement; modified data must not be presented as original NOAA data. Documentation https://www.nssl.noaa.gov/projects/mrms/ | Real-time, 2-minute update cycle; S3 returns ETag and Last-Modified; objects are immutable | Listing at most every 5 min; an object only when the listing shows a newer one, at most every 5 min; 14 per hour ceiling each; radar older than 30 min is not shown |

| NOAA NESDIS Hazard Mapping System (HMS) smoke polygons, KML | `https://satepsanone.nesdis.noaa.gov/pub/FIRE/web/HMS/Smoke_Polygons/KML/<yyyy>/<mm>/hms_smoke<yyyymmdd>.kml` (the UTC day of now minus 3 hours) | https://www.ospo.noaa.gov/products/land/hms.html (read 2026-12-27 by the research for this round): NOAA product, public domain in the United States | No key; one file per UTC day, rewritten as analysts add satellite passes (several times a day); ETag and Last-Modified sent; a clean day is a valid file with no placemarks | At most every 30 min, 2 per hour ceiling, conditional; stale up to 12 h; only polygons near the box are kept; an analysis that ended more than 12 h ago does not count |

Not used for smoke: EPA AirNow. Its data exchange guidelines need a form
signed by the site owner and sent to the AirNow data centre before use; that
is the owner's step, not ours. `WEATHER_SMOKE` (service.go) is the switch
where a ground air-quality source would be added later; only `hms` and `off`
exist. Not used: PurpleAir (paid key and a licence), HRRR-Smoke (a 150 MB
GRIB2 forecast on a Lambert grid).

Not used: the opengeo.ncep.noaa.gov GeoServer (WMS/WCS layer `conus_bref_qcd`).
It serves the same MRMS product as a pre-coloured RGB image with a continuous
colour ramp and no published colour table (its legend is blank), so pixel
colours cannot be turned back into dBZ with proof. The GRIB2 files carry the
values themselves.

## What the scene shows and where it comes from

Measured (shown as such): precipitation position and strength (MRMS
reflectivity at the lowest altitude the radars see, 0.01 degree cells, about
1 km); precipitation type where MRMS gives it (PrecipFlag); temperature,
wind, visibility, cloud layers and present weather at the stations; the
cloud base height (station layer base above the station elevation).

Forecast (labelled forecast): sky cover when the automated station reports
no cloud below 12,000 ft (its ceilometer limit), the snow level (NWS grid),
the forecast weather words.

Procedural (drawn inside the measured limits, not data): the texture of the
cloud deck, rain streaks and snow flakes, the drift speed (the direction is
the measured wind, the speed is a time-lapse, 8x), the lean of the curtains.

Radar coverage: Bend's NWS radar is KRTX near Portland, across the Cascades.
"No echo" east of the crest is not "no precipitation": where a station
reports precipitation that the radar does not show within about 6 km, the
station wins locally and the readout says so. Cells the radar cannot see are
kept apart from "no echo" in the data.

Measured on four past events (2026-12-20 to 12-25, MRMS RadarQualityIndex
over the scene box): the radar quality index has a median of 0.0 to 0.2 over
the whole box and 0.0 to 0.1 over Bend and Redmond (1.0 is best). In all
three precipitation events the reporting station (KBDN light snow on 12-21,
KBDN light rain on 12-20, KRDM light rain on 12-26) had no echo at its own
cell; on 12-21 the Bend/Redmond zone had no echo at all while KBDN reported
snow. Low-level precipitation east of the crest is often below the lowest
beam, so "no echo" there means little.

## Snow cover (evaluated, not built)

The snow on the terrain is still drawn above a fixed elevation (2.25 km), as
in round 3. Sources checked on 2026-12-27: NRCS SNOTEL (public domain, AWDB
web service) gives snow depth at single stations, which cannot place a snow
line across the range; NOAA NOHRSC SNODAS (1 km daily snow depth and water
equivalent, distributed by NSIDC, citation requested) is the right source and
would cost one call per day, but it needs a decoder for a large national
daily archive. Left for a later round.

## Smoke aloft

HMS polygons are smoke that NOAA analysts see from above in GOES and polar
satellite images: smoke somewhere in the air column, not air quality at the
ground. The scene says "smoke aloft: light | medium | heavy (NOAA HMS,
<time of the analysis>)" and never claims anything about the air people
breathe. The server tests the polygons at 15 x 8 points over the terrain box
and at Bend; the highest density wins. The browser tints the sky and the
distance haze by density and by the share of the box under smoke; the
weights are a look, not a measured quantity. HMS describes its densities
only as light, medium and heavy here; no concentration is quoted, because
the mapping to a concentration was not checked on NOAA's own page. Haze from
the measured visibility at the Bend station (already in the snapshot) is
applied as before. With no file, or no polygon over the box, the sky is clear
and the readout says nothing about smoke. Smoke is not mapped at night or
under cloud; such gaps read as no smoke.

Credit line (in the snapshot): "Smoke: NOAA NESDIS Hazard Mapping System
smoke analysis (satellite, smoke aloft; not ground air quality)."

Egress: at most 2 calls an hour while visitors come, usually a 304; the file
is under 50 KB on a quiet day and a few MB on a busy fire day.

## Build-time data (no runtime calls)

The elevation data (USGS 3DEP) and the star catalogue are assets built by the
data tool and committed to the repo; see `public/terrain/NOTICE.md`. They are
never fetched at runtime.

## Endpoint latency

`/api/weather` answers within `answerBudget` (1.5 s) plus serialization in
every scenario. With a snapshot in memory it never waits on upstream: a
request that finds the snapshot older than 30 s answers with it at once and
starts one detached rebuild (single flight, 25 s limit, only on demand).
On a cold start a request waits at most the budget; if the first build is
not done it gets `{"status":"unavailable","reason":"warming"}` with
`Cache-Control: no-store`, and the build carries on for the next request.
Provider timestamps ahead of our clock (10 minutes for observations and the
forecast, 2 minutes for radar) are rejected, never shown.
