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
for t in n45w123 n44w123 n45w121 n44w121; do curl -fLO $T/$t/USGS_1_$t.tif; done
curl -fL -o gnis.zip https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_OR_Text.zip
unzip -o gnis.zip -d gnis
shasum -a 256 USGS_1_n4*.tif   # also lists the four extra tiles
# expected:
# 36218c3232cd0c7526d794023ac64937f37458dbea350b02756d31d0efe36345  USGS_1_n45w122.tif
# b2e0ab2c0b40cf24a193559b97021ba9ed059e2d7a631ed9e0cb2ad917ca83fe  USGS_1_n44w122.tif
# fba6063e2b7a11a171e7000c6acc9b29d5e4d9f388331327dcb3e2d7d66a4f5c  USGS_1_n45w123.tif
# 73d194e2392bee2567b76b20dfc0e887a91ab152d17e2873f117f89d38b72462  USGS_1_n44w123.tif
# 1699c4132815b3b71cc1a3eb27d3a1a1f7245d16da534db575d73e3f090fc321  USGS_1_n45w121.tif
# 428c9dd2a1c2fa288ea1849fc12284674a27bcf72f2147621d48344110a2fb6b  USGS_1_n44w121.tif
```

USGS replaces tiles from time to time. If a checksum differs, the new tile is
a newer revision: rerun the tool, check the output and update `NOTICE.md`.

## Run

From the `blog` directory, one command rebuilds every committed asset:

```sh
D=../dl
go run ./dev/cmd/terrain \
  -dem $D/USGS_1_n45w122.tif,$D/USGS_1_n44w122.tif \
  -grid-dem $D/USGS_1_n45w123.tif,$D/USGS_1_n44w123.tif,$D/USGS_1_n45w121.tif,$D/USGS_1_n44w121.tif \
  -gnis $D/gnis/Text/DomesticNames_OR.txt \
  -out public/terrain \
  -lon0 -121.62 -lat0 44.07 \
  -grid wide:-122.40,43.70,-120.95,44.45:250 \
  -grid wide-small:-122.40,43.70,-120.95,44.45:500 \
  -grid core:-121.92,43.93,-121.58,44.21:75 \
  -grid core-small:-121.92,43.93,-121.58,44.21:150
```

`-grid name:west,south,east,north:cellM[:stepM]` writes `terrain-<name>.bin`
(repeatable). All grids use the projection centre from `-lon0 -lat0`, so they
share one local x/y frame with `peaks.json`. Without them each box uses its own
centre. `-grid-dem` tiles are read only for `-grid` grids, so peaks, skyline and
contours do not depend on them. The run fails with the grid name and the cell
if a grid reaches outside the tiles.

The tool prints the raw and `gzip -9` size of every file. Targets: main grid 60 to
150 KB gzipped, small grid 15 to 45 KB, wide 80 to 170 KB, wide-small 20 to 50 KB,
core 70 to 150 KB, core-small 20 to 45 KB. If a grid is too large, add `-step 2`
(or `:2` to its `-grid` spec). All grids are at 1 m steps (gzip -9: main 92574,
small 27447, wide 164954, wide-small 46138, core 129804, core-small 39444 bytes).

| Flag | Default | Meaning |
| --- | --- | --- |
| `-west -east -south -north` | -121.99 -121.25 43.90 44.24 | grid box in degrees |
| `-cell`, `-small-cell` | 150, 300 | cell size in metres |
| `-step` | 1 | elevation step in metres |
| `-lon0 -lat0` | box centre | projection centre shared by all grids |
| `-grid` | none | extra named grid, see above |
| `-grid-dem` | none | extra tiles for `-grid` only |
| `-vexag` | 4 | vertical exaggeration of the skyline |
| `-skyline-tol`, `-contour-tol` | 0.4, 0.5 | simplification tolerance in viewBox units |
| `-contour` | 100 | contour interval in metres |

## Outputs

* `terrain-main.bin`, `terrain-small.bin`, `terrain-wide*.bin`, `terrain-core*.bin`:
  the TRN1 height grids. The exact byte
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
