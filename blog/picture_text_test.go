package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// Someone who can't see a picture gets its alt text. The slides, code and
// screenshots in the articles had none, and the drawings were read out as file
// names ("SRE-second-lesson"). A drawing that adds nothing keeps alt="", so
// that a screen reader passes over it.
func TestArticlePicturesAreDescribed(t *testing.T) {
	if _, err := os.Stat("../daemon/articles"); err != nil {
		t.Skip("daemon/articles not available (the Docker build copies only blog/)")
	}
	files, _ := filepath.Glob("../daemon/articles/*/*.html")
	if len(files) == 0 {
		t.Fatal("no articles")
	}
	img, src, alt := regexp.MustCompile(`(?s)<img\b[^>]*>`), regexp.MustCompile(`\ssrc="[^"]*/([^"/]+)\.\w+"`), regexp.MustCompile(`\salt="([^"]*)"`)
	carriesContent := regexp.MustCompile(`^(EMR-slide|IAC-article\d|RG-article\d)`)
	seen := 0
	for _, f := range files {
		html, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, tag := range img.FindAllString(string(html), -1) {
			name, text := src.FindStringSubmatch(tag), alt.FindStringSubmatch(tag)
			if name == nil || text == nil {
				t.Errorf("%s: no address or no alt in %s", f, tag)
				continue
			}
			if text[1] != "" && strings.Contains(name[1], text[1]) {
				t.Errorf("%s: %s is described by its file name", f, name[1])
			}
			if carriesContent.MatchString(name[1]) {
				seen++
				if len(text[1]) < 40 {
					t.Errorf("%s: %s has no description, only %q", f, name[1], text[1])
				}
			}
		}
	}
	if seen != 13 {
		t.Errorf("%d pictures with content, want 13", seen)
	}
}
