package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/handlers"
)

// The search box looked at titles alone, so "Terraform", which stands in most
// jobs and two posts, found nothing.
func TestIntegrationSearchKnowsTheWordsOfPostsAndResume(t *testing.T) {
	r, items := integrationServer(t)
	w := get(r, http.MethodGet, "/search.json", "")
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") || w.Header().Get("Cache-Control") != handlers.HTMLCacheControl {
		t.Fatalf("GET /search.json: %d %v", w.Code, w.Header())
	}
	if n := w.Body.Len(); n > 40<<10 {
		t.Errorf("%d bytes, want at most 40 KiB", n)
	}
	var got struct{ Entries []handlers.SearchEntry }
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	home := get(r, http.MethodGet, "/", "").Body.String()
	has := map[string]string{}
	posts := 0
	for _, e := range got.Entries {
		has[e.Href] = " " + e.Words + " "
		if id, ok := strings.CutPrefix(e.Href, "/#"); ok {
			if !strings.Contains(home, `id="`+id+`"`) {
				t.Errorf("%q opens %s, which is not on the home page", e.Title, e.Href)
			}
		} else if get(r, http.MethodGet, e.Href, "").Code != 200 {
			t.Errorf("%q opens %s, which is not a page", e.Title, e.Href)
		} else {
			posts++
		}
		if strings.ContainsAny(e.Words, "<>\n") {
			t.Errorf("%s: markup in the words", e.Href)
		}
	}
	if posts != len(items) {
		t.Errorf("%d posts, want %d", posts, len(items))
	}
	for href, words := range map[string][]string{
		"/#job-0": {"terraform", "kubernetes", "chaos-engineering", "chaos", "engineering", "linq"}, "/#job-1": {"mckinsey", "terraform"},
		"/#skills": {"terraform", "aks", "gke", "c++", "node.js"}, "/#education": {"santa", "cruz"}, "/#featured": {"openclaw"},
		"/article/5": {"terraform", "cloudformation"}, "/article/0": {"raft"},
	} {
		for _, word := range words {
			if !strings.Contains(has[href], " "+word+" ") {
				t.Errorf("%s does not hold %q", href, word)
			}
		}
	}
}
