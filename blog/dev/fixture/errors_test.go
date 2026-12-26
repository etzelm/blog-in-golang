package fixture

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// article writes one fake article directory: <name>/<name>.go plus the html files.
func article(t *testing.T, root, name, src string, withHTML bool) {
	t.Helper()
	dir := filepath.Join(root, name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if src != "" {
		if err := os.WriteFile(filepath.Join(dir, name+".go"), []byte(src), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if withHTML {
		for _, f := range []string{"articlePicture.html", "panelPicture.html", name + ".html"} {
			if err := os.WriteFile(filepath.Join(dir, f), []byte("<p>"+f+"</p>"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
}

const header = "package x\nimport \"github.com/etzelm/blog-in-golang/src/models\"\nfunc F() {\n\tap, pp, hh := \"\", \"\", \"\"\n\t_ = models.Item{\n"

func TestBuildParsesLiteralForms(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "README.md"), []byte("not a dir"), 0o644); err != nil {
		t.Fatal(err)
	}
	article(t, root, "ok", header+"\t\tArticlePicture: ap, PanelPicture: pp, HTMLHold: hh,\n\t\tAuthor: (\"A\" + \"B\"), Categories: \"X,Y\", CreatedDate: \"c\", ModifiedDate: \"m\",\n\t\tExcerpt: \"e\", PostID: 7, PostTitle: \"T\", ShortTitle: \"S\", PostType: \"standard\",\n\t}\n}\n", true)
	items, err := Build(root)
	if err != nil {
		t.Fatal(err)
	}
	it := items[0]
	if len(items) != 1 || it.PostID != 7 || it.Author != "AB" || it.HTMLHold != "<p>ok.html</p>" || it.PanelPicture != "<p>panelPicture.html</p>" || it.ArticlePicture != "<p>articlePicture.html</p>" {
		t.Fatalf("unexpected item %+v", it)
	}
}

func TestBuildErrors(t *testing.T) {
	cases := map[string]struct {
		src      string
		withHTML bool
		want     string
	}{
		"missing go file":  {"", true, "no such file"},
		"parse error":      {"package x\nfunc {", true, "expected"},
		"no item literal":  {"package x\nfunc F() {}\n", true, "no models.Item literal"},
		"missing html":     {header + "\t\tHTMLHold: hh,\n\t}\n}\n", false, "HTMLHold"},
		"bad post id":      {header + "\t\tPostID: \"x\",\n\t}\n}\n", true, "invalid syntax"},
		"bad operator":     {header + "\t\tAuthor: \"a\" - \"b\",\n\t}\n}\n", true, "unsupported operator"},
		"bad left operand": {header + "\t\tAuthor: ap + \"b\",\n\t}\n}\n", true, "unsupported expression"},
		"identifier value": {header + "\t\tAuthor: ap,\n\t}\n}\n", true, "unsupported expression"},
	}
	for name, c := range cases {
		root := t.TempDir()
		article(t, root, "a", c.src, c.withHTML)
		_, err := Build(root)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: err = %v, want it to contain %q", name, err, c.want)
		}
	}
	if _, err := Build(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Error("missing root must error")
	}
}

func TestBuildIgnoresPositionalElements(t *testing.T) {
	root := t.TempDir()
	article(t, root, "p", "package x\ntype I struct{ A string }\nvar _ = I{\"positional\"}\nvar _ = struct{ models struct{ Item int } }{}\nfunc F() { _ = models.Item{\"positional\"} }\n", true)
	items, err := Build(root)
	if err != nil || len(items) != 1 || items[0].PostTitle != "" {
		t.Fatalf("positional literal: %+v, %v", items, err)
	}
}
