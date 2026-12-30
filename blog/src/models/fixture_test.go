package models

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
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
	if len(cat) != 2 || cat[0].PostID != 2 || cat[1].PostID != 0 {
		t.Fatalf("category panels not filtered/sorted newest first: %+v", cat)
	}
	if len(cat[0].Categories) != 2 || cat[0].Categories[1].Category != "My Projects" {
		t.Errorf("categories not split: %+v", cat[0].Categories)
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

// Post 2 was written second and changed last but one. Its card says 2022, so it
// belongs above the 2020 posts, on /posts and on its category page.
func TestPostsAreListedByTheDateTheyShow(t *testing.T) {
	writeFixture(t, []Item{
		{PostID: 0, Categories: "X", ModifiedDate: "August 10th, 2019"},
		{PostID: 2, Categories: "X", ModifiedDate: "March 18th, 2022"},
		{PostID: 3, Categories: "X", ModifiedDate: "May 20th, 2020"},
		{PostID: 4, Categories: "X", ModifiedDate: "November 26th, 2020"},
		{PostID: 5, Categories: "X", ModifiedDate: "March 20th, 2022"},
		{PostID: 6, Categories: "X", ModifiedDate: "soon"},
	})
	want := []int{5, 2, 4, 3, 0, 6}
	for name, got := range map[string][]Article{"all": GetArticlePanels(), "category": GetCategoryPageArticlePanels("X")} {
		ids := []int{}
		for _, a := range got {
			ids = append(ids, a.PostID)
		}
		if !slices.Equal(ids, want) {
			t.Errorf("%s: %v, want %v", name, ids, want)
		}
	}
	for text, want := range map[string]string{
		"March 1st, 2022": "2022-03-01", "March 2nd, 2022": "2022-03-02", "August 23rd, 2019": "2019-08-23", "August 10, 2019": "2019-08-10", "": "0001-01-01",
	} {
		if got := shownDate(Article{ModifiedDate: text}).Format(time.DateOnly); got != want {
			t.Errorf("shownDate(%q) = %s, want %s", text, got, want)
		}
	}
}
