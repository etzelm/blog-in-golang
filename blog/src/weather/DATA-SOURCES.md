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

## Build-time data (no runtime calls)

The elevation data (USGS 3DEP) and the star catalogue are assets built by the
data tool and committed to the repo; see `public/terrain/NOTICE.md`. They are
never fetched at runtime.
