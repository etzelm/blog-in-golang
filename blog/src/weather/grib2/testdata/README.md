# Test fixtures

`rala_scene.grib2.gz` and `pflag_scene.grib2.gz` are trimmed copies of two real
MRMS CONUS files from the NOAA open data bucket (noaa-mrms-pds):

- `MRMS_ReflectivityAtLowestAltitude_00.50_20261227-010438.grib2.gz` (209/3/57, 16 bit PNG)
- `MRMS_PrecipFlag_00.00_20261227-010400.grib2.gz` (209/6/0, 8 bit PNG)

Only the Bend scene box was kept: 75 rows x 145 columns of 0.01 degree cells,
north edge 44.45 N, west edge 122.40 W.

Copied unchanged from the real files: section 0 discipline, section 1
(reference time and originating centre), section 4 (product), the data
representation values of section 5 (template 5.41, reference value, scale
factors, bits per value), section 6.

Rewritten:

- Section 3 (grid): Ni=145, Nj=75, number of points, La1=44.445, Lo1=237.605,
  La2=43.705, Lo2=239.045. Increments, scanning mode, resolution flags and
  earth shape are the real ones.
- Section 5: number of data points set to 10875.
- Section 7: the cropped samples were re-encoded as a new PNG (same bit
  depth, per-row filters cycling through filter types 0 to 4, best gzip).
- Section 0 total length was recomputed.

The samples were cropped from the PNG decoded with the standard library
`image/png`, not with this package. Regenerate with
`GRIB2_WRITE_FIXTURES=1 MRMS_SAMPLE_DIR=<dir> go test -run TestWriteFixtures`.
MRMS data are public domain NOAA products.
