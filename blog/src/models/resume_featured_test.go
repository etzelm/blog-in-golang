package models

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadResumeParsesFeaturedBlock(t *testing.T) {
	r, err := LoadResumeFrom("../../data/resume.json")
	if err != nil {
		t.Fatal(err)
	}
	f := r.Featured
	if f == nil || f.Title == "" || len(f.Items) == 0 {
		t.Fatalf("featured block missing or empty: %+v", f)
	}
	for i, it := range f.Items {
		if it.Title == "" || it.Detail == "" || it.Link == "" {
			t.Errorf("featured item %d incomplete: %+v", i, it)
		}
	}
}

func TestLoadResumeFeaturedIsOptional(t *testing.T) {
	path := filepath.Join(t.TempDir(), "resume.json")
	if err := os.WriteFile(path, []byte(`{"basics":{"name":"A","label":"B"},"summary":"S","education":[],"skills":[],"work":[]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	r, err := LoadResumeFrom(path)
	if err != nil {
		t.Fatal(err)
	}
	if r.Featured != nil {
		t.Errorf("no featured key must leave Featured nil, got %+v", r.Featured)
	}
}
