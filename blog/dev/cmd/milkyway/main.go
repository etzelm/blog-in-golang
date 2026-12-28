// Command milkyway turns the ESO all-sky panorama eso0932a (credit
// ESO/S. Brunier, CC BY 4.0) into blog/public/terrain/milkyway.bin for the home
// page sky. Example:
//
//	go run ./dev/cmd/milkyway -src eso0932a.jpg -out public/terrain/milkyway.bin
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
	fs := flag.NewFlagSet("milkyway", flag.ContinueOnError)
	fs.SetOutput(stderr)
	o := terrain.MilkyWayOptions{Out: "public/terrain/milkyway.bin", W: 720, H: 360, Log: stdout}
	fs.StringVar(&o.Src, "src", "", "eso0932a.jpg (the large JPEG, 6000x3000)")
	fs.StringVar(&o.Out, "out", o.Out, "output file")
	fs.IntVar(&o.W, "w", o.W, "cells in longitude")
	fs.IntVar(&o.H, "h", o.H, "cells in latitude")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if o.Src == "" {
		fmt.Fprintln(stderr, "milkyway: -src is required")
		return 2
	}
	if err := terrain.BuildMilkyWay(o); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}
