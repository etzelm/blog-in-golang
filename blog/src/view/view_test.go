package view

import (
	"html/template"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAssetURLHashesContent(t *testing.T) {
	dir := t.TempDir()
	PublicRoot = dir
	t.Cleanup(func() { PublicRoot = "./public" })
	if err := os.MkdirAll(filepath.Join(dir, "css"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "css", "a.css"), []byte("body{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := AssetURL("/public/css/a.css")
	if !strings.HasPrefix(got, "/public/css/a.css?v=") || len(got) != len("/public/css/a.css?v=")+10 {
		t.Fatalf("unexpected asset url %q", got)
	}
	if again := AssetURL("/public/css/a.css"); again != got {
		t.Errorf("not stable: %q vs %q", again, got)
	}
	if miss := AssetURL("/public/css/missing.css"); miss != "/public/css/missing.css" {
		t.Errorf("missing file should be unchanged, got %q", miss)
	}
	if other := AssetURL("https://example.com/x.css"); other != "https://example.com/x.css" {
		t.Errorf("non-public url changed: %q", other)
	}
}

func TestLazyImages(t *testing.T) {
	in := template.HTML(`<p>x</p><img src="a.png" alt=""><img
 src="b.png">`)
	out := string(LazyImages(in))
	if strings.Count(out, `loading="lazy"`) != 2 || strings.Count(out, `decoding="async"`) != 2 {
		t.Fatalf("lazy attrs missing: %s", out)
	}
	if !strings.Contains(out, `src="a.png"`) || !strings.Contains(out, `<p>x</p>`) {
		t.Errorf("content changed: %s", out)
	}
	if LazyImages("<p>none</p>") != "<p>none</p>" {
		t.Error("html without images must be unchanged")
	}
}

func TestTrimColon(t *testing.T) {
	cases := map[string]string{"Main Solo Projects:": "Main Solo Projects", "Software Engineer: ": "Software Engineer", "Team": "Team"}
	for in, want := range cases {
		if got := TrimColon(in); got != want {
			t.Errorf("TrimColon(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestFuncsRegistersAll(t *testing.T) {
	f := Funcs()
	for _, name := range []string{"asset", "lazy", "trimColon"} {
		if f[name] == nil {
			t.Errorf("missing func %q", name)
		}
	}
}
