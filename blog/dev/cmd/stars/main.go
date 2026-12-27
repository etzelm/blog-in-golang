// Command stars turns the Yale Bright Star Catalogue (HEASARC table BSC5P)
// into blog/public/terrain/stars.bin for the home page sky. Example:
//
//	go run ./dev/cmd/stars -src heasarc_bsc5p.tdat.gz -out public/terrain/stars.bin -mag 6.0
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
	fs := flag.NewFlagSet("stars", flag.ContinueOnError)
	fs.SetOutput(stderr)
	o := terrain.StarsOptions{Out: "public/terrain/stars.bin", Cut: 6.0, Log: stdout}
	fs.StringVar(&o.Src, "src", "", "heasarc_bsc5p.tdat or .tdat.gz")
	fs.StringVar(&o.Out, "out", o.Out, "output file")
	fs.Float64Var(&o.Cut, "mag", o.Cut, "faintest V magnitude kept")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if o.Src == "" {
		fmt.Fprintln(stderr, "stars: -src is required")
		return 2
	}
	if err := terrain.BuildStars(o); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}
