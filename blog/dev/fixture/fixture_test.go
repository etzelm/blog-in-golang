package fixture

import (
	"os"
	"regexp"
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

// The SRE article (post 2) once said "three lessons" while it had five.
// Every "<number> lessons" in its text must match its "Lesson ..." headings.
func TestSRELessonCountMatchesHeadings(t *testing.T) {
	needArticles(t)
	items, err := Build(articlesDir)
	if err != nil {
		t.Fatal(err)
	}
	words := map[string]int{"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10}
	heading := regexp.MustCompile(`<h2[^>]*>\s*Lesson \w+:`)
	counted := regexp.MustCompile(`(?i)\b(one|two|three|four|five|six|seven|eight|nine|ten) lessons\b`)
	found := false
	for _, it := range items {
		if it.PostID != 2 {
			continue
		}
		found = true
		n := len(heading.FindAllString(it.HTMLHold, -1))
		if n != 5 {
			t.Fatalf("want 5 lesson headings, got %d", n)
		}
		for _, m := range counted.FindAllStringSubmatch(it.HTMLHold, -1) {
			if words[strings.ToLower(m[1])] != n {
				t.Errorf("text says %q, the article has %d lessons", m[0], n)
			}
		}
		if !strings.Contains(it.PostTitle, "5") {
			t.Errorf("title %q does not give the count", it.PostTitle)
		}
	}
	if !found {
		t.Fatal("post 2 (the SRE article) not found")
	}
}
