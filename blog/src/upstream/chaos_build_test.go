package upstream

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// No production build path may pass -tags: the chaos injector must not be
// compilable into an image or a release binary by accident.
func TestNoGoBuildLineUsesTags(t *testing.T) {
	files := []string{"../../Dockerfile", "../../docker-compose.yml"}
	wf, _ := filepath.Glob("../../../.github/workflows/*.yml")
	files = append(files, wf...)
	seen := 0
	for _, p := range files {
		b, err := os.ReadFile(p)
		if err != nil {
			if strings.HasSuffix(p, "docker-compose.yml") {
				continue
			}
			t.Fatal(err)
		}
		for i, line := range strings.Split(string(b), "\n") {
			if !strings.Contains(line, "go build") {
				continue
			}
			seen++
			if strings.Contains(line, "-tags") || strings.Contains(line, "chaos") {
				t.Errorf("%s:%d passes build tags: %s", p, i+1, strings.TrimSpace(line))
			}
		}
	}
	if seen == 0 {
		t.Fatal("found no go build line at all: the check is looking in the wrong place")
	}
	d, err := os.ReadFile("../../Dockerfile")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(d), "go build") {
		t.Fatal("Dockerfile has no go build line")
	}
}
