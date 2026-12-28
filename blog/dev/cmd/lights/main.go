// Command lights reads the box out of the VIIRS night-light composites once
// (-fetch) and turns the saved cuts into blog/public/terrain/lights.bin (-src).
// Examples, from the blog directory:
//
//	go run ./dev/cmd/lights -fetch ../dl/viirs
//	go run ./dev/cmd/lights -src ../dl/viirs -out public/terrain/lights.bin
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
	fs := flag.NewFlagSet("lights", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fetch := fs.String("fetch", "", "read the box from the composites once into this directory")
	src := fs.String("src", "", "directory with the saved cuts")
	out := fs.String("out", "public/terrain/lights.bin", "output file")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	var err error
	switch {
	case *fetch != "":
		c.Timeout = 120 * time.Second
		err = terrain.FetchLights(c, terrain.LightsMonths, terrain.LightsURL, terrain.LightsBox, *fetch, now, stdout)
	case *src != "":
		err = terrain.BuildLights(*src, *out, stdout)
	default:
		fmt.Fprintln(stderr, "lights: -fetch or -src is required")
		return 2
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}
