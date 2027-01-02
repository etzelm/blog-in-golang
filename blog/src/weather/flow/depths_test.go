package flow

import (
	"encoding/binary"
	"math"
	"os"
	"testing"
)

// waterLakes reads the lake names and heights of water.bin (the WTR1 file
// of dev/terrain/water.go EncodeWater).
func waterLakes(t *testing.T) map[string][]int {
	b, err := os.ReadFile("../../../public/terrain/water.bin")
	if err != nil || len(b) < 24 || string(b[:4]) != "WTR1" {
		t.Fatalf("water.bin: %v", err)
	}
	le := binary.LittleEndian
	nl, nn := int(le.Uint16(b[6:])), int(le.Uint16(b[10:]))
	o := 24
	names := make([]string, nn)
	for i := range names {
		n := int(b[o])
		names[i] = string(b[o+1 : o+1+n])
		o += 1 + n
	}
	out := map[string][]int{}
	for i := 0; i < nl; i++ {
		if k := int(le.Uint16(b[o:])); k < nn {
			out[names[k]] = append(out[names[k]], int(le.Uint16(b[o+2:])))
		}
		o += 12
	}
	return out
}

func TestDepthsMatchWater(t *testing.T) {
	lakes := waterLakes(t)
	if len(lakes) < 50 {
		t.Fatalf("only %d named lakes", len(lakes))
	}
	seen := map[string]bool{}
	for _, d := range Depths {
		key := d.Name + string(rune(d.HeightM))
		if seen[key] || !(d.M > 0 && d.M < 600) {
			t.Errorf("%+v", d)
		}
		seen[key] = true
		ok := false
		for _, h := range lakes[d.Name] {
			ok = ok || h == d.HeightM
		}
		if !ok {
			t.Errorf("%s at %d m is not in water.bin (%v)", d.Name, d.HeightM, lakes[d.Name])
		}
	}
	// the deep caldera lake holds the most heat, the marsh lakes the least
	by := map[string]float64{}
	for _, d := range Depths {
		by[d.Name] = d.M
	}
	if by["Paulina Lake"] < by["East Lake"] || by["East Lake"] < 10*by["Hosmer Lake"] || math.IsNaN(by["Sparks Lake"]) {
		t.Error("depth order", by)
	}
}
