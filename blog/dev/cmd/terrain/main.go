// Command terrain builds the terrain page assets from USGS 3DEP tiles and the
// GNIS Domestic Names file. See README.md for the download and run commands.
package main

import (
	"flag"
	"fmt"
	"io"
	"math"
	"os"

	"github.com/etzelm/blog-in-golang/dev/terrain"
)

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }

func run(args []string, stdout, stderr io.Writer) int {
	o := terrain.DefaultOptions()
	fs := flag.NewFlagSet("terrain", flag.ContinueOnError)
	fs.SetOutput(stderr)
	dem := fs.String("dem", "", "comma separated list of USGS 1 arc-second GeoTIFF tiles (grids, contours; peaks and skyline when no -fine-dem)")
	gridDEM := fs.String("grid-dem", "", "comma separated extra tiles used only by -grid grids")
	fineDEM := fs.String("fine-dem", "", "comma separated USGS 1/3 arc-second tiles: peaks, skyline, -fine-grid and -detail come from these")
	detail := fs.String("detail", "", "write detail textures for the extent of this -grid (for example core) into <out>/detail")
	ffmpeg := fs.String("ffmpeg", "", "path of ffmpeg for 4:4:4 JPEG detail textures (default: stdlib encoder, 4:2:0)")
	lon0 := fs.Float64("lon0", math.NaN(), "projection centre longitude (default: box centre)")
	lat0 := fs.Float64("lat0", math.NaN(), "projection centre latitude (default: box centre)")
	fs.Func("grid", "extra grid name:west,south,east,north:cellM[:stepM] written as terrain-<name>.bin (repeatable)", func(v string) error {
		gs, err := terrain.ParseGridSpec(v)
		if err == nil {
			o.Grids = append(o.Grids, gs)
		}
		return err
	})
	fs.Func("fine-grid", "extra grid name:west,south,east,north:cellM[:stepM] from the -fine-dem tiles (repeatable)", func(v string) error {
		gs, err := terrain.ParseGridSpec(v)
		if err == nil {
			o.FineGrids = append(o.FineGrids, gs)
		}
		return err
	})
	fs.Float64Var(&o.RayStepM, "ray-step", o.RayStepM, "skyline ray step in metres")
	fs.StringVar(&o.GNISPath, "gnis", "", "GNIS DomesticNames_OR.txt")
	fs.StringVar(&o.OutDir, "out", o.OutDir, "output directory")
	fs.Float64Var(&o.Box.West, "west", o.Box.West, "box west longitude")
	fs.Float64Var(&o.Box.East, "east", o.Box.East, "box east longitude")
	fs.Float64Var(&o.Box.South, "south", o.Box.South, "box south latitude")
	fs.Float64Var(&o.Box.North, "north", o.Box.North, "box north latitude")
	fs.Float64Var(&o.MainCellM, "cell", o.MainCellM, "main grid cell size in metres")
	fs.Float64Var(&o.SmallCellM, "small-cell", o.SmallCellM, "small grid cell size in metres")
	fs.Float64Var(&o.StepM, "step", o.StepM, "elevation quantisation step in metres")
	fs.Float64Var(&o.Vexag, "vexag", o.Vexag, "skyline vertical exaggeration")
	fs.Float64Var(&o.SkylineTol, "skyline-tol", o.SkylineTol, "skyline simplification tolerance (viewBox units)")
	fs.Float64Var(&o.ContourInterval, "contour", o.ContourInterval, "contour interval in metres")
	fs.Float64Var(&o.ContourTol, "contour-tol", o.ContourTol, "contour simplification tolerance (viewBox units)")
	fs.StringVar(&o.Downloaded, "downloaded", o.Downloaded, "download date recorded in peaks.json")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	o.DEMPaths = terrain.ParseDEMList(*dem)
	if len(o.DEMPaths) == 0 || o.GNISPath == "" {
		fmt.Fprintln(stderr, "terrain: -dem and -gnis are required")
		return 2
	}
	o.GridDEMs = terrain.ParseDEMList(*gridDEM)
	o.FineDEMs = terrain.ParseDEMList(*fineDEM)
	if *detail != "" {
		o.Detail = terrain.DefaultDetailOptions()
		o.Detail.Grid, o.Detail.FFmpeg = *detail, *ffmpeg
	}
	if math.IsNaN(*lon0) != math.IsNaN(*lat0) {
		fmt.Fprintln(stderr, "terrain: -lon0 and -lat0 must be given together")
		return 2
	}
	if !math.IsNaN(*lon0) {
		o.Centre = &terrain.Proj{Lon0: *lon0, Lat0: *lat0}
	}
	o.Log = stdout
	if err := terrain.Run(o); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}
