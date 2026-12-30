package main

import (
	"html"
	"net/http"
	"regexp"
	"strings"
	"testing"
)

// A tab or a search result has to say whose site it is, and every page a visitor
// can reach from the menu describes itself instead of using the fallback line.
func TestIntegrationPagesNameTheSiteAndDescribeThemselves(t *testing.T) {
	r, _ := integrationServer(t)
	seen := map[string]string{}
	for path, title := range map[string]string{
		"/": "Mitchell Etzel", "/posts": "Blog Posts · Mitchell Etzel", "/contact": "Contact Me · Mitchell Etzel",
		"/category/Disciplines": "Disciplines · Mitchell Etzel",
	} {
		body := html.UnescapeString(get(r, http.MethodGet, path, "").Body.String())
		if !strings.Contains(body, "<title>"+title+"</title>") {
			t.Errorf("GET %s: title is not %q", path, title)
		}
		m := regexp.MustCompile(`<meta name="description" content="([^"]*)">`).FindStringSubmatch(body)
		if m == nil || strings.Contains(m[1], "Sour Beer") {
			t.Errorf("GET %s: no description of its own: %v", path, m)
			continue
		}
		if other, dup := seen[m[1]]; dup {
			t.Errorf("GET %s and %s share a description", path, other)
		}
		seen[m[1]] = path
	}
}
