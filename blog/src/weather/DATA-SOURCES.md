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

| NOAA NWS NOHRSC SNODAS daily snow depth (product 1036), archive at NSIDC (data set G02158, doi:10.7265/N5TB14TC) | `https://noaadata.apps.nsidc.org/NOAA/G02158/masked/<yyyy>/<mm>_<Mon>/SNODAS_<yyyymmdd>.tar`, read with HTTP range requests: the tar headers, then only the depth member (about 4 MB of the 16 to 22 MB tar) | https://nsidc.org/data/g02158/versions/1 (read 2026-12-27): NOAA work, public domain in the United States; NSIDC asks for the citation above. The page notes the data set moved to a "Basic" level of service (a risk: posting could stop) | No login or key; no rate guidance published. One tar per day, posted about 14:00 UTC; the server sends `Accept-Ranges: bytes`, ETag and Last-Modified | Per day: one header walk, 6 range requests (`snow.Find`); a stored day is never asked for again; a missing day is tried again after 3 h at the earliest; 6 per hour ceiling, about 10 per day at most; served up to 72 h after it was fetched; a model day older than 80 h is not shown |
| USDA NRCS SNOTEL, AWDB REST service | `https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?stationTriplets=<the 9 stations>&elements=SNWD&duration=HOURLY&beginDate=...&endDate=...` (one call for all nine stations, last 6 hours) | No terms page found for the API (2026-12-27); NRCS data are US government data, treated as public domain and credited to NRCS. Hourly values are provisional and subject to revision | No key; hourly values arrive about an hour late | At most hourly, 2 per hour ceiling, stale up to 6 h; a reading older than 6 h is not used |
| USDA NRCS SNOTEL air temperature (inversions) | the SNOTEL call above with `elements=SNWD,TOBS` and one more station (671, Ochoco Meadows); still one call | as above; provisional | as above | no extra requests: at most hourly, 2 per hour ceiling, stale up to 6 h |
| NOAA NESDIS Hazard Mapping System (HMS) smoke polygons, KML | `https://satepsanone.nesdis.noaa.gov/pub/FIRE/web/HMS/Smoke_Polygons/KML/<yyyy>/<mm>/hms_smoke<yyyymmdd>.kml` (the UTC day of now minus 3 hours) | https://www.ospo.noaa.gov/products/land/hms.html (read 2026-12-27 by the research for this round): NOAA product, public domain in the United States | No key; one file per UTC day, rewritten as analysts add satellite passes (several times a day); ETag and Last-Modified sent; a clean day is a valid file with no placemarks | At most every 30 min, 2 per hour ceiling, conditional; stale up to 12 h; only polygons near the box are kept; an analysis that ended more than 12 h ago does not count |
| NASA FIRMS active fire detections, public 24 hour CSV files | `https://firms.modaps.eosdis.nasa.gov/data/active_fire/<dir>/csv/<name>_USA_contiguous_and_Hawaii_24h.csv` for `noaa-20-viirs-c2` (J1_VIIRS_C2), `noaa-21-viirs-c2` (J2_VIIRS_C2), `suomi-npp-viirs-c2` (SUOMI_VIIRS_C2) and `modis-c6.1` (MODIS_C6_1) | https://www.earthdata.nasa.gov/data/tools/firms/faq and https://www.earthdata.nasa.gov/engage/open-data-services-software-policies/data-use-guidance (read 2026-12-27): NASA mission data are CC0 unless marked; NASA asks to be credited, "NASA FIRMS" for imagery; no endorsement may be implied; near real time data carry the LANCE disclaimer (not for safety decisions) | No key and no login for these files (the area API needs a MAP_KEY and is not used). No rate guidance published for them; ETag and Last-Modified sent; rewritten several times a day | Per file: at most every 30 min, 2 per hour ceiling, conditional; stale up to 12 h; only detections over the box are kept |
| NOAA Space Weather Prediction Center, planetary K index (observed, estimated and 3 day forecast) | `https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json` (about 7 KB) | SWPC pages link https://www.weather.gov/disclaimer as their terms (read 2026-12-27): public domain, free for any lawful purpose; do not claim it as your own, imply endorsement, or present modified content as official | No key; no rate guidance published; `cache-control: max-age=60`, ETag and Last-Modified sent | At most every 15 min, 5 per hour ceiling, stale up to 3 h |
| NOAA SWPC OVATION aurora 30 to 90 minute forecast | `https://services.swpc.noaa.gov/json/ovation_aurora_latest.json` (about 0.9 MB) | as above | as above | Only while Kp is 6.67 or more; at most every 15 min, 5 per hour ceiling, stale up to 1 h; a model run older than 90 min does not count |
| Oregon Water Resources Department (OWRD) near real time stream gauges, 8 stations on the rivers we draw | `https://apps.wrd.state.or.us/apps/sw/hydro_near_real_time/hydro_download.aspx?station_nbr=<id>&start_date=...&end_date=...&dataset=Instantaneous_Flow&format=tsv` (about 200 rows of 15 minute values) | No terms or licence page found (2026-12-28). https://www.oregon.gov/owrd/programs/streamslakessanddams/surfacewater/SurfaceWaterData/Pages/DataProcessing.aspx: same day values have "little or no data quality review", are provisional and may change; users are asked to say so, and the readout does | No key; no rate guidance published; gauges send about hourly | Per station: at most hourly, 2 per hour ceiling, stale up to 12 h; a value older than 12 h is not used |
| USGS Water Data API, latest discharge (parameter 00060), 3 stations | `https://api.waterdata.usgs.gov/ogcapi/v1/collections/latest-continuous/items?...` (one call for all three) | No separate terms page found for the API (2026-12-28); USGS data are US government data, treated as public domain and credited to USGS. Latest values are provisional | Works without a key within an unpublished hourly limit | At most every 30 min, 2 per hour ceiling, stale up to 12 h |
| USDA NRCS SNOTEL, AWDB REST service, daily mean air temperature | as the SNOTEL row, with `elements=TAVG&duration=DAILY` from 1 October to yesterday (one call for all nine stations) | as the SNOTEL row | as the SNOTEL row | At most every 6 h, 1 per hour ceiling, stale up to 96 h; a record that ends more than 5 days ago is not used |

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
cloud deck, rain streaks and snow flakes, the lean of the curtains. The clouds
and the fog drift with the measured wind, at its real speed.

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

## Snow on the ground

Model output, not an observation: SNODAS is the NOHRSC snow model run on a
1 km grid with station, satellite and airborne data assimilated. The scene
uses its snow depth over the box (175 x 91 cells of 30 arc seconds, about
0.66 km east-west by 0.93 km north-south), sent in the snapshot as one byte
per cell (10 mm steps, 2.54 m and deeper in the top step, 255 where the
model has no value). The browser turns depth into cover with our own
terrain: within a model cell more snow higher up and less lower down, more on
north faces, none on steep rock, patchy where it is thin (cover starts at
about 25 mm), half hidden under the forest canopy. The readout says
"snow: NOAA SNODAS model, <day>".

When SNODAS is missing (not yet posted, an NSIDC outage, a bad file) the
nine SNOTEL stations in the box give a fit of depth against elevation
(least squares, at least 4 stations, depth must grow with height); the
readout says "snow: 9 NRCS SNOTEL stations (provisional), fitted to
elevation". The stations sit between 997 and 1731 m and mostly west of the
crest, and height alone knows nothing of the rain shadow, so the browser
thins the fit east of 121.72 W, to half at 14 km and a tenth at 30 km. That
curve comes from one day (2026-12-26), where it cuts the mean difference from
SNODAS over the box from 262 to 109 mm.
With both missing the fixed line at 2.25 km is drawn and the readout says
nothing about snow. When both are present the snapshot carries a check: the
median of SNODAS minus SNOTEL depth at the station cells.

Credit lines (in the snapshot): "Snow depth: NOAA NWS NOHRSC SNODAS via
NSIDC (doi:10.7265/N5TB14TC). Model output, not an observation." and "Snow
depth: USDA NRCS SNOTEL stations, provisional data, fitted to elevation."

Egress: one SNODAS walk per day (about 4 MB in 6 requests), one SNOTEL
answer per hour (about 5 KB), only while visitors come. `WEATHER_SNOW=off`
turns both off.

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
## Northern lights

Seen from Bend only in strong storms, so nearly always the scene draws
nothing. `WEATHER_AURORA=off` turns the sources off. Two rules must both hold:

1. Kp for the current three hour window is 6.67 (7-) or more. NOAA's space
   weather scales give G3 (Kp 7) as "aurora has been seen as low as Illinois
   and Oregon (typically 50 deg geomagnetic lat.)"
   (https://www.swpc.noaa.gov/noaa-scales-explanation). Bend is at about 50.
2. OVATION gives at least 10 percent somewhere from 44 to 53 N between 136 W
   and 107 W. SWPC says the aurora "can be observed from as much as a 1000 km
   away when the aurora is bright and if conditions are right"
   (https://www.swpc.noaa.gov/products/aurora-30-minute-forecast); 1000 km
   north of Bend is about 53 N. The 10 percent floor is ours (quiet nights
   have 0 or 1 there).

A look, not a measurement: the brightness (a quarter at 10 percent, full at
60), the colours, the soft arc and its rays. From geometry: the height of the
glow above the horizon (green light at 120 km, red at 250 km, over the
southernmost latitude that reaches 10 percent, on a round earth, held between
2 and 14 degrees so it stays low), and the arc centred on geomagnetic north (10.7 degrees east
of true north from Bend, IGRF-14 pole). The glow is washed out by twilight
(nothing with the sun above -8 degrees, full below -14), a high bright moon,
cloud cover and smoke, and is off on the lowest quality tier (a recorded storm is
not, it only gets fewer curtains) and whenever
there is no live weather (the cloud would be unknown).

Credit line (in the snapshot): "Northern lights: NOAA Space Weather
Prediction Center planetary K index and OVATION aurora forecast (public
domain)."

Fixtures: `kp-20240511.json` holds the Kp values of 2024-05-10/11 from GFZ
Potsdam (https://kp.gfz.de, CC BY 4.0, read 2026-12-27) in SWPC's file shape.
`ovation-storm.json` is constructed, not recorded (SWPC keeps no old OVATION
grids), and `kp-quiet.json` is constructed too.

## River flow and lake ice

Rivers: 11 gauges stand on river lines the scene draws. The Oregon Water
Resources Department runs eight of them, so those come from the state; the
other three are the U.S. Geological Survey's. Each value is placed in its own
month's normal range: the 10th, 25th, 50th, 75th and 90th percentile of the
daily mean flows of 1996 to 2025, built by `dev/cmd/flownorm` into
`flow/norms.json` and never fetched at runtime. The class words are the ones
USGS WaterWatch uses. A river line is drawn wider or narrower by
(flow / median)^0.26, the at-a-station width exponent of Leopold and Maddock
(USGS Professional Paper 252, 1953), kept between 0.6 and 1.6. It is also a
little brighter or darker with the percentile; that part is a look, not a
measurement. Each stretch takes the nearest gauge on a river of the same name.
A river with no gauge keeps its plain look.

Lake ice is an ESTIMATE; nobody reports ice on these lakes. The daily mean air
temperature of the SNOTEL stations since 1 October is moved to 1500 m with the
standard atmosphere's 6.5 K per km, the median is taken (at least 3 stations a
day), and the browser moves it to each lake's own height, 2 C colder again
because the lakes lie in basins where cold air pools on calm nights. Before
ice forms the water gives up its summer heat: it starts at 12 C on 1 October
and moves toward the air by 0.15 m / depth a day (a heat exchange of about
7 W/m2 per degree), over the whole mean depth above 4 C and over the top 2 m
below it. The cooling past 0 C becomes ice. Ice grows by Stefan's equation,
2.4 cm per root freezing degree day (C), the top of the 1.7 to 2.4 that USACE
EM 1110-2-1612 gives for an average lake with snow, and thaws 0.35 cm per
degree day above freezing. A lake counts as frozen from 2 cm. Snow lies on the
ice where the snow field has 25 mm or more.

Mean depths (`flow/depths.go`, sent with the temperatures): the Atlas of
Oregon Lakes (Johnson and others, 1985) for 15 lakes, and 0.4 of the atlas's
maximum depth for 19 more; every other lake is taken as 4 m deep. Deep water
is why Waldo, Cultus and Paulina stay open while the shallow lakes around
them freeze.

The numbers were fitted to pictures: 386 Sentinel-2 L2A and 183 Landsat 8
and 9 Collection 2 Level-2 scenes (Microsoft Planetary Computer) from
November to May of 2023-24, 2024-25 and 2025-26 and from November and
December 2026, with the 84 lakes of 8 ha or more read inside their shores.
A lake-day counts when at most a tenth of it is under cloud (the scenes' own
cloud masks), 5,762 lake-days on 191 dates; a pixel is ice when it is bright
in green light (reflectance over 0.15) and snow-like (NDSI 0.4 or more).
Every third date (63) was held out of the fit. On those the estimate gets
88% of lake-days right (the model before this one: 74%), 87% from December
to May (70%). What is left: the ice comes about a week too early on some
high lakes in December, late spring ice-off on East Lake, and Paulina Lake,
which froze over in the cold February of 2025, stays open. The model knows
nothing about wind, springs, inflow or reservoir levels, so spring-fed water
(Clear Lake on the McKenzie, for one) can show ice it would not have.

On the recorded day (2026-12-26) it gives 80 frozen lakes of 117: the shallow
lakes from about 1300 m up and the reservoirs; Waldo, Cultus, Paulina, East
Lake, Suttle and the low reservoirs are open. The pictures of 14 December 2026
show ice on 35 of the 71 lakes they could see.

Readout: "river flow: Deschutes at Benham Falls 464 cfs, below normal (OWRD
and USGS, provisional)" and "lake ice: 80 of 117 lakes frozen (estimated from
air temperatures)". Credit lines (in the snapshot): "River flow: Oregon Water
Resources Department and U.S. Geological Survey gauges, provisional data." and
"Lake ice: a degree-day estimate from USDA NRCS SNOTEL daily air temperatures
(provisional), not an observation of the ice."

Any time but Now, the lowest quality tier, or missing data: plain rivers and
open lakes. Egress, only while visitors come: at most 8 OWRD answers an hour,
2 USGS answers an hour and 4 temperature answers a day. `WEATHER_FLOW=off` and
`WEATHER_ICE=off` turn them off.

Fixtures: `water-open` is as recorded on 2026-12-26; `water-frozen` is the
same record with colder temperatures and higher flows, constructed.

## Active fires

Each FIRMS row is one satellite pixel that was hot when the satellite passed:
375 m (VIIRS) or 1 km (MODIS) at nadir, larger toward the edge of the swath
(the `scan` and `track` columns), with its fire radiative power in MW (`frp`).
The flames are far smaller than the pixel and their place in it is unknown.
The scene scatters 30 m patches of fire over a disc with the pixel's area, as
many as the power accounts for: flames near 1000 K give off about 57 kW per
square metre, and a patch holds a front about 3 m deep (our assumption), so a
16 MW detection lights 3 of the 156 patches in its pixel. The ground in the
disc is drawn darker. At night the patches shine; in daylight they are glints.
Rows FIRMS classes as low confidence (VIIRS "low", MODIS below 30) are
dropped. The near real time files have no type column, so a hot industrial
source would show too. Cloud and thick smoke hide fires from the satellites,
and polar satellites pass only a few times a day, so "no detections" is not
"no fire"; the scene then says nothing. The readout says how many detections
and how old the newest one is. Data older than 24 hours is not drawn.
`WEATHER_FIRES=off` turns the source off.

Also checked, not used: NOAA HMS fire points (keyless, same host as the smoke
file, but no pixel size per detection and it mixes in 2 km GOES pixels) and
NIFC WFIGS incidents and perimeters (mapped outlines and reports, not
satellite detections).

The recorded fixtures are rows over the box from the FIRMS country archive
(`/data/country/viirs-snpp/2024/viirs-snpp_2024_United_States.csv` and
`/data/country/modis/2024/modis_2024_United_States.csv`, no login, fetched
2026-12-27), 2024-09-09 22:00 to 2024-09-10 22:00 UTC.

Credit line (in the snapshot): "Fires: NASA FIRMS active fire detections
(VIIRS 375 m, MODIS 1 km), near real time satellite data."

Egress: at most 8 calls an hour while visitors come, mostly 304s; a quiet
winter day is about 0.3 MB for the four files, a fire season day a few MB.

## Where the clouds are (GOES-18)

Source: GOES-18 (GOES-West) ABI band 13 (10.3 um infrared) imagery served by
NASA's Global Imagery Browse Services (GIBS), `gibs.earthdata.nasa.gov`. No
key, login or account.

Terms (https://nasa-gibs.github.io/gibs-api-docs/, "Data Use Guidance and
Acknowledgements", read 2026-12-27): "NASA promotes full and open sharing of
data." Users are asked to add: "We acknowledge the use of imagery provided by
services from NASA's Global Imagery Browse Services (GIBS), part of NASA's
Earth Science Data and Information System (ESDIS)." The snapshot credit
carries it with the NOAA GOES-18 attribution. No request limit is stated
there.

One call, demand driven, through `src/upstream`:

| Source | Request | Size | Floor | Ceiling |
| --- | --- | --- | --- | --- |
| `goes-image` | WMS GetMap of the box, 73 x 38 PNG, for now less 40 minutes rounded down to 10 | about 5 KB | 10 min | 7 an hour |

The time listing GIBS offers is not used: on 2026-12-27 it named a time whose
image was still blank, and it is cached for 30 minutes. A blank image is
refused and the stored one stays.

At most about 0.8 MB a day. The image shown is 40 to about 60 minutes old
and is not used after 75. Switch:
`WEATHER_GOES=off`.

Seen from above, a deck whose base a station measured and whose place the
satellite sees is drawn solid, with lit tops. The billows are a look: the
satellite says where the cloud is, not its shape. A deck known only from a
station stays see-through from above, and one known only from the forecast or
an estimated height is not drawn from above at all.

What the server does: GIBS colours the image by brightness temperature
(colormap `Clean_Longwave_Infrared_Window_Band` v1.3); the colour is turned
back into degrees C (about 1 C). Air temperature at sea level comes from the
median of the stations (lapse 6.5 K/km), and the ground height of each pixel
from `goes/elev.bin` (made by `dev/cmd/goeselev` from the site's terrain
grid). A pixel 8 K colder than the ground expected under it starts to count as
cloud, 24 K colder is full cover. Those two numbers are our choice and are not
validated against a labelled cloud mask.

Height: a station's reported ceiling when one has a layer of at least
scattered cloud. Otherwise the height at which the standard atmosphere is as
cold as the median cloudy pixel, at least 12,000 ft above ground when
automated stations report nothing below. The readout says "estimated", and the
sheet is then not drawn from above.

Limits: infrared cannot see low cloud or fog about as warm as the ground. If a
station reports such a layer and the pixels around it show under half of it,
the image is not used and the station sheet stays. Low cloud away from all
stations can be missed. Thin high cloud reads warmer than it is, so its
estimated height is low. Tops colder than -70 C are not told apart.

Not chosen for this sheet: the ABI L2 Clear Sky Mask on AWS (`noaa-goes18`, ACMC) is a better
cloud mask (many bands, handles low cloud at night) but is NetCDF4/HDF5, which
needs a reader we do not have. NESDIS STAR sector JPGs are in satellite
projection with drawn borders and about 740 KB each.

## The clouds as volumes (GOES-18 raw products, GFS)

Sources, both NOAA Open Data Dissemination buckets, read without a key:

- `noaa-goes18`: ABI level 2, the 48 states, every 5 minutes: cloud mask, top
  height, phase, optical depth, and the images of band 2 (0.64 um) and band 13
  (10.3 um).
- `noaa-gfs-bdp-pds`: the GFS forecast at 1 degree: wind, temperature, humidity
  and height by pressure level.

Terms (license field of both datasets in the Registry of Open Data on AWS, read
2026-12-28): "NOAA data disseminated through NODD are open to the public and can
be used as desired." NOAA asks for attribution, allows no hint of endorsement,
and changed data may not be called original NOAA data. What the page shows is
worked out from NOAA data, and the readout says so.

Demand driven, through `src/upstream`, by byte range: only the window around
Bend is read, 2.5 MB for a scan and 5 MB for a forecast step (every 3 hours).
With somebody on the page all day that is about 0.8 GB a day. Switch:
`WEATHER_CLOUDS=off`; the page then keeps the sheet.

What the server does (`src/weather/clouds`): two layers on a grid of 128 x 128
cells, finest over Bend. Measured: where cloud is, its top, its depth, and the
base over an airport that reports one. Worked out: the base elsewhere (from the
depth, or hanging from the cloud above where a layer thins out), the second
layer under a thin one, the wind that carries it. High clouds are moved back to
where they stand (the satellite looks 53 degrees off vertical). Filled in by the
page: all detail finer than 2 km, and the sky between two scans.

Limits: the top of thin cloud is off by a kilometre or two, so it is levelled
into one sheet. At night there is no optical depth: it is worked out from
the infrared, and opaque cloud gets 16. Cloud under a thick deck is not seen
unless an airport reports it; in the dark such a deck is taken to go on for some
90 km under high cloud, since nothing says where it ends. An airport's "CLR"
only means nothing below 12,000 ft.

## Recorded days

`public/terrain/moments/` holds a few past days for the time control, built by
`dev/cmd/moments` and committed. Nothing is fetched at runtime. From `blog/`:

    go run ./dev/cmd/moments -fetch dev/cmd/moments/raw && go run ./dev/cmd/moments

The first half reads the archives once, one request at a time with a pause and
a plain User-Agent, checks each answer with the live parsers and keeps only
the box and the hours needed (`dev/cmd/moments/raw/`, under 200 KB). A file
that is there is not asked for again; one that cannot be had is named and left
out, and a later run asks for it again. A host that does not answer twice is
not asked again in that run. The second half works offline and
gives the same bytes every time.

| Day | Hours (Bend) | In the repo already |
| --- | --- | --- |
| Northern lights, 2024-05-10 | 6 PM to 6 AM, opens 11:45 PM | Kp (`kp-20240511.json`) |
| Wildfires, 2024-09-10 | 3 PM to 3 PM, opens 10:10 PM, after the pass of 10:02 PM, when the airport reported 10 miles and clouds well above the view | FIRMS rows (`firms-*-20240910.csv`) |
| Valley fog, 2026-12-20 | the whole day; opens 10:56 AM. Without the station archive it is that one moment, with no slider | three stations and five SNOTEL sites (`inversion-20261220.json`) |

| Archive | What for | URL |
| --- | --- | --- |
| Iowa Environmental Mesonet, ASOS and AWOS reports of BDN, RDM, 6K5 and S39 | temperature, wind, visibility, clouds, present weather | `https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?station=<id>&data=...&tz=Etc%2FUTC&format=onlycomma&missing=M` (no key; its terms page has not been read yet) |
| NOAA NCEI, GHCN hourly (GHCNh), the same airports, one file per station and year | the second source for the airport reports, read for an airport and day that has no Mesonet file. Where both are there they agree on temperature, wind and sight to the rounding. Files saved before the sky columns were kept say nothing of clouds | `https://www.ncei.noaa.gov/oa/global-historical-climatology-network/hourly/access/by-year/<year>/psv/GHCNh_<id>_<year>.psv` (no key; the id comes from the network's station list, by position) |
| NOAA Aviation Weather Center | the airport reports of a day not long ago (2026-12-20); saved, not read by the build yet | `https://aviationweather.gov/api/data/metar?ids=...&format=json&hours=...&date=...` (no key) |
| NOAA HMS smoke, NOAA SNODAS, USDA NRCS SNOTEL, OWRD | smoke, snow, mountain temperature, rivers | the URLs in the table at the top, with the day's dates |

Rules:

- A frame is `Build`'s snapshot of the records that stand at its time, and
  stands until the next frame. A mountain temperature and a gauge
  value count for an hour, an airport report for two (as long as the live scene
  lets it speak for the valley, and always with its own time beside it), and
  then end, with nothing in their place.
- From NOAA's files a value marked suspect or wrong is left out, and so is a
  report without sight or weather, when the sensor was out. A fog report with
  sight over a kilometre keeps the fog and loses the sight: the archive has
  6.4 km (4 miles) for some reports of 1/4 mile, as at Bend on 2026-12-20 at
  10:55 AM, where the report itself is on record.
- Smoke counts during the hours of the satellite images it was drawn from and
  one hour more. At night there is none: unknown, not clean air.
- A fire detection counts from its satellite pass on, for 24 hours. What burned
  before the first pass in the record is unknown. Low-confidence detections are
  dropped, and one fire can be marked in several passes. Where inside its pixel
  a fire burned is unknown too: the scene draws points of fire along the edge of
  what was marked in the 12 hours before (record.js), and its smoke is a
  drawing. Their size and glow were held against a Forest Service photo of the
  Flat Top Fire at night, taken miles away on 2024-09-14
  (https://inciweb.fs2c.usda.gov/incident-photos-gallery/ordef-flat-top-and-firestone-fires).
- The two nights are seen from real lookouts: the lights from the top of Pilot
  Butte in Bend, the fires from the top of Lava Butte south of town. On the fire
  day the view ends at the sight that Bend airport reported (5 percent of the
  contrast is left there, as stations measure it), so for most of the day the fires are not seen.
  Ten miles is as far as the station counts: then the usual haze is drawn, or
  under mapped smoke 30 miles of sight, which is assumed.
- Snow is one field a day: the SNODAS grid valid on the evening before, else
  the station fit. Without either the day says that snow is not on record and
  the scene keeps its fixed snow line, not that the ground was bare.
- No forecast grid, radar or satellite cloud picture: there is no archive of
  them here. The snow level that `Build` estimates is dropped.
- Never read: the constructed fixtures (`ovation-storm.json` and others). A test
  holds the list of files that may be read.

The northern lights are computed. Recorded is only Kp. NOAA SWPC
(https://www.spaceweather.gov/content/tips-viewing-aurora): on average the
oval's edge toward the equator is at 66 degrees magnetic latitude at Kp 0 and
moves about 2 degrees per Kp, to 48 at Kp 9. The edge is turned into a latitude
at Bend's longitude in a dipole field with the IGRF-14 pole (80.8 N 72.8 W) and
written as `edgeLat`; that night it was at 42 to 44 N, at or south of Bend,
throughout, so the scene draws the lights overhead (record.js): curtains on the
magnetic field (dip 66, 14 degrees east of north) from that edge to the north,
green near 110 km, red from 200 km up. Their rays, patches and movement are a
drawing. Their strength is what an eye has, not a camera: night vision is nearly
blind to red and to color, so most of it is a pale veil with a hint of pink or
green where it is brightest. An observer on Vancouver Island called it "a faint,
milky haze to our eyes" with colors now and then
(https://being-outdoors.ca/2024/05/29/vignette-in-awe-of-the-aurora-10-may-2024/),
one in Nevada saw "mostly grey and white". Watchers all over the world reported
red, pink and green, many by eye (Grandin et al. 2024,
https://gc.copernicus.org/articles/7/297/2024/); an observer at 47 N in
Washington saw them slow and over the whole sky, with rays running together
overhead, and in Oregon phones caught far more color than most eyes (Willamette
Week, The Oregonian). The probability north of it is our
own rule, a look: 10 percent at Kp 6.67 (the live threshold) rising in a
straight line to 60 at Kp 9, where the scene is at full brightness.

Each file has `facts`: per thing in the scene whether it is recorded, modelled
(SNODAS), computed (sun and moon, aurora, inversion, the station snow fit) or
unknown, with its source. The tool writes them from the files that are there.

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

## Valley inversions

Cold air trapped in the Deschutes basin. Valley: the four NWS stations
(median temperature and elevation, at least two, at most 2 h old). Aloft:
hourly air temperature at Mckenzie, Hogg Pass, Ochoco Meadows, Irish Taylor
and Three Creeks Meadow SNOTEL (1,454 to 1,731 m, at most 3 h old, and not
served stale). api.weather.gov lists only airport stations near Bend, and the
nearest radiosondes (Salem, Medford, Boise) are outside the basin.

An inversion needs at least two high sites, and at least half of those
reporting, 2.0 C or more warmer than the valley. On 2026-11-01 to 12-28 that
held in about 2 % of hours. Strength is the median of those differences; the
lapse rate is -dT/dz from the valley to each warm site.

Estimated, not measured: the top of the cold air. It is somewhere between the
valley floor and the lowest warm site; the snapshot takes the middle (about
1,200 to 1,350 m). Surface stations on slopes also differ from the free air,
and SNOTEL temperatures are provisional.

Fog or haze: fog when a station sees under 1 km or reports fog, or the median
relative humidity (Magnus formula, Alduchov and Eskridge 1996) is 95 % or
more and no station sees 5 km or more; otherwise haze, thicker with humidity.
The layer's thickness follows the visibility the valley stations measure
(Koschmieder: extinction = 3.912 / visibility; the lowest one in fog, the
median otherwise). They report nothing beyond 10 miles, so a clear cold pool
is drawn at most as thick as 10 miles of visibility allows, and the readout
says "cold air", not haze. The billows on the fog are a look, not data. West of
121.75 W (the crest) nothing is drawn.

Switches: `WEATHER_INVERSION=off` on the server (no TOBS in the call, nothing
in the snapshot; `WEATHER_SNOW=off` has the same effect), or
`data-world-inversion="0"` on the hero in the page. The lowest quality tier
has no layer and uses the scene's valley fog term, whose top is fixed.
