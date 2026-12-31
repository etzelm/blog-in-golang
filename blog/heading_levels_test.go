package main

import (
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

// A screen reader lists an article's headings by level, under the title (1).
// The articles choose h3 to h5 for their size; aria-level carries the place, so
// that no level is skipped and the look stays.
func TestArticleHeadingsSkipNoLevel(t *testing.T) {
	if _, err := os.Stat("../daemon/articles"); err != nil {
		t.Skip("daemon/articles not available (the Docker build copies only blog/)")
	}
	files, _ := filepath.Glob("../daemon/articles/*/*.html")
	heading := regexp.MustCompile(`<h([1-6])(?:[^>]*\saria-level="([1-6])")?[^>]*>`)
	seen := 0
	for _, f := range files {
		html, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		last := 1
		for _, h := range heading.FindAllStringSubmatch(string(html), -1) {
			seen++
			level := int(h[1][0] - '0')
			if h[2] != "" {
				level = int(h[2][0] - '0')
			}
			if level < 2 || level > last+1 {
				t.Errorf("%s: %s is level %d after level %d", filepath.Base(f), h[0], level, last)
			}
			last = level
		}
	}
	if seen < 30 {
		t.Errorf("only %d headings found", seen)
	}
}
