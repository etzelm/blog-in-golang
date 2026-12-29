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
# 1/3 arc-second tiles (10 m): peaks, skyline, detail textures and the fine grid
T13=https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current
for t in n45w122 n44w122; do curl -fLO $T13/$t/USGS_13_$t.tif; done
curl -fL -o gnis.zip https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_OR_Text.zip
unzip -o gnis.zip -d gnis
shasum -a 256 USGS_1_n4*.tif USGS_13_n4*.tif   # also lists the four extra tiles
# expected:
# 36218c3232cd0c7526d794023ac64937f37458dbea350b02756d31d0efe36345  USGS_1_n45w122.tif
# b2e0ab2c0b40cf24a193559b97021ba9ed059e2d7a631ed9e0cb2ad917ca83fe  USGS_1_n44w122.tif
# fba6063e2b7a11a171e7000c6acc9b29d5e4d9f388331327dcb3e2d7d66a4f5c  USGS_1_n45w123.tif
# 73d194e2392bee2567b76b20dfc0e887a91ab152d17e2873f117f89d38b72462  USGS_1_n44w123.tif
# 1699c4132815b3b71cc1a3eb27d3a1a1f7245d16da534db575d73e3f090fc321  USGS_1_n45w121.tif
# 428c9dd2a1c2fa288ea1849fc12284674a27bcf72f2147621d48344110a2fb6b  USGS_1_n44w121.tif
# and for the 1/3 arc-second tiles (about 400 MB each, 10812 x 10812 float32, tiled LZW):
# ebbad0eaf2beb5cde1b1b860bf9bd25f7c127d68ecb7e37463affe7746eed0ef  USGS_13_n45w122.tif
# 7d6fe58c0cb90b938e7ae20c6588e94bba88bce19a5ac2a049a8857a893d912a  USGS_13_n44w122.tif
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
  -fine-dem $D/USGS_13_n45w122.tif,$D/USGS_13_n44w122.tif \
  -gnis $D/gnis/Text/DomesticNames_OR.txt \
  -out public/terrain \
  -lon0 -121.62 -lat0 44.07 \
  -grid wide:-122.40,43.70,-120.95,44.45:250 \
  -grid wide-small:-122.40,43.70,-120.95,44.45:500 \
  -grid core:-121.92,43.93,-121.58,44.21:75 \
  -grid core-small:-121.92,43.93,-121.58,44.21:150 \
  -fine-grid core-fine:-121.92,43.93,-121.58,44.21:30 \
  -detail core -ffmpeg ffmpeg -ray-step 10
```

It needs about 2 GB of memory for the two 1/3 arc-second tiles and takes under a
minute. `ffmpeg` is only used for the detail JPEGs (4:4:4 chroma and optimal
Huffman tables, which the stdlib encoder cannot write); leave out `-ffmpeg` to
get stdlib 4:2:0 JPEGs, which are visibly worse on the slope channels.

`-grid name:west,south,east,north:cellM[:stepM]` writes `terrain-<name>.bin`
(repeatable). All grids use the projection centre from `-lon0 -lat0`, so they
share one local x/y frame with `peaks.json`. Without them each box uses its own
centre. `-grid-dem` tiles are read only for `-grid` grids, so peaks, skyline and
contours do not depend on them. `-fine-dem` tiles (1/3 arc-second) feed
`peaks.json`, the skyline, `-fine-grid` grids (same spec syntax as `-grid`) and
the detail textures; without them the 1 arc-second `-dem` tiles are used. The run fails with the grid name and the cell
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
| `-fine-dem` | none | 1/3 arc-second tiles for peaks, skyline, `-fine-grid` and `-detail` |
| `-fine-grid` | none | extra named grid from the `-fine-dem` tiles |
| `-detail` | none | name of the `-grid` whose extent gets detail textures |
| `-ffmpeg` | none | ffmpeg binary for 4:4:4 detail JPEGs |
| `-ray-step` | 30 | skyline ray step in metres (10 matches the 1/3 arc-second pixels) |
| `-vexag` | 4 | vertical exaggeration of the skyline |
| `-skyline-tol`, `-contour-tol` | 0.4, 0.5 | simplification tolerance in viewBox units |
| `-contour` | 100 | contour interval in metres |

## Outputs

* `terrain-main.bin`, `terrain-small.bin`, `terrain-wide*.bin`, `terrain-core*.bin`:
  the TRN1 height grids. The exact byte
  layout is in the comment above `HeaderSize` in `dev/terrain/grid.go`.
* `terrain-core-fine.bin`: the core extent at 30 m cells from the 1/3 arc-second
  tiles, same TRN1 layout (the page reader needs no change).
* `detail/terrain-detail-t3.jpg`, `detail/terrain-detail-t2.jpg`, `detail/detail.json`:
  detail textures over the exact extent of `terrain-core.bin` (the outer
  vertices of its mesh), 12.5 m and 25 m texels. R and G hold the slope the 10 m
  surface has beyond the slope of the 75 m mesh, B holds a baked sky view. Exact
  encoding and the extent are in `detail.json`; the asset table the page uses is
  `public/js/terrain/detail.js`.
* `detail/*.jpg` go through `jpegtran -copy none -optimize -progressive` last: the same
  pixels in 26 KiB less, which keeps the home page under its weight limit even when
  the still pictures load as well.
* `detail/terrain-detail-t3-next.avif`: the same 12.5 m maps in a smaller file, for
  a visit that already asked for the 25 m maps and then moves up to these (two full
  sets in one visit are too heavy). This program does not write it. Make it from the JPEG after each run, with
  Pillow 13 (Python):

  ```sh
  python3 -c 'from PIL import Image; d = "public/terrain/detail/terrain-detail-t3"; Image.open(d + ".jpg").save(d + "-next.avif", quality=74, subsampling="4:4:4", speed=4)'
  ```
* `peaks.json`: summits and Bend with local x/y metres in the grid projection.
  Summit elevations are the highest 1/3 arc-second DEM pixel within 250 m of the
  GNIS point (a DEM summit, not a surveyed elevation), so they differ from
  published values by a few metres.
* `skyline.json`, `skyline.svg`: the horizon seen from the GNIS point for Bend
  (eye 1.7 m above the DEM), azimuth 225 to 315 degrees. The left edge of the
  SVG is south west, the right edge is north west. Rays stop at 90 km, and
  samples outside the two tiles (west of 122.0 W) are skipped.
* `contours.svg`: 100 m contours around the Three Sisters and Broken Top. One
  viewBox unit is `data-unit` metres. The point (x, y) in the SVG is at local
  metres `data-x0 + x*unit` east and `data-y0 - y*unit` north, in the same
  projection as `peaks.json`.

The licence and the list of modifications are in `public/terrain/NOTICE.md`.
