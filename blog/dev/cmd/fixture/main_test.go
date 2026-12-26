package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestRunWritesFixture(t *testing.T) {
	dir := "../../../../daemon/articles"
	if _, err := os.Stat(dir); err != nil {
		t.Skip("daemon/articles not available")
	}
	out := filepath.Join(t.TempDir(), "articles.json")
	if err := run(dir, out); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	var items []map[string]any
	if err := json.Unmarshal(raw, &items); err != nil || len(items) != 5 {
		t.Fatalf("want 5 items, got %d (%v)", len(items), err)
	}
}

func TestRunErrors(t *testing.T) {
	if err := run(filepath.Join(t.TempDir(), "missing"), filepath.Join(t.TempDir(), "x.json")); err == nil {
		t.Error("missing articles dir must error")
	}
}

func TestMainWritesFile(t *testing.T) {
	dir := "../../../../daemon/articles"
	if _, err := os.Stat(dir); err != nil {
		t.Skip("daemon/articles not available")
	}
	out := filepath.Join(t.TempDir(), "a.json")
	oldArgs := os.Args
	t.Cleanup(func() { os.Args = oldArgs })
	os.Args = []string{"fixture", "-articles", dir, "-out", out}
	main()
	if _, err := os.Stat(out); err != nil {
		t.Fatal(err)
	}
}

func TestRunUnwritableOutput(t *testing.T) {
	dir := "../../../../daemon/articles"
	if _, err := os.Stat(dir); err != nil {
		t.Skip("daemon/articles not available")
	}
	if err := run(dir, filepath.Join(t.TempDir(), "no", "such", "dir", "a.json")); err == nil {
		t.Error("unwritable output must error")
	}
}
