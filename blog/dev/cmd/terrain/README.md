# terrain

Builds the static assets for the 3D terrain page from USGS data. The tool is
stdlib only Go. The outputs are committed in `public/terrain/`, so this only
needs to run when the area or the settings change.

## Download

Run these in an empty scratch directory, not inside the repo.

```sh
mkdir -p dl/gnis && cd dl
T=https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current
curl -fLO $T/n45w122/USGS_1_n45w122.tif
curl -fLO $T/n44w122/USGS_1_n44w122.tif
curl -fL -o gnis.zip https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_OR_Text.zip
unzip -o gnis.zip -d gnis
shasum -a 256 USGS_1_n4*.tif
# expected:
# 36218c3232cd0c7526d794023ac64937f37458dbea350b02756d31d0efe36345  USGS_1_n45w122.tif
# b2e0ab2c0b40cf24a193559b97021ba9ed059e2d7a631ed9e0cb2ad917ca83fe  USGS_1_n44w122.tif
```

USGS replaces tiles from time to time. If a checksum differs, the new tile is
a newer revision: rerun the tool, check the output and update `NOTICE.md`.

## Run

From the `blog` directory:

```sh
go run ./dev/cmd/terrain \
  -dem ../dl/USGS_1_n45w122.tif,../dl/USGS_1_n44w122.tif \
  -gnis ../dl/gnis/Text/DomesticNames_OR.txt \
  -out public/terrain
```

The tool prints the raw and `gzip -9` size of every file. Targets: main grid 60 to
150 KB gzipped, small grid 15 to 45 KB. If the main grid is too large, add `-step 2`.

| Flag | Default | Meaning |
| --- | --- | --- |
| `-west -east -south -north` | -121.99 -121.25 43.90 44.24 | grid box in degrees |
| `-cell`, `-small-cell` | 150, 300 | cell size in metres |
| `-step` | 1 | elevation step in metres |
| `-vexag` | 4 | vertical exaggeration of the skyline |
| `-skyline-tol`, `-contour-tol` | 0.4, 0.5 | simplification tolerance in viewBox units |
| `-contour` | 100 | contour interval in metres |

## Outputs

* `terrain-main.bin`, `terrain-small.bin`: the TRN1 height grids. The exact byte
  layout is in the comment above `HeaderSize` in `dev/terrain/grid.go`.
* `peaks.json`: summits and Bend with local x/y metres in the grid projection.
  Summit elevations are the highest DEM pixel within 250 m of the GNIS point,
  so they differ from surveyed elevations.
* `skyline.json`, `skyline.svg`: the horizon seen from the GNIS point for Bend
  (eye 1.7 m above the DEM), azimuth 225 to 315 degrees. The left edge of the
  SVG is south west, the right edge is north west. Rays stop at 90 km, and
  samples outside the two tiles (west of 122.0 W) are skipped.
* `contours.svg`: 100 m contours around the Three Sisters and Broken Top. One
  viewBox unit is `data-unit` metres. The point (x, y) in the SVG is at local
  metres `data-x0 + x*unit` east and `data-y0 - y*unit` north, in the same
  projection as `peaks.json`.

The licence and the list of modifications are in `public/terrain/NOTICE.md`.
