// Command landcover pulls land cover (Annual NLCD 2024, LANDFIRE 2024
// vegetation types) and one orthoimage of the terrain box once (-fetch) and
// turns the saved files into blog/public/terrain/landcover.bin (-src).
// Examples, from the blog directory:
//
//	go run ./dev/cmd/landcover -fetch ../dl/landcover
//	go run ./dev/cmd/landcover -src ../dl/landcover -out public/terrain/landcover.bin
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
	fs := flag.NewFlagSet("landcover", flag.ContinueOnError)
	fs.SetOutput(stderr)
	o := terrain.DefaultLandCoverOptions()
	o.Log = stdout
	fetch := ""
	fs.StringVar(&fetch, "fetch", "", "pull the source files once into this directory")
	fs.StringVar(&o.Src, "src", "", "directory with the saved source files")
	fs.StringVar(&o.Out, "out", o.Out, "output file")
	fs.StringVar(&o.Wide, "wide", o.Wide, "wide terrain grid")
	fs.StringVar(&o.Core, "core", o.Core, "core terrain grid")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fetch != "" {
		c.Timeout = 5 * time.Minute
		if err := terrain.FetchLandCover(c, terrain.LandCoverSources(terrain.DefaultWaterOptions().Box), fetch, now, stdout); err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		return 0
	}
	if o.Src == "" {
		fmt.Fprintln(stderr, "landcover: -fetch or -src is required")
		return 2
	}
	if err := terrain.BuildLandCover(o); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}
