# The measured trees, buildings, river banks and ground colours

These scripts made `forest.bin`, `homes.bin`, `river.bin`, `ground.webp`, `ground-small.webp`,
`terrain-town.bin` and the smoothed detail maps in `blog/public/terrain/`. What the data are and
under which terms: `blog/public/terrain/NOTICE.md`. The site needs none of this to run, and no
build step calls it. The scripts are kept as they ran once, in December 2026, on one machine:
they expect their folder at `/home/claude/work/src` and write next to it.

They need Python 3.12 with numpy, numba, scipy, pandas, pyarrow, shapely 2, rasterio, pyproj,
scikit-learn, laspy with lazrs, and Pillow with AVIF; `ph1.py` also PDAL 2.10. About 15 GB of
memory and 40 GB of disk; the scan alone took some hours.

| Step | Scripts | Gives |
| --- | --- | --- |
| Laser scan | `ept.py`, `runph1.py` (`ph1.py` for one tile), `dups.py` (two deliveries that share file names), `okt.py` (checks every tile) | heights above the ground, 0.5 m |
| Trees | `ph2n.py` | every treetop: place, height, crown |
| Photos | `photo.py`, `clf3.py`, `phpass.py` | crowns, open ground and its colour in the 2024 photos |
| What still stands | `fin.py`, `dist.py` (fires and logging), `changed.py` (what changed, in figures) | each tree against the photos |
| All trees | `stage.py`, `asm.py`, `kinds.py` | one table: place, height, crown, kind, laser or photo |
| Buildings | `ov.py` (outlines), `bld.py`, `homes.py` | `homes.bin` |
| River | `ov.py`, `river.py` | `river.bin` |
| Ground | `s2.py`, `s2get.py`, `s2aug.py`, `dem50.py`, `ground.py`, `groundcolor.py`, `towngrid.py`, `detailmap.py`, `detailout.py` | colours, the ground round Bend, detail maps |
| Packing | `cams.mjs`, `pack.py`, `packall.py`, `pyr.py`, `rc.py` | `forest.bin` |
| Weight | `weigh.mjs` | bytes that each view asks for |

**When a camera of the page moves** (`shots.js`), or goes somewhere new: run `cams.mjs`, then
`packall.py`, then `weigh.mjs`. `forest.bin` holds the finest trees only where some camera of the
page can see them; elsewhere they are missing and a near view shows too few.

`landcover.bin` is the older map of land cover classes. The page no longer loads it;
`groundcolor.py`, `detailmap.py` and the Go tests read it.

## How good it is

One test, with marks set before the build and data the build never used, on the build of commit
e22685a. It did not pass as a whole.

- Forest Service inventory, 101 plots inside the scene: 10 of 12 checks. Trees of 10 m and more
  are 66% of what the plots count, 55% where ponderosa rules (mark: 65%). Tall trees stand
  within about a metre of the plots' heights; in mixed conifer they are 1.1 m too tall (mark:
  1.0). The shares of the kinds agree within half a point. The public places of the plots are
  blurred on purpose, so plots are compared with the country around them, not tree by tree.
- Three dated photographs: 13 of 20 checks (14 with a slip in the scoring put right). Places,
  skyline and tree cover hold; most misses are colour and light.

After it, trees and lava were made darker, the haze was put right (it adds up as light, and thins
with height) and hills seen from low down keep the forest's colour. None of that has been tested.

No rule here drops more than 4 in 100 of the ponderosas, so the missing ones were most likely
never told apart in the scan: crowns that touch count as one.
