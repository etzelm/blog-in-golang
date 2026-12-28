package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestRun(t *testing.T) {
	var out, errb bytes.Buffer
	if run([]string{"-nope"}, &out, &errb) != 2 {
		t.Error("bad flag")
	}
	if run(nil, &out, &errb) != 2 || !strings.Contains(errb.String(), "-src is required") {
		t.Error("no source")
	}
	if run([]string{"-src", "none.zip", "-grid", "../../../public/terrain/terrain-wide.bin"}, &out, &errb) != 1 {
		t.Error("missing archive")
	}
}
