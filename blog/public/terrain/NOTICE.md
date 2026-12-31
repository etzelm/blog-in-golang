# Terrain data notice

Attribution line: Terrain: USGS 3DEP 1 and 1/3 arc-second DEMs. Names: USGS GNIS. Public domain.

Stars attribution line: Stars: Yale Bright Star Catalogue, 5th revised ed. (Hoffleit and Warren, 1991), via NASA HEASARC table BSC5P (CDS V/50).

Milky Way attribution line: Milky Way: ESO/S. Brunier (CC BY 4.0), modified.

Planets attribution line: Planets: JPL Solar System Dynamics, Keplerian elements for approximate positions (Standish and Williams).

Ground colour attribution line: Contains modified Copernicus Sentinel data 2025-2026; Oregon Statewide Imagery Program 2024 (State of Oregon); LANDFIRE 2024.

Trees attribution line: Trees measured from lidar by the Oregon Lidar Consortium (DOGAMI) and the USDA Forest Service, via NOAA Digital Coast, and from 2024 imagery of the State of Oregon.

Buildings and river banks attribution line: © OpenStreetMap contributors, Microsoft, Overture Maps Foundation (ODbL 1.0).

Water attribution line: Lakes and rivers: USGS National Hydrography Dataset (NHD). Public domain.

Night lights attribution line: Night lights: VIIRS Day/Night Band monthly composites by the Earth Observation Group (Payne Institute, Colorado School of Mines) from NOAA NCEI data, via World Bank Light Every Night. CC BY 4.0.

Recorded days attribution line: Recorded days (moments/): Kp from GFZ Potsdam (CC BY 4.0); NASA FIRMS; airport reports from the Iowa Environmental Mesonet; USDA NRCS SNOTEL; and, for the days whose archive files are committed, NOAA HMS, NOAA SNODAS via NSIDC and the Oregon Water Resources Department. Sources and rules: `blog/src/weather/DATA-SOURCES.md`, "Recorded days".

## Sources

| Data | Name and URL | Last-Modified | SHA-256 |
| --- | --- | --- | --- |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n45w122: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n45w122/USGS_1_n45w122.tif | 2026-02-02 | 36218c3232cd0c7526d794023ac64937f37458dbea350b02756d31d0efe36345 |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n44w122: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n44w122/USGS_1_n44w122.tif | 2026-10-30 | b2e0ab2c0b40cf24a193559b97021ba9ed059e2d7a631ed9e0cb2ad917ca83fe |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n45w123: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n45w123/USGS_1_n45w123.tif | 2026-12-01 | fba6063e2b7a11a171e7000c6acc9b29d5e4d9f388331327dcb3e2d7d66a4f5c |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n44w123: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n44w123/USGS_1_n44w123.tif | 2026-12-01 | 73d194e2392bee2567b76b20dfc0e887a91ab152d17e2873f117f89d38b72462 |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n45w121: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n45w121/USGS_1_n45w121.tif | 2026-02-02 | 1699c4132815b3b71cc1a3eb27d3a1a1f7245d16da534db575d73e3f090fc321 |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n44w121: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n44w121/USGS_1_n44w121.tif | 2026-02-02 | 428c9dd2a1c2fa288ea1849fc12284674a27bcf72f2147621d48344110a2fb6b |
| Elevation | USGS 3D Elevation Program (3DEP) 1/3 arc-second DEM, tile n45w122: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n45w122/USGS_13_n45w122.tif | 2026-02-02 | ebbad0eaf2beb5cde1b1b860bf9bd25f7c127d68ecb7e37463affe7746eed0ef |
| Elevation | USGS 3D Elevation Program (3DEP) 1/3 arc-second DEM, tile n44w122: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n44w122/USGS_13_n44w122.tif | 2026-10-30 | 7d6fe58c0cb90b938e7ae20c6588e94bba88bce19a5ac2a049a8857a893d912a |
| Names | USGS Geographic Names Information System (GNIS), Domestic Names, Oregon: https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_OR_Text.zip (file DomesticNames_OR.txt) | not recorded | see `source.namesSha256` in peaks.json |

Downloaded on 2026-12-26. Horizontal datum NAD83, elevations in metres (NAVD88).
Pixel size: 1 arc-second tiles 1/3600 degree (about 30 m north-south, 22 m
east-west at this latitude); 1/3 arc-second tiles 1/10800 degree (about 10 m
north-south, 7.4 m east-west). Both are 3DEP bare-earth products. The metadata
of the 1/3 arc-second tiles carries the same use constraint quoted below.

## Licence

These are works of the United States Government and are in the public domain
in the United States. The metadata of the elevation tiles (field useconst)
asks for the following, quoted from USGS_1_n45w122.xml:

> There is no guarantee or warranty concerning the accuracy of the data.  Users should be aware that temporal changes may have occurred since these data were collected and that some parts of these data may no longer represent actual surface conditions.  Users should not use these data for critical applications without a full awareness of their limitations.  Acknowledgement of the originating agencies would be appreciated in products derived from these data.  Any user who modifies the data is obligated to describe the types of modifications they perform.  User specifically agrees not to misrepresent the data, nor to imply that changes made were approved or endorsed by the USGS.  Please refer to https://www.usgs.gov/privacy.html for the USGS disclaimer.

In short: the originating agency is the U.S. Geological Survey, and the
modifications made here are listed below. The data are not endorsed by the USGS
and the changes are not approved by it.

## Modifications

* Cropped to the box 43.90 to 44.24 N and 121.99 to 121.25 W (two tiles joined).
* Reprojected to a local equirectangular plane about 121.62 W, 44.07 N (the
  centre of the box above; sphere radius 6371008.8 m), with square cells. All
  grids share this centre.
* Resampled to 150 m and 300 m cells by taking the mean of the source pixels in
  each cell.
* Four more grids from all six tiles, mean of the source pixels per cell:
  terrain-wide.bin and terrain-wide-small.bin (122.40 to 120.95 W, 43.70 to
  44.45 N, 250 m and 500 m cells) and terrain-core.bin and
  terrain-core-small.bin (121.92 to 121.58 W, 43.93 to 44.21 N, 75 m and 150 m
  cells). The four tiles n45w123, n44w123, n45w121 and n44w121 are used only by
  these grids; peaks, skyline and contours use the first two tiles.
* Quantised to 1 m steps and stored as 16 bit residuals (format TRN1).
* Peak elevations in peaks.json are the highest 1/3 arc-second source pixel
  within 250 m of the GNIS point (a DEM summit, not a surveyed elevation), so
  they differ from published values by a few metres (they were taken from the 1
  arc-second tiles before). The GNIS positions are kept in gnisLat and gnisLon;
  lat, lon, x and y are the position of that highest pixel. The elevation of
  Bend is a bilinear sample of the 1/3 arc-second DEM at the GNIS point.
* The skyline is computed from the 1/3 arc-second source pixels with a
  curvature and refraction correction (coefficient 0.13), rays every 10 m. It
  differs from the 1 arc-second skyline by at most 0.07 degrees. The contour
  lines are computed from the 150 m grid (1 arc-second tiles) and simplified.
* terrain-core-fine.bin: the core extent (121.92 to 121.58 W, 43.93 to 44.21 N)
  at 30 m cells from the two 1/3 arc-second tiles, mean of the source pixels per
  cell, 1 m steps, format TRN1, same projection centre as the other grids.
* detail/terrain-detail-t3.jpg and detail/terrain-detail-t2.jpg: texture maps
  over the exact extent of terrain-core.bin (the outer vertices of its 75 m
  mesh, 27150 m by 31125 m), 12.5 m and 25 m texels, computed from bilinear
  samples of the 1/3 arc-second DEM at those texel centres. Red and green are
  the slope that the fine surface has beyond the slope of the 75 m mesh (east
  and north, range plus or minus 0.6, 8 bits), blue is a cosine weighted sky
  view from the horizon within 1.5 km (16 directions), all with heights scaled
  1.25 times. JPEG 4:4:4, lossy: the root mean square error is about 1.8
  degrees of surface normal for t3 and 2.9 for t2 (see detail.json for the encoding). They are derived data and
  do not show surveyed values.
* Where forest covers the ground (NLCD 2024 and LANDFIRE classes) both maps are smoothed over
  about 40 m: crowns hide what is finer.
* detail/terrain-detail-t3-next.avif and detail/terrain-detail-t2-next.avif: the same maps
  saved as AVIF 4:4:4 in smaller files, tried first, with about the error of the JPEGs (1.8 and
  3.0 degrees of surface normal). The JPEGs are for browsers that cannot read them.
* terrain-town.bin: the ground round Bend at 75 m cells, mean of the source pixels of the 1/3
  arc-second tiles, format TRN1, the same projection.

## Resolution of each asset

| Asset | Source tiles | Horizontal | Vertical |
| --- | --- | --- | --- |
| terrain-main.bin, terrain-small.bin | 1 arc-second | 150 m, 300 m cells (mean) | 1 m steps |
| terrain-wide.bin, terrain-wide-small.bin | 1 arc-second | 250 m, 500 m cells | 1 m steps |
| terrain-core.bin, terrain-core-small.bin | 1 arc-second | 75 m, 150 m cells | 1 m steps |
| terrain-core-fine.bin | 1/3 arc-second | 30 m cells | 1 m steps |
| detail/terrain-detail-t3.jpg | 1/3 arc-second | 12.5 m texels | slopes in 0.005 steps, sky view 1/255 |
| detail/terrain-detail-t2.jpg | 1/3 arc-second | 25 m texels | the same |
| peaks.json | 1/3 arc-second | highest pixel (about 10 m) near the GNIS point | 0.1 m (DEM values) |
| skyline.json, skyline.svg | 1/3 arc-second | 0.1 degree azimuth, 10 m rays | 0.01 degree |
| contours.svg | 1 arc-second | 150 m grid | 100 m interval |

Vertical scale: heights are true in every file; the page draws them 1.25 times
higher (vertical exaggeration 1.25x) and the detail textures are baked at that
scale, so a different scale needs new textures.
* The home page draws the terrain with heights scaled 1.25 times (vertical
  exaggeration 1.25x); horizontal distances are true. The footer skyline
  motif is a separate stylised profile drawn with heights scaled 4 times.

## Stars (stars.bin)

| Data | Name and URL | Fetched | SHA-256 |
| --- | --- | --- | --- |
| Star positions and magnitudes | Yale Bright Star Catalogue, 5th revised edition, preliminary version (Hoffleit and Warren, 1991; CDS catalogue V/50), as the NASA HEASARC table BSC5P: https://heasarc.gsfc.nasa.gov/FTP/heasarc/dbase/tdat_files/heasarc_bsc5p.tdat.gz (table page: https://heasarc.gsfc.nasa.gov/W3Browse/star-catalog/bsc5p.html; Last-Modified 2022-02-04) | 2026-12-26 | gz file 122628cde2d8bedf7e16ddf5f888167ac58c04b5592d6155408ce297f3073931; unpacked heasarc_bsc5p.tdat e2b2f8e9d615426f9478f88061235976143d49d8b25c6c15df3f3661c7095b53 |

The CDS copies (cdsarc.cds.unistra.fr ftp paths) answered 404 from the build host on
2026-12-26, so the HEASARC copy of the same catalogue was used. The HYG database is
not used (its licence is share-alike).

Licence and terms, honestly stated. The HEASARC page for BSC5P (the source's own page)
says it provides the catalogue "solely for the purposes of scientific research", does not
own the copyright and cannot clarify terms of use beyond that, and that Yale University
Observatory and the authors may still hold rights in the 5th edition. It names no licence.
What this page ships is the catalogue's factual content (J2000 position, V magnitude and
B-V colour of about 4100 stars, quantised), not the catalogue's text, notes or layout. If
the owner wants a clearer position, the way to get one is to ask CDS or the Yale Observatory;
this notice records the attribution and the uncertainty rather than hiding it.

Modifications and build (blog/dev/cmd/stars, `go run ./dev/cmd/stars -src
heasarc_bsc5p.tdat.gz -out public/terrain/stars.bin -mag 5.8`):

* Kept the 4103 stars with V magnitude 5.8 or brighter (the catalogue lists 9096 stars with a
  position and a V magnitude; the 14 non-stellar entries HR 92, 95, 182, 1057, 1841, 2472,
  2496, 3515, 3671, 6309, 6515, 7189, 7539 and 8296 are dropped).
* Stored J2000 right ascension (16 bit), declination (16 bit), V magnitude (steps of 0.04)
  and B-V colour (steps of 0.01), brightest first: 6 bytes a star, 24626 bytes in all
  (about 24.3 kB gzipped). Format STR1, described in blog/dev/terrain/stars.go.
* Positions stay at J2000. The browser precesses them to the date shown (IAU 1976
  angles) and turns them with the local sidereal time of Bend. Proper motion, nutation,
  aberration and refraction are not applied; checked against the US Naval Observatory
  celestial navigation service, the altitudes and azimuths agree within 0.03 degrees.
* Mercury, Venus, Mars, Jupiter and Saturn are drawn with the stars (see Planets below).
  The Moon is a true-size disc (see The Moon below). The Sun is drawn by the same code as
  before, and the sky shows no meteors and no star that is not in the catalogue (the Milky
  Way is a separate layer, below).

The stills in stills/ (the page for visitors without WebGL, JavaScript or with reduced
motion) show the real sky and light over Bend, Oregon, on 27 December 2026: the dark ones at
9:00 PM PST (2026-12-28 05:00 UTC), the light ones at 10:30 AM PST. They are drawn by the
same assets and code as the live page at its best quality, without live weather or snow data
(blog/dev/terrain-demo/world-snap.js, web/scripts/terrain-snapshot.mjs). In the dark ones the
Moon is 5.4 degrees below the horizon, so none shows it. All 28, and hero-wide-dark.webp,
were rendered again on 2026-12-28, and on 2026-12-30 with the measured trees and buildings.

## Milky Way (milkyway.bin)

| Data | Name and URL | Fetched | SHA-256 |
| --- | --- | --- | --- |
| All-sky photograph | ESO, "The Milky Way panorama", image eso0932a: https://www.eso.org/public/images/eso0932a/ (large JPEG https://cdn.eso.org/images/large/eso0932a.jpg, 6000x3000, 8228817 bytes, Last-Modified 2024-03-02) | 2026-12-27 | 60400c92c54b7c1bd12299c69e83b16e5b6256e7dabacc478c021758ecd28179 |

Credit: **ESO/S. Brunier**. Licence: Creative Commons Attribution 4.0 International
(https://creativecommons.org/licenses/by/4.0/), as ESO applies it to the images on its
public website (https://www.eso.org/public/outreach/copyright/, read 2026-12-27). That page
asks for the credit to be clear and visible and for modifications to be stated: the credit
is in the page footer, and the changes are listed here. ESO and S. Brunier do not endorse
this site.

Not used: NASA SVS Deep Star Maps 2020 (its Milky Way layer is drawn from Gaia DR2, whose
data ESA distributes under CC BY-NC 3.0 IGO) and Axel Mellinger's panorama (all rights
reserved by its author).

Modifications and build (`go run ./dev/cmd/milkyway -src eso0932a.jpg -out
public/terrain/milkyway.bin`):

* Reduced to luminance on a 720 by 360 grid in galactic coordinates (half a degree a cell).
  Each cell is the median of the photograph under it, then a second median (2.5 degrees
  across away from the plane, 1.5 near it) takes out stars and planets, and one 3x3 smoothing
  pass takes out grain. The level of the sky more than 60 degrees from the plane is
  subtracted, and the 99.9th percentile is scaled to 255.
* The photograph is turned a little against true galactic coordinates: 19 bright stars
  and galaxies sat 1.5 to 4 degrees from their catalogue places, and one rotation of 3.8
  degrees (PanoramaRotation in blog/dev/terrain/milkyway.go) brings them within 0.5 (rms
  0.27). The map is sampled through that rotation.
* Stored as MWY2 (blog/dev/terrain/milkyway.go): 259208 bytes, 33 kB gzipped, SHA-256
  26a2400128bdb9f2ec36c4db52b4666335f19842e4200abfbd2333162d41d075.

How it is drawn (blog/public/js/terrain/milkyway.js): added to the sky by its own pass,
under the stars, at the place for Bend and the scene time (J2000 equatorial to galactic by
the Hipparcos matrix). Its brightness is not photometry: the photograph's tones are scaled
so the brightest star cloud adds 0.22 of full white and the Cassiopeia band about a fifth of
that. It appears only as the Sun goes from 12 to 18 degrees below the horizon, is washed out
by moonlight (a full Moon makes the sky about 33 times brighter, Krisciunas and Schaefer
1991; other phases by Allen's lunar phase law), cloud, smoke and, by
direction, the glow of the towns, and dims with airmass like the stars. Not on the lowest tier.

## Atmospheric extinction (computed, no data file)

Stars, planets and the Milky Way dim and redden toward the horizon
(blog/public/js/terrain/extinction.js). Airmass: Kasten and Young, Applied Optics 28, 4735
(1989). Coefficients for 1.1 km: D. W. E. Green, International Comet Quarterly 14, 55 (1992),
http://www.icq.eps.harvard.edu/ICQExtinct.html (read 2026-12-27): 0.20 magnitudes an airmass
at 510 nm; by colour 0.12 red, 0.16 green, 0.29 blue. Catalogue magnitudes are drawn as at the
zenith, so only the extra airmass counts. These are average clear-night values, not measured
for the night shown.

## Planets (computed, no data file)

| Data | Name and URL | Read | Licence |
| --- | --- | --- | --- |
| Orbital elements and method | JPL Solar System Dynamics, E. M. Standish and J. G. Williams, "Keplerian Elements for Approximate Positions of the Major Planets", Table 1 (1800 AD to 2050 AD): https://ssd.jpl.nasa.gov/planets/approx_pos.html | 2026-12-27 | no licence stated on the page; JPL works for NASA, and the elements are published constants. Credited here and in planets.js. |
| Magnitude formulas | Astronomical Almanac (1992) phase laws, as given in J. Meeus, Astronomical Algorithms, 2nd ed., ch. 41 | n/a | formulas, credited |
| Test values | JPL Horizons API (https://ssd.jpl.nasa.gov/api/horizons.api), geocentric astrometric RA/Dec and visual magnitude every 100 days 2020 to 2040, and the airless azimuth and elevation from Bend at 2026-12-27 12:00 UT; saved in web/test/terrain/fixtures/horizons/ | 2026-12-27 | test data only, never fetched by the page |

How it is used (blog/public/js/terrain/planets.js):

* The browser computes the five planets for the scene time from the 36 Table 1 numbers
  each, with the Earth-Moon barycentre for the Earth. No network request is made for them.
* Positions are J2000 equatorial, the frame of the star catalogue, and go through the
  same precession, sidereal time and latitude as the stars. No light time, aberration or
  nutation. Against the saved Horizons values the largest error is 0.012 degrees for
  Mercury, 0.015 for Venus, 0.033 for Mars, 0.082 for Jupiter and 0.123 for Saturn; the
  Bend azimuths and elevations agree within 0.07 degrees.
* Magnitudes are within 0.27 of Horizons (Mercury within 0.14 when its phase angle is
  under 120 degrees; near superior conjunction, when it is lost in the Sun, up to 1.0).
* Each planet is one point of light drawn by the star program with the star size and
  brightness curve for its magnitude, never a disc. That curve was linear down to
  magnitude -1.5 (Sirius, -1.46, is the brightest catalogue star); below that it now eases
  toward a cap of 1.5 times the Sirius point, so Venus is the largest point. A light tint
  comes from approximate published B-V colours (Mars 1.36 and Saturn 1.04 read warm, the
  others near white). The stars do not twinkle and neither do the planets.
* The Table 1 elements are valid until 2050. After that the errors grow slowly; Table 2 of
  the same page would be needed.

## The sky by day and in twilight (computed, no data file)

| Data | Name and URL | Read | Licence |
| --- | --- | --- | --- |
| Method | T. Nishita et al., "Display of the Earth taking into account atmospheric scattering", SIGGRAPH 1993; E. Bruneton and F. Neyret, "Precomputed Atmospheric Scattering", EGSR 2008; S. Hillaire, "A Scalable and Production Ready Sky and Atmosphere Rendering Technique", EGSR 2020 (light scattered more than once) | n/a | published methods, credited; our own code |
| Coefficients | Rayleigh optical depth: B. Bodhaine et al., "On Rayleigh optical depth calculations", J. Atmos. Oceanic Technol. 16, 1854 (1999), eq. 30. Ozone and solar spectrum values as tabulated in E. Bruneton's reference implementation (https://github.com/ebruneton/precomputed_atmospheric_scattering, atmosphere/demo/demo.cc, 2017), which cites ASTM G-173 for sunlight and the Bremen ozone cross-sections (Serdyuchenko et al. 2014) | 2026-12-28 | physical constants, credited (the code there is BSD 3-clause and is not used) |
| Colour | C. Wyman, P.-P. Sloan and P. Shirley, "Simple Analytic Approximations to the CIE XYZ Color Matching Functions", JCGT 2(2), 2013 | n/a | formulas, credited |

How it is used (blog/public/js/terrain/sky.js): the browser integrates sunlight scattered by
air and aerosol and absorbed by ozone at seven wavelengths, and turns the result into screen
colour. It draws the sky, the glow around the sun and the distance haze while the sun is above
12 degrees below the horizon. The aerosol amount (optical depth 0.02 at 550 nm) stands for a
clear day and is not measured. The overall brightness is a look: it follows the page's palette
by day and a hand-set curve in twilight, and is held back a little behind light text. Clouds
and smoke tint the result as before.

## The Moon (computed, no data file)

| Data | Name and URL | Read | Licence |
| --- | --- | --- | --- |
| Position and phase | Astronomical Almanac low-precision lunar series (about 0.3 degrees), already in astro.js | n/a | formulas, credited in astro.js |
| Test values | JPL Horizons API (https://ssd.jpl.nasa.gov/api/horizons.api): the Moon from Bend (44.0582 N, 121.3153 W, 1.1 km), airless apparent, at 7 moments in December 2026 (the USNO new, first quarter, full and last quarter times, two dates between them and 2026-12-28 05:00 UT): RA/Dec, azimuth and elevation, illuminated fraction, angular diameter, sub-solar position angle, PsAng and hour angle. Fetched once with a contact User-Agent; saved raw in web/test/terrain/fixtures/horizons/moon-bend.json | 2026-12-27 | test data only, never fetched by the page |

How it is drawn (blog/public/js/terrain/moon.js, shaders.js skyFS):

* A disc of the mean angular diameter, 0.518 degrees (the real size runs from about 0.49 to
  0.56). At the hero view (24 degree field of view) that is 19.1 device pixels wide at
  1440x900 and 38.3 at twice the pixel density; on a 390x844 phone (73 degrees) 5.1 CSS
  pixels, 15.4 device pixels at three times. It is never drawn under 2.5 device pixels and
  is antialiased over one pixel. No surface detail and no image.
* The phase comes from the geometry: a point on the disc is lit where the Moon's sphere
  faces the Sun's direction. Against Horizons the lit fraction is within 0.008 and the
  bright limb within 1.2 degrees, except at new and full moon, where its angle is barely
  defined (5.6 and 14 degrees off). The dark side has a trace of earthshine (1.2 percent).
* A small halo: half brightness at 0.5 degrees from the centre, under 1 percent of its peak
  past 2.1 degrees, scaled by the phase; smoke spreads it.
* Like the stars and planets it is hidden by the terrain and drawn behind the cloud deck;
  cloud cover and smoke dim it the way they dim the Sun. By day it stays visible but pale.
  It is part of the sky pass, so it is off only where that pass is off. A theme sky
  without a real time has no Moon.
* The moonlight on the terrain and the lakes is unchanged.

## Lakes and rivers (water.bin)

| Data | Name and URL | Fetched | SHA-256 |
| --- | --- | --- | --- |
| Lakes and reservoirs | USGS National Hydrography Dataset, map service https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer, layer 12 (Waterbody, large scale): `where=FTYPE IN (390,436) AND AREASQKM>=0.05`, envelope 122.40 to 120.95 W, 43.70 to 44.45 N, `outSR=4326`, `maxAllowableOffset=0.00005`; 117 features, 267733 bytes | 2026-12-31 | 9ec63577b60193258f1276d61bb936732325ba573600659ce47a5372ae813bce |
| Rivers | same service, layer 6 (Flowline, large scale): `where=FTYPE IN (460,558) AND GNIS_NAME IN ('Deschutes River','Little Deschutes River','Tumalo Creek','Whychus Creek','Paulina Creek','Metolius River','McKenzie River')`, same envelope and settings; 508 features, 265333 bytes | 2026-12-31 | d70eb2e85b501816c33b01ae6628df5c18f1b1775fe1f534e9797892f9d0b645 |

The full query URLs are in blog/dev/terrain/water_fetch.go (WaterQueries). The answers were
pulled once with `go run ./dev/cmd/water -fetch <dir>` (User-Agent names this repository).
A first pass the same day asked for stream type 460 only and missed the wide stretches of the
Deschutes, Little Deschutes and Metolius, which NHD draws as areas with a type 558 centre
line; the second pass above adds type 558. Lakes came back identical both times. On
2026-12-31 both layers were pulled once more with `maxAllowableOffset=0.00005` (about 5 m
where it was about 20 m), because the coarser answer cut shores into long straight sides.
No other request was made.

Licence: USGS-authored data are in the public domain in the United States
(https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits, read
2026-12-27). Credit: U.S. Geological Survey. Not endorsed by the USGS.

Modifications and build (`go run ./dev/cmd/water -src <dir> -out public/terrain/water.bin`):

* Projected to the grids' local plane, cut to the wide grid (terrain-wide.bin), outlines
  simplified to about 20 m (Douglas-Peucker; the tolerance is halved where 20 m would make
  an outline cross itself). Islands of 2000 m2 or more are kept as holes.
* Lakes: 117 kept (100 named). The surface height is not taken from NHD (its ELEVATION field
  is empty for most lakes). It is the lowest cell of our own terrain grid inside the lake:
  the 30 m core grid (terrain-core-fine.bin) where it covers the whole lake (22 lakes), else
  the 250 m wide grid (90), else, for 5 lakes too small to hold a cell centre, the lowest
  bilinear sample along the outline. The 3DEP grids are hydro-flattened, so a lake's cells
  share one height. Checked against the nine lakes that do carry an NHD elevation: Waldo
  Lake 1651 m (NHD 5414 ft, 1650 m), Big Lake 1417 m (4644 ft, 1416 m), Clear Lake 921 m
  (3012 ft, 918 m), Lost Lake 1215 m (3980 ft, 1213 m), Smith Reservoir 794 m (2605 ft,
  794 m); the reservoirs Cougar, Blue River and Hills Creek read lower than their NHD
  value, as their levels vary. Wickiup Reservoir, Waldo Lake and Hills Creek Lake cross the
  south edge of the box and are cut there.
* Lakes are triangulated (ear clipping with the islands joined by bridges). Sparks Lake's
  outline crossed itself in the coarser answer of 2026-12-27 (4% overlap); in this one its
  triangles cover its area exactly.
* Rivers: the seven named rivers, without the stretches inside lakes, cut to the box and
  simplified to about 20 m: 344 lines, 2798 points. The browser drapes them on the finest
  terrain grid loaded.
* Stored as WTR1 (described in blog/dev/terrain/water.go EncodeWater): positions in 2 m
  steps, lake surfaces in whole metres, 47181 bytes (33496 gzipped), SHA-256
  a659dc681022219f105083c0ce6c6e65c8b24165839e92cd6d04db7171434e39. Derived data: the
  outlines are simplified and the heights are ours, not surveyed values.
* The stills in stills/ (dark and light, all 28 .avif files) were rendered again on
  2026-12-27 with the lakes and rivers drawn by the same asset and code
  (blog/dev/terrain-demo/world-snap.js); hero-wide-dark.webp was not changed.
  After the planets and the water were merged, experience-narrow-dark,
  experience-wide-dark and writing-wide-dark were rendered once more (2026-12-27) so they
  show both.
  All of them, hero-wide-dark.webp too, were rendered again on 2026-12-28 with the streets,
  haze, trees and snow, the dark ones also with the lights along the streets.

## Town lights and sky glow (lights.bin)

| Data | Name and URL | Fetched | SHA-256 of the saved cut |
| --- | --- | --- | --- |
| Night radiance, October 2022 | https://globalnightlight.s3.amazonaws.com/composites/npp_202210_ops/DNB_npp_20221001-20221031_global_ecm-slexcl_v10_ops.avg_rade9.tif | 2026-12-27 | 19e8fc42e13ec0258688b00336a4477fffb3a88d31cdf4104e941ff3b4e94925 |
| Night radiance, October 2023 | https://globalnightlight.s3.amazonaws.com/composites/npp_202310_ops/DNB_npp_20231001-20231031_global_ecm-slexcl_v10_ops.avg_rade9.tif | 2026-12-27 | ec047cf4b959556092f7094de02499fcd2ec6e03875bbc16212c8022d2119df7 |
| Night radiance, October 2024 | https://globalnightlight.s3.amazonaws.com/composites/npp_202410_ops/DNB_npp_20241001-20241031_global_ecmcfg_v10_ops.avg_rade9.tif | 2026-12-27 | d9f2bbc0868bb777c45f59bb86ddd14d599d71c6fce4a0e469737abe64847ccc |

Each file is a global GeoTIFF of about 4 GB. Only the header, the tags and the tiles over
43.55 to 44.75 N, 122.20 to 120.65 W were read, with HTTP range requests (373 x 289 cells of
15 arc-seconds). No login or key.

Licence and terms (read 2026-12-27):

* The producer of the composites, the Earth Observation Group, says its VIIRS Nighttime
  Lights data are available under Creative Commons Attribution 4.0
  (https://eogdata.mines.edu/products/vnl/). Credit: Earth Observation Group, Payne Institute
  for Public Policy.
* The open-data registry entry of the bucket
  (https://github.com/awslabs/open-data-registry, datasets/wb-light-every-night.yaml) gives
  the licence as "World Bank Open Database License (ODbL)" but links it to
  https://creativecommons.org/licenses/by/4.0/. The label and the link disagree; we follow
  the link, which matches the producer. The bucket's own STAC catalogue says "MIT".
* The underlying observations are NOAA's (NCEI).

Modifications and build (`go run ./dev/cmd/lights -fetch <dir>`, then
`go run ./dev/cmd/lights -src <dir> -out public/terrain/lights.bin`):

* Per pixel median of the three months. Radiance of 0.6 nW/cm2/sr or less is stored as dark
  (8146 cells are lit).
* One byte per cell on a log scale (format LGT1, blog/dev/terrain/lights.go EncodeLights):
  107845 bytes, 8031 gzipped, SHA-256
  dcc25687030deebd634ba71377f92e9b0c2c3f88c368e03108a6c6e982216c99.
* Radiance is turned into people by one factor (13.26 per nW/cm2/sr of a cell): the light
  within 9 km of Bend stands for its 2020 Census population, 99,178.
* Derived data, not endorsed by the Earth Observation Group, NOAA or the World Bank.

How it is drawn (blog/public/js/terrain/lights.js):

* Ground lights: small warm points, at most 8, 20 or 40 per cell by quality tier, only in
  cells of 1.5 nW/cm2/sr or more. Their places inside a cell are random (a fixed hash): the
  satellite does not resolve single lamps. Where streets are loaded (tiers 2 and 3) each
  light then moves to one nearby (at most about 0.3 km): lamp posts 45 m apart, the rest at
  the houses. Which light stands where is a drawing choice; how much light a place has is not. They come on as the sun sets (0 to 6 degrees below
  the horizon) and go off at dawn. They do not light the ground around them.
* Sky glow (tiers 2 and 3): Walker's law (M. F. Walker, PASP 89, 405, 1977): 45 degrees up
  toward a town of P people d km away the sky is brighter than natural by 0.01 P d^-2.5.
  Lit cells are gathered into blocks about 4 by 6 km. The law was measured outside towns and
  has no limit inside one, so d is held level under about 6 km. That gives the middle of Bend
  about 19.3 mag/arcsec2, the sky of a small city; our choice, not a measurement of Bend.
  The spread over azimuth and height and the colour are our own simple shapes, not part of
  the law and not measured. Stars there are lost by the change in naked-eye limiting
  magnitude (B. E. Schaefer, PASP 102, 212, 1990) from a natural 21.9 mag/arcsec2.
* Not modelled: cloud or snow reflecting the glow back, smoke and haze scattering it, and
  mountains shading it (the terrain only covers the sky behind it).

## Ground colour (ground.webp, ground-small.webp)

| Data | Name and URL | Fetched |
| --- | --- | --- |
| Surface reflectance | Copernicus Sentinel-2 level 2A, summer scenes of 2025 and 2026 and one clear scene of every month, from https://registry.opendata.aws/sentinel-2-l2a-cogs/ | 2026-12-28 to 30 |
| Aerial photographs | Oregon Statewide Imagery Program (OSIP) 2024, State of Oregon, https://imagery.oregonexplorer.info/ | 2026-12-28 |
| Vegetation types | LANDFIRE 2024 Existing Vegetation Type (USDA Forest Service and USGS), as committed in blog/dev/ground/landcover.bin with its sources in blog/dev/terrain/landcover_fetch.go | 2026-12-27 |

Licence: Sentinel data are free, full and open; the notice they ask for is the attribution line
above. LANDFIRE and NLCD are works of the United States Government. No picture of the State's
is on this site or in the repository: what is here is a mean colour for each cell of 25 m or more.
Nobody named here endorses this site.

What it holds (blog/dev/ground/groundcolor.py): for 25 m cells round Bend and 250 m beyond, the
colour of the open ground between the trees, the colour of all of it seen from above, and the
share under crowns. The photos give the detail, Sentinel-2 the level; the shading of slopes is
divided out. The months change only green open ground (fields, lawns), by what one clear scene of
each month shows around Bend (shaders.js MONTHS).

Drawing choices: the picture is shown about a third lighter than the ground is, as a camera set
for it would; edges of meadows are ragged by up to 12 m of noise; brush and tracks vary the tone
inside a cell; how the tree colour takes over from single trees with distance.

## Trees (forest.bin)

| Data | Name and URL | Fetched |
| --- | --- | --- |
| Laser scan, 2009 to 2011 | NOAA Digital Coast data sets 8397, 1452, 1454 and 1455 (Oregon Lidar Consortium, DOGAMI, and partners), with 8896 (2017, Pole Creek), as point clouds in https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/ | 2026-12-28 to 30 |
| What still stands, and the parts the scan leaves out | OSIP 2024 photographs, as above | 2026-12-28 |
| Fires and logging since the scan | US interagency fire perimeter history and USDA Forest Service timber harvest records (FACTS) | 2026-12-28 |
| Kinds | LANDFIRE 2024 Existing Vegetation Type | 2026-12-27 |

Licence: NOAA publishes the lidar on Digital Coast for anyone to use, and works of the United
States Government are in the public domain. Not endorsed by any of these agencies.

How it was made (blog/dev/ground): a 0.5 m map of heights above the ground from the laser
returns; treetops and crowns by the methods of lidR's lmf and silva2016 (compiled anew; checked
against lidR's own result on seven squares); roofs and poles taken out. A tree that the 2024
photos no longer show is dropped inside recorded burns and logging, elsewhere only where most of
its neighbours are gone too. Where the scan has no data, crowns read from the photos stand in:
their places are measured, the heights are estimates (off by 3 to 5 m on average), and the places
of trees inside a clump are drawn at random. Three kinds: ponderosa, juniper, other conifers.

The file keeps the tallest tree of every 80 m cell first, then of 40, 20, 10 and 5 m cells, and
the page asks only for what a view can show. A tree far away stands for its cell: it is drawn as
a group of up to seven, whose places inside the cell are a drawing choice. Heights are those of
the scan: growth since then is not added. A test against data the build never used found about
two thirds of the trees of 10 m and more that Forest Service plots count (just over half where
ponderosa rules), and tall trees within a metre or two of the plots' heights.

## Buildings and the Old Mill stacks (homes.bin)

| Data | Name and URL | Fetched |
| --- | --- | --- |
| Outlines | Overture Maps Foundation, buildings, release 2026-12-16.0: https://overturemaps.org/ (OpenStreetMap contributors and Microsoft) | 2026-12-28 |
| Wall and roof heights | the laser scan above | 2026-12-28 to 30 |
| Roof colours | OSIP 2024 photographs, as above | 2026-12-28 |

Licence: Open Database License 1.0 (https://opendatacommons.org/licenses/odbl/1-0/). homes.bin is
made from that database, so it is offered under the same licence.

Each building is one or more boxes with a flat or pitched roof in one of a few typical colours.
Heights come from the scan where it shows the building; for those built since, or outside it, from
the outline data, or a typical height for the size. The file holds no address, name, owner or lot
line, and the page points to no house. Walls, their colour and the lack of windows are drawing
choices. The three stacks of the Old Mill are measured in the scan: 61.3, 62.3 and 62 m.

## The banks of the Deschutes (river.bin)

The outline of the river through Bend and 60 small ponds: Overture Maps Foundation, base theme
(water), release 2026-12-16.0, from OpenStreetMap contributors. Open Database License 1.0, as is
river.bin. The river follows the ground of the terrain grid; a pond lies at its lowest shore.

## Streets (roads.bin)

| Data | Name and URL | Fetched | SHA-256 |
| --- | --- | --- | --- |
| Roads | USGS National Transportation Dataset for Oregon (published 2026-02-12), https://prd-tnm.s3.amazonaws.com/StagedProducts/Tran/Shape/TRAN_Oregon_State_Shape.zip, layers `Trans_RoadSegment_0` and `_1`; the roads come from the Census Bureau's TIGER/Line files | 2026-12-28 | 81bc66a9e90e30635b822dfcd489e5365494d3a288398270e78a4e0723fc3c21 |

Licence: USGS-authored data are in the public domain in the United States; the dataset's own
metadata lists no limits on access or use and asks for this credit: U.S. Geological Survey.
Not endorsed by the USGS or the Census Bureau. No key, login or form.

Modifications and build (`go run ./dev/cmd/roads -src <zip> -out public/terrain/roads.bin`):

* Highways (feature classes S1100 and S1200) over the whole map; local streets, ramps and
  service drives (S1400, S1630, S1640) only where they are as dense as in a neighbourhood:
  5 km of street or more to a square km, over 750 m squares. Tracks, trails, private roads and
  parking lots are left out.
* Projected to the grids' local plane, cut to the wide grid, pieces of one name joined, and
  simplified to 2.5 m. 6524 lines, 33629 points: 652 km of highway, 1758 km of street.
* Stored as RDS1 (blog/dev/terrain/roads.go EncodeRoads) in 2 m steps: 89484 bytes (71347
  gzipped), SHA-256 3e3be4842059a7a81af0fb04f2a6393bc6959aa7d2da02f8b769860a3af01847. Street
  names are not in the file.
* Road widths (15 m for a highway, 9.5 m for a street) and colours are rounded typical values.

## Snow on the ground (live data, and two recorded test files)

Live, not committed: snow depth from NOAA NWS NOHRSC SNODAS via NSIDC (data
set G02158, doi:10.7265/N5TB14TC), model output, public domain; and USDA
NRCS SNOTEL station depth, provisional, public domain. Terms and limits:
`blog/src/weather/DATA-SOURCES.md`.

Committed test fixtures in `blog/src/weather/fixtures/`:

| File | What it is | Source |
| --- | --- | --- |
| `snodas-1036-box-20261226.bin` | the SNODAS snow depth of 2026-12-26 05 UTC cut to the terrain box (175 x 91 cells, big-endian int16 mm, -1 = no data), read with range requests on 2026-12-27 | `https://noaadata.apps.nsidc.org/NOAA/G02158/masked/2026/12_Dec/SNODAS_20261226.tar`, member `us_ssmv11036tS__T0001TTNATS2026122605HP001.dat.gz` |
| `snotel-20261226.json` | the AWDB answer for the nine SNOTEL stations, hourly snow depth 2026-12-26 10:00 to 16:00 PST | `https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data` |

Modifications: the SNODAS grid is cut to the box and, in the snapshot,
rounded to 10 mm steps; the test states snow-deep, snow-thin and snow-none
scale it (shown as "Fixture", never as real data).
