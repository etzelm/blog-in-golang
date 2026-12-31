package main

import (
	"math"
	"testing"
)

// PROJ gives these for EPSG:4269 to EPSG:26910
func TestUTM(t *testing.T) {
	x, y := utm(-121.3153, 44.0582)
	t.Log(x, y)
	if math.Abs(x-634937.893) > 0.01 || math.Abs(y-4879716.754) > 0.01 {
		t.Fatal(x, y)
	}
}

func TestPhotoSquares(t *testing.T) {
	n := 0
	for _, a := range [][]float64{{-121.55, 43.95, -121.18, 44.17, 1}, {-121.80, 43.90, -121.55, 44.20, 2}, {-122.40, 43.70, -120.95, 44.45, 8}} {
		j := photos("d", "a", a[0], a[1], a[2], a[3], a[4])
		n += len(j)
		if j[0].path == j[1].path {
			t.Fatal("two bands share a file")
		}
	}
	if n < 100 || n > 220 {
		t.Fatal(n, "requests")
	}
	t.Log(n)
}
