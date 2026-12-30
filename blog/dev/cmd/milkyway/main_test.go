package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func TestRun(t *testing.T) {
	dir := t.TempDir()
	img := image.NewGray(image.Rect(0, 0, 72, 36))
	for x := 0; x < 72; x++ {
		for y := 16; y < 20; y++ {
			img.SetGray(x, y, color.Gray{Y: 180})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	src, out := filepath.Join(dir, "p.png"), filepath.Join(dir, "m.bin")
	if err := os.WriteFile(src, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	var so, se bytes.Buffer
	if code := run([]string{"-src", src, "-out", out, "-w", "36", "-h", "18"}, &so, &se); code != 0 {
		t.Fatalf("exit %d: %s", code, se.String())
	}
	if _, err := os.Stat(out); err != nil {
		t.Fatal(err)
	}
	for want, args := range map[int][]string{2: {"-nope"}, 1: {"-src", filepath.Join(dir, "none")}} {
		if code := run(args, &so, &se); code != want {
			t.Errorf("%v: exit %d, want %d", args, code, want)
		}
	}
	if code := run(nil, &so, &se); code != 2 {
		t.Errorf("no -src: exit %d", code)
	}
}
