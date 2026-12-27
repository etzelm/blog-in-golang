# Terrain data notice

Attribution line: Terrain: USGS 3DEP 1 arc-second DEM. Names: USGS GNIS. Public domain.

Stars attribution line: Stars: Yale Bright Star Catalogue, 5th revised ed. (Hoffleit and Warren, 1991), via NASA HEASARC table BSC5P (CDS V/50).

## Sources

| Data | Name and URL | Last-Modified | SHA-256 |
| --- | --- | --- | --- |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n45w122: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n45w122/USGS_1_n45w122.tif | 2026-02-02 | 36218c3232cd0c7526d794023ac64937f37458dbea350b02756d31d0efe36345 |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n44w122: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n44w122/USGS_1_n44w122.tif | 2026-10-30 | b2e0ab2c0b40cf24a193559b97021ba9ed059e2d7a631ed9e0cb2ad917ca83fe |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n45w123: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n45w123/USGS_1_n45w123.tif | 2026-12-01 | fba6063e2b7a11a171e7000c6acc9b29d5e4d9f388331327dcb3e2d7d66a4f5c |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n44w123: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n44w123/USGS_1_n44w123.tif | 2026-12-01 | 73d194e2392bee2567b76b20dfc0e887a91ab152d17e2873f117f89d38b72462 |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n45w121: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n45w121/USGS_1_n45w121.tif | 2026-02-02 | 1699c4132815b3b71cc1a3eb27d3a1a1f7245d16da534db575d73e3f090fc321 |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n44w121: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n44w121/USGS_1_n44w121.tif | 2026-02-02 | 428c9dd2a1c2fa288ea1849fc12284674a27bcf72f2147621d48344110a2fb6b |
| Names | USGS Geographic Names Information System (GNIS), Domestic Names, Oregon: https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_OR_Text.zip (file DomesticNames_OR.txt) | not recorded | see `source.namesSha256` in peaks.json |

Downloaded on 2026-12-26. Horizontal datum NAD83, elevations in metres (NAVD88).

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
* Quantised to 1 m steps and stored as 16 bit deltas (format TRN1).
* Peak elevations are the highest source pixel within 250 m of the GNIS point,
  not surveyed summit elevations, so they differ from published values. The
  elevation of Bend is a bilinear sample of the DEM at the GNIS point.
* The skyline is computed from the source pixels with a curvature and
  refraction correction (coefficient 0.13). The contour lines are computed from
  the 150 m grid and simplified.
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
* Planets are not shown. The Moon and the Sun are drawn by the same code as before, and
  the sky shows no meteors, no Milky Way and no star that is not in the catalogue.

The dark stills in stills/ (the page for visitors without WebGL, JavaScript or with reduced
motion) show the real star sky over Bend, Oregon, on 27 December 2026 at 9:00 PM PST
(2026-12-28 05:00 UTC), drawn by the same catalogue and code as the live page
(blog/dev/terrain-demo/world-snap.js, web/scripts/terrain-snapshot.mjs). The light stills have
no stars. Planets are not shown.
