package weather

import (
	"testing"
)

func TestDecodeMRMSTrimmedRealFixtures(t *testing.T) {
	for _, c := range []struct{ file, product string }{{"grib2/testdata/rala_scene.grib2.gz", productRAL}, {"grib2/testdata/pflag_scene.grib2.gz", productPF}} {
		g, err := decodeMRMS(read(t, c.file), c.product)
		if err != nil {
			t.Fatalf("%s: %v", c.file, err)
		}
		if g.Rows != BoxRows || g.Cols != BoxCols || len(g.Cells) != BoxRows*BoxCols || g.Time.Year() != 2026 {
			t.Fatalf("%s: %+v", c.file, g.Time)
		}
		n := map[byte]int{}
		for _, v := range g.Cells {
			n[v]++
		}
		t.Logf("%s: %v", c.product, n)
		if c.product == productRAL && n[0] == len(g.Cells) {
			t.Fatalf("no echo at all in the 2026-12-27 01:04Z sample (it rained in the box)")
		}
	}
	// wrong product for the file
	if _, err := decodeMRMS(read(t, "grib2/testdata/rala_scene.grib2.gz"), productPF); err == nil {
		t.Fatal("RALA accepted as PrecipFlag")
	}
	if _, err := decodeMRMS([]byte("not gzip"), productRAL); err == nil {
		t.Fatal("garbage accepted")
	}
	b, err := radarSource(productRAL).Decode(read(t, "grib2/testdata/rala_scene.grib2.gz"))
	if err != nil || len(b) < 1000 {
		t.Fatalf("source decode: %v", err)
	}
}
