package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestHandlerServesPublicAndPage(t *testing.T) {
	pub, page := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(pub, "a.js"), []byte("js"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(page, "index.html"), []byte("<p>demo</p>"), 0o644); err != nil {
		t.Fatal(err)
	}
	h := handler(pub, page)
	for path, want := range map[string]string{"/public/a.js": "js", "/": "<p>demo</p>"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK || rec.Body.String() != want {
			t.Fatalf("%s: %d %q", path, rec.Code, rec.Body.String())
		}
	}
}
