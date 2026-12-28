package main

import (
	"bytes"
	"os"
	"testing"
)

// The committed elevation grid is exactly what the terrain asset gives.
func TestElevationMatchesTerrain(t *testing.T) {
	b, err := os.ReadFile("../../../" + in)
	if err != nil {
		t.Fatal(err)
	}
	got, err := build(b)
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile("../../../" + out)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatal("elev.bin is out of date: run go run ./dev/cmd/goeselev")
	}
}

func TestBuildRefusesBadGrids(t *testing.T) {
	for _, b := range [][]byte{nil, []byte("TRN0"), append([]byte("TRN1"), make([]byte, 60)...)} {
		if _, err := build(b); err == nil {
			t.Fatalf("accepted %d bytes", len(b))
		}
	}
}
