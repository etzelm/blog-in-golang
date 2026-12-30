package fixture

import (
	"os"
	"strings"
	"testing"
)

const articlesDir = "../../../daemon/articles"

// needArticles skips when daemon/ is absent (the Docker build copies only blog/).
func needArticles(t *testing.T) {
	if _, err := os.Stat(articlesDir); err != nil {
		t.Skip("daemon/articles not available")
	}
}

func TestBuildReadsAllFiveArticles(t *testing.T) {
	needArticles(t)
	items, err := Build(articlesDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 5 {
		t.Fatalf("want 5 articles, got %d", len(items))
	}
	ids := map[int]bool{}
	for _, it := range items {
		ids[it.PostID] = true
		if it.PostTitle == "" || it.HTMLHold == "" || it.PanelPicture == "" || it.ArticlePicture == "" {
			t.Errorf("article %d has empty fields", it.PostID)
		}
		if it.PostType != "standard" {
			t.Errorf("article %d post type %q", it.PostID, it.PostType)
		}
	}
	for _, id := range []int{0, 2, 3, 4, 5} {
		if !ids[id] {
			t.Errorf("missing post id %d (got %v)", id, ids)
		}
	}
}

func TestBuildConcatenatesExcerpt(t *testing.T) {
	needArticles(t)
	items, err := Build(articlesDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range items {
		if it.PostID == 4 && !strings.Contains(it.Excerpt, "Elastic Map Reduce. This article") {
			t.Errorf("excerpt not concatenated: %q", it.Excerpt)
		}
	}
}

// The graph store post shows an example address. It was a link, which can only
// ever fail, in the text and on every card of the post.
func TestExampleAddressesAreNotLinks(t *testing.T) {
	needArticles(t)
	items, err := Build(articlesDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range items {
		for where, s := range map[string]string{"text": it.HTMLHold, "excerpt": it.Excerpt} {
			if strings.Contains(s, `href="http://server-hostname`) {
				t.Errorf("article %d links its example address in the %s", it.PostID, where)
			}
		}
	}
}
