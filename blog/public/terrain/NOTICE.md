# Terrain data notice

Attribution line: Terrain: USGS 3DEP 1 arc-second DEM. Names: USGS GNIS. Public domain.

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
