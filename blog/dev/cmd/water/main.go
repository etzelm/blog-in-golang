// Command water pulls lakes and rivers from the USGS National Hydrography
// Dataset once (-fetch) and turns the saved answers into
// blog/public/terrain/water.bin (-src). Examples, from the blog directory:
//
//	go run ./dev/cmd/water -fetch ../dl/nhd
//	go run ./dev/cmd/water -src ../dl/nhd -out public/terrain/water.bin
package main

import (
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"

	"github.com/etzelm/blog-in-golang/dev/terrain"
)

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr, http.DefaultClient, time.Now())) }

func run(args []string, stdout, stderr io.Writer, c *http.Client, now time.Time) int {
	fs := flag.NewFlagSet("water", flag.ContinueOnError)
	fs.SetOutput(stderr)
	o := terrain.DefaultWaterOptions()
	o.Log = stdout
	fetch := ""
	fs.StringVar(&fetch, "fetch", "", "pull the NHD answers once into this directory")
	fs.StringVar(&o.Src, "src", "", "directory with the saved NHD answers")
	fs.StringVar(&o.Out, "out", o.Out, "output file")
	fs.StringVar(&o.Grid, "grid", o.Grid, "terrain grid for lake surface heights")
	fs.StringVar(&o.FineGrid, "fine", o.FineGrid, "finer terrain grid used where it covers a lake")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fetch != "" {
		c.Timeout = 240 * time.Second
		if err := terrain.FetchWater(c, terrain.WaterQueries(o.Box, o.MinKm2, o.OffsetDeg), fetch, now, stdout); err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		return 0
	}
	if o.Src == "" {
		fmt.Fprintln(stderr, "water: -fetch or -src is required")
		return 2
	}
	if err := terrain.BuildWater(o); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}
