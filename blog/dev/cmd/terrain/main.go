// Command terrain builds the terrain page assets from USGS 3DEP tiles and the
// GNIS Domestic Names file. See README.md for the download and run commands.
package main

import (
	"flag"
	"fmt"
	"io"
	"os"

	"github.com/etzelm/blog-in-golang/dev/terrain"
)

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }

func run(args []string, stdout, stderr io.Writer) int {
	o := terrain.DefaultOptions()
	fs := flag.NewFlagSet("terrain", flag.ContinueOnError)
	fs.SetOutput(stderr)
	dem := fs.String("dem", "", "comma separated list of USGS 1 arc-second GeoTIFF tiles")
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
	o.Log = stdout
	if err := terrain.Run(o); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}
