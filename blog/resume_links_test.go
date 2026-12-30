package main

import (
	"net/http"
	"regexp"
	"strings"
	"testing"
)

// "Résumé" used to reload the home page, which looks like nothing happened to
// someone who is already on it. It goes to the work history in the header, the
// phone menu and the footer of every page.
func TestIntegrationResumeLinksOpenTheWorkHistory(t *testing.T) {
	r, _ := integrationServer(t)
	link := regexp.MustCompile(`<a href="([^"]*)"[^>]*>Résumé</a>`)
	for _, path := range []string{"/", "/posts", "/article/4", "/contact", "/article/999"} {
		links := link.FindAllStringSubmatch(get(r, http.MethodGet, path, "").Body.String(), -1)
		if len(links) != 3 {
			t.Errorf("GET %s: %d Résumé links, want 3", path, len(links))
		}
		for _, l := range links {
			if l[1] != "/#experience" {
				t.Errorf("GET %s: Résumé links to %q", path, l[1])
			}
		}
	}
	if !strings.Contains(get(r, http.MethodGet, "/", "").Body.String(), `id="experience"`) {
		t.Error("the home page has no #experience")
	}
}
