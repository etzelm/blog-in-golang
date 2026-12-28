// Command roads turns the USGS National Transportation Dataset for Oregon into
// blog/public/terrain/roads.bin. Get the archive once from
// https://prd-tnm.s3.amazonaws.com/StagedProducts/Tran/Shape/TRAN_Oregon_State_Shape.zip
// and, from the blog directory:
//
//	go run ./dev/cmd/roads -src ../dl/TRAN_Oregon_State_Shape.zip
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
	fs := flag.NewFlagSet("roads", flag.ContinueOnError)
	fs.SetOutput(stderr)
	o := terrain.DefaultRoadsOptions()
	o.Log = stdout
	fs.StringVar(&o.Src, "src", "", "the downloaded state archive (zip)")
	fs.StringVar(&o.Out, "out", o.Out, "output file")
	fs.StringVar(&o.Grid, "grid", o.Grid, "terrain grid that sets the area")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if o.Src == "" {
		fmt.Fprintln(stderr, "roads: -src is required")
		return 2
	}
	if err := terrain.BuildRoads(o); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}
