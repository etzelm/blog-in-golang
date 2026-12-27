package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestRun(t *testing.T) {
	var out, errb bytes.Buffer
	if run([]string{"-nope"}, &out, &errb) != 2 {
		t.Error("bad flag")
	}
	if run(nil, &out, &errb) != 2 {
		t.Error("missing -src")
	}
	if run([]string{"-src", filepath.Join(t.TempDir(), "missing")}, &out, &errb) != 1 {
		t.Error("missing file")
	}
	dst := filepath.Join(t.TempDir(), "stars.bin")
	if code := run([]string{"-src", "../../terrain/testdata/bsc5p_sample.tdat", "-out", dst, "-mag", "6"}, &out, &errb); code != 0 {
		t.Fatalf("exit %d: %s", code, errb.String())
	}
	if b, err := os.ReadFile(dst); err != nil || string(b[:4]) != "STR1" {
		t.Errorf("output %v", err)
	}
}
