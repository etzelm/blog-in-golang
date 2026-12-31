package terrain

import (
	"bytes"
	"math/rand/v2"
	"testing"
)

func bumpy(w, h int, rough float64) *Grid {
	r := rand.New(rand.NewPCG(1, 2))
	g := &Grid{W: w, H: h, CellM: 30, Lon0: -121.6, Lat0: 44, Z: make([]float32, w*h)}
	for i := range g.Z {
		g.Z[i] = float32(900 + 3*(i%w) + 2*(i/w) + int(rough*r.Float64()))
	}
	return g
}

func TestPackRoundTrip(t *testing.T) {
	for _, tc := range []struct {
		w, h  int
		rough float64
	}{{1, 1, 0}, {7, 1, 5}, {1, 9, 5}, {60, 41, 0}, {60, 41, 8}, {33, 52, 60000}} {
		want, err := bumpy(tc.w, tc.h, tc.rough).Encode(1)
		if err != nil {
			t.Fatal(err)
		}
		small, err := Pack(want)
		if err != nil {
			t.Fatal(err)
		}
		got, err := unpack(small)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("%+v: did not come back the same (%v)", tc, err)
		}
		a, _ := Decode(want)
		b, err := Decode(small)
		if err != nil || a.MinM != b.MinM || a.Z[len(a.Z)-1] != b.Z[len(b.Z)-1] {
			t.Fatalf("%+v: decoded %v %v", tc, b, err)
		}
	}
}

func TestPackIsSmaller(t *testing.T) {
	b, _ := bumpy(200, 200, 6).Encode(1)
	small, err := Pack(b)
	if err != nil {
		t.Fatal(err)
	}
	if len(small) > 200*200*4/8+HeaderSize+200 {
		t.Fatalf("%d bytes for 40,000 cells of under 3 bits", len(small))
	}
}

func TestPackErrors(t *testing.T) {
	if _, err := Pack([]byte("TRN1")); err == nil {
		t.Fatal("a cut file was packed")
	}
	b, _ := bumpy(20, 20, 6).Encode(1)
	small, _ := Pack(b)
	none := bytes.Clone(small)
	none[6], none[7] = 0, 0
	if _, err := Decode(none); err == nil {
		t.Fatal("a grid without columns was read")
	}
	huge := bytes.Clone(small)
	huge[6], huge[7], huge[8], huge[9] = 255, 255, 255, 255
	if _, err := Decode(huge); err == nil {
		t.Fatal("a grid far larger than its bytes was read")
	}
	bad := append(bytes.Clone(small[:HeaderSize]), bytes.Repeat([]byte{255}, 60)...)
	if _, err := Decode(bad); err == nil {
		t.Fatal("a cell with too many bits was read")
	}
}
