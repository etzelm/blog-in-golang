package models

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func writeFixture(t *testing.T, items []Item) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "articles.json")
	raw, _ := json.Marshal(items)
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv(ArticlesFixtureEnv, path)
}

func TestFixtureSource(t *testing.T) {
	writeFixture(t, []Item{
		{PostID: 2, PostTitle: "B", Categories: "Distributed Systems,My Projects", PostType: "standard", HTMLHold: "<p>b</p>"},
		{PostID: 0, PostTitle: "A", Categories: "Distributed Systems", PostType: "standard", HTMLHold: "<p>a</p>"},
		{PostID: 5, PostTitle: "C", Categories: "Disciplines", PostType: "standard"},
	})

	panels := GetArticlePanels()
	if len(panels) != 3 || panels[0].PostID != 5 || panels[2].PostID != 0 {
		t.Fatalf("panels not sorted desc: %+v", panels)
	}
	if panels[0].HTMLHold != "" {
		t.Error("panels must not carry the article body")
	}

	cat := GetCategoryPageArticlePanels("Distributed Systems")
	if len(cat) != 2 || cat[0].PostID != 0 || cat[1].PostID != 2 {
		t.Fatalf("category panels not filtered/sorted asc: %+v", cat)
	}
	if len(cat[1].Categories) != 2 || cat[1].Categories[1].Category != "My Projects" {
		t.Errorf("categories not split: %+v", cat[1].Categories)
	}

	a, err := GetArticleByID(2)
	if err != nil || a.PostTitle != "B" || a.HTMLHold != "<p>b</p>" {
		t.Fatalf("GetArticleByID(2) = %+v, %v", a, err)
	}
	if _, err := GetArticleByID(9); err == nil {
		t.Error("missing id must error")
	}
}

func TestFixtureSourceBadFile(t *testing.T) {
	t.Setenv(ArticlesFixtureEnv, filepath.Join(t.TempDir(), "missing.json"))
	if got := GetArticlePanels(); len(got) != 0 {
		t.Errorf("want empty panels, got %d", len(got))
	}
	if _, err := GetArticleByID(0); err == nil {
		t.Error("want error for unreadable fixture")
	}
}
