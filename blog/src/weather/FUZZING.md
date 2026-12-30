# Fuzzing the weather and upstream parsers

Every function that reads bytes from outside has a Go fuzz target. Each one
must never panic, and when it accepts input the result must be inside the
documented ranges (for example temperature -60..60 C, wind 0..360 km/h,
visibility 0..200 km, forecast layers inside their own limits).

| Package | Target | What it feeds | In CI |
| --- | --- | --- | --- |
| `src/weather` | `FuzzParseObs` | NWS latest observation JSON | yes |
| `src/weather` | `FuzzParseGrid` | NWS forecast grid JSON | yes |
| `src/weather` | `FuzzDecodeS3List` | MRMS S3 listing XML | yes |
| `src/weather` | `FuzzParseValidTime` | ISO 8601 `start/duration` strings | no |
| `src/weather` | `FuzzDecodeMRMS` | gzipped GRIB2 through the whole radar path | no |
| `src/weather/grib2` | `FuzzDecodeSubset` | raw GRIB2 messages | yes |
| `src/weather/snow` | `FuzzSnodasTar` | tar bytes through `Scan` and the header walk `Find` | yes |
| `src/weather/snow` | `FuzzSnodasDepth` | a gzipped SNODAS depth member through `DecodeBox` | yes |
| `src/weather/snow` | `FuzzParseSnotel` | AWDB SNOTEL JSON | yes |
| `src/weather/smoke` | `FuzzParseHMS` | NOAA HMS smoke KML | yes |
| `src/weather/goes` | `FuzzGOESImage` | GIBS PNG through temperature and classification | yes |
| `src/weather/fires` | `FuzzParseFIRMS` | NASA FIRMS active fire CSV | yes |
| `src/weather/aurora` | `FuzzParseKp` | NOAA SWPC planetary K index JSON | yes |
| `src/weather/aurora` | `FuzzParseOvation` | NOAA SWPC OVATION aurora grid JSON | yes |
| `src/weather/flow` | `FuzzParseOWRD` | OWRD stream gauge table, tab separated | yes |
| `src/weather/flow` | `FuzzParseUSGS` | USGS latest discharge GeoJSON | yes |
| `src/weather/flow` | `FuzzParseTemps` | AWDB daily air temperature JSON | yes |
| `src/upstream` | `FuzzStoreLoad` | the two disk cache files of one entry | yes |
| `src/upstream` | `FuzzHeaderParsers` | Cache-Control, Expires, Retry-After | no |

## What CI does

The Build job in `.github/workflows/studio-workflow.yml` runs the targets
marked above for 5 seconds each (about a minute in all) after the unit
tests, with `-fuzzminimizetime=1s`. Without that flag a worker that finds new
coverage spends up to a minute shrinking the input and the run does almost
nothing else. Plain `go test` runs every seed of every target once, so the
seeds act as regression tests. A crash found by fuzzing is written to
`testdata/fuzz/<Target>/` in the package; commit that file with the fix.

## A longer local run

From `blog/`:

```sh
# one target, ten minutes, all cores
go test -run '^$' -fuzz '^FuzzParseObs$' -fuzztime=10m -fuzzminimizetime=5s ./src/weather

# the same with the large real samples as extra seeds
WEATHER_FUZZ_SAMPLES=/path/to/samples \
  go test -run '^$' -fuzz '^FuzzParseGrid$' -fuzztime=10m ./src/weather
```

`WEATHER_FUZZ_SAMPLES` is a directory. Files matching `obs-*.json`,
`grid-*.json`, `*.xml` and `*.grib2.gz` in it are added as seeds to the
matching targets (the 200 kB real forecast grid and the 1 MB real radar
files are too big to commit).

Go keeps the interesting inputs it finds in the fuzz cache
(`go env GOCACHE`), not in the repo. To keep a good input, copy it to
`testdata/fuzz/<Target>/<name>`.

Fuzzing uses a lot of CPU. Do not run it on a machine that is serving
traffic.
