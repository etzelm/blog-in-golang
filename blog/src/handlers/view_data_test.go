package handlers

import (
	"reflect"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/models"
)

func TestUniqueCategories(t *testing.T) {
	panels := []models.Article{
		{Categories: []models.Category{{Category: "Distributed Systems"}, {Category: "My Projects"}}},
		{Categories: []models.Category{{Category: "Disciplines"}, {Category: "Distributed Systems"}, {Category: " "}}},
	}
	got := uniqueCategories(panels)
	want := []string{"Distributed Systems", "My Projects", "Disciplines"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestReadingMinutes(t *testing.T) {
	if got := readingMinutes("<p>short</p>"); got != 1 {
		t.Errorf("short text: got %d", got)
	}
	body := "<div><p>" + strings.Repeat("word ", 661) + "</p></div>"
	if got := readingMinutes(body); got != 4 {
		t.Errorf("661 words: got %d, want 4", got)
	}
}

func TestNeighbors(t *testing.T) {
	panels := []models.Article{
		{PostID: 5, PostType: "standard"}, {PostID: 4, PostType: "standard"},
		{PostID: 3, PostType: "quote"}, {PostID: 2, PostType: "standard"}, {PostID: 0, PostType: "standard"},
	}
	newer, older := neighbors(panels, 4)
	if newer == nil || newer.PostID != 5 || older == nil || older.PostID != 2 {
		t.Errorf("around 4: newer=%v older=%v", newer, older)
	}
	newer, older = neighbors(panels, 5)
	if newer != nil || older == nil || older.PostID != 4 {
		t.Errorf("around 5: newer=%v older=%v", newer, older)
	}
	newer, older = neighbors(panels, 0)
	if newer == nil || newer.PostID != 2 || older != nil {
		t.Errorf("around 0: newer=%v older=%v", newer, older)
	}
	// the order of the list counts, not the numbers
	byDate := []models.Article{{PostID: 5, PostType: "standard"}, {PostID: 2, PostType: "standard"}, {PostID: 4, PostType: "standard"}}
	newer, older = neighbors(byDate, 2)
	if newer == nil || newer.PostID != 5 || older == nil || older.PostID != 4 {
		t.Errorf("around 2 by date: newer=%v older=%v", newer, older)
	}
	if newer, older = neighbors(byDate, 9); newer != nil || older != nil {
		t.Errorf("a post that is not listed: newer=%v older=%v", newer, older)
	}
}
