# Terrain data notice

Attribution line: Terrain: USGS 3DEP 1 arc-second DEM. Names: USGS GNIS. Public domain.

## Sources

| Data | Name and URL | Last-Modified | SHA-256 |
| --- | --- | --- | --- |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n45w122: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n45w122/USGS_1_n45w122.tif | 2026-02-02 | 36218c3232cd0c7526d794023ac64937f37458dbea350b02756d31d0efe36345 |
| Elevation | USGS 3D Elevation Program (3DEP) 1 arc-second DEM, tile n44w122: https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n44w122/USGS_1_n44w122.tif | 2026-10-30 | b2e0ab2c0b40cf24a193559b97021ba9ed059e2d7a631ed9e0cb2ad917ca83fe |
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
* Reprojected to a local equirectangular plane about the centre of the box
  (sphere radius 6371008.8 m), with square cells.
* Resampled to 150 m and 300 m cells by taking the mean of the source pixels in
  each cell.
* Quantised to 1 m steps and stored as 16 bit deltas (format TRN1).
* Peak elevations are the highest source pixel within 250 m of the GNIS point,
  not surveyed summit elevations, so they differ from published values. The
  elevation of Bend is a bilinear sample of the DEM at the GNIS point.
* The skyline is computed from the source pixels with a curvature and
  refraction correction (coefficient 0.13). The contour lines are computed from
  the 150 m grid and simplified.
