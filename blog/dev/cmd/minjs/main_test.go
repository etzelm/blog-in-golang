package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, dir, name, src string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestRunStripsCommentsAndShortensNames(t *testing.T) {
	dir := t.TempDir()
	js := write(t, dir, "terrain/a.js", "// a note\nimport { b } from \"./b.js\";\n/* more */\nexport const longName = `void main() {\n  // goes: a note\n  // and one more\n  float a = 1.0; // stays\n#define X 1\n  // ${1}\n}`;\nconst kept = { deep: 1 };\nexport function pick(first) { return b(first) + kept.deep + \"é\"; }\n")
	// what a plain script puts on the page is for other scripts too
	plain := write(t, dir, "b.js", "function shared(argument) { return argument; }\n")
	css := write(t, dir, "a.css", "/* stays */")
	files, before, after, err := run(dir)
	if err != nil || files != 2 || after >= before {
		t.Fatalf("run = %d files, %d to %d bytes, %v", files, before, after, err)
	}
	got, _ := os.ReadFile(js)
	for _, want := range []string{`import{b as `, `from"./b.js"`, "longName", "{\nfloat a = 1.0; // stays\n#define X 1\n// ${1}\n}", "function pick(", ".deep", "é"} {
		if !strings.Contains(string(got), want) {
			t.Errorf("lost %q in %s", want, got)
		}
	}
	for _, gone := range []string{"a note", "more", "goes", "first", "kept"} {
		if strings.Contains(string(got), gone) {
			t.Errorf("kept %q", gone)
		}
	}
	if b, _ := os.ReadFile(plain); !strings.HasPrefix(string(b), "function shared(") || strings.Contains(string(b), "argument") {
		t.Errorf("plain script: %s", b)
	}
	if b, _ := os.ReadFile(css); string(b) != "/* stays */" {
		t.Error("touched a file that is not a script")
	}
}

func TestRunFailsLoudly(t *testing.T) {
	bad := t.TempDir()
	write(t, bad, "a.js", "const = ;")
	for name, dir := range map[string]string{"syntax error": bad, "no scripts": t.TempDir(), "no directory": filepath.Join(bad, "none")} {
		if _, _, _, err := run(dir); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

// Every script of the site goes through, and the whole set loses at least
// two fifths: what the change is for.
func TestSiteScripts(t *testing.T) {
	dir := t.TempDir()
	if err := os.CopyFS(dir, os.DirFS("../../../public/js")); err != nil {
		t.Fatal(err)
	}
	files, before, after, err := run(dir)
	if err != nil || files < 10 || float64(after) > 0.6*float64(before) {
		t.Errorf("run = %d files, %d to %d bytes, %v", files, before, after, err)
	}
}

// Shader lines lose the spaces around operators, but never so that two signs
// join into another, and lines where a space can matter keep theirs.
func TestSqueezeShaderLines(t *testing.T) {
	in := "const s=`x\nfloat a = b * (c + d), e = f <= g ? 1.0 : -h;\nif (a != b && c > d) { e += 1.0; }\n#define X (1.0)\nfloat y = a - -b;\nfloat z = a + +b;\nfloat w = a / *p;\nfloat v = a; // note\nvec2 u = ${v};\n}`;"
	want := "const s=`x\nfloat a=b*(c+d),e=f<=g?1.0:-h;\nif(a!=b&&c>d){e+=1.0;}\n#define X (1.0)\nfloat y=a - -b;\nfloat z = a + +b;\nfloat w = a / *p;\nfloat v = a; // note\nvec2 u = ${v};\n}`;"
	if got := squeeze(in); got != want {
		t.Errorf("squeeze:\n%s\nwant:\n%s", got, want)
	}
}
