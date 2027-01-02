package main

import (
	"os"
	"strings"
	"testing"
)

// Shader numbers lose the zero before or after the point; words, swizzles,
// exponents, other numbers and the lines squeeze leaves alone keep theirs.
func TestFloatsShaderLines(t *testing.T) {
	in := "const s=`x\nfloat a=0.5*b+1.0-c/2.00,d=10.0,e=1.05,f=0.0;\nvec2 g=vec2(0.25,-0.75).xy*h0.5;\nfloat k=1.0e3+2.0;\n#define X 1.0\nfloat v = 0.5; // note\nvec2 u = ${0.5};\n}`;const y=0.5;"
	want := "const s=`x\nfloat a=.5*b+1.-c/2.,d=10.,e=1.05,f=0.;\nvec2 g=vec2(.25,-.75).xy*h0.5;\nfloat k=1.0e3+2.;\n#define X 1.0\nfloat v = 0.5; // note\nvec2 u = ${0.5};\n}`;const y=0.5;"
	if got := floats(in); got != want {
		t.Errorf("floats:\n%s\nwant:\n%s", got, want)
	}
}

// Shader numbers are shortened inside strip too, and the same input always
// gives the same output.
func TestStripFoldsAndIsStable(t *testing.T) {
	src := "export function f(a) { if (a === undefined) { return true; } return 60 * 60 * 1000 + a; }\nexport const s = `void main() {\n  float a = 0.5;\n}`;\n"
	first, err := strip(src)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"function f(", "float a=.5;"} {
		if !strings.Contains(first, want) {
			t.Errorf("no %q in %s", want, first)
		}
	}
	for i := 0; i < 5; i++ {
		if again, _ := strip(src); again != first {
			t.Fatalf("not stable:\n%s\n%s", first, again)
		}
	}
}

// The whole site twice: the same bytes both times.
func TestSiteScriptsStable(t *testing.T) {
	out := [2]string{}
	for i := range out {
		dir := t.TempDir()
		if err := os.CopyFS(dir, os.DirFS("../../../public/js")); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := run(dir); err != nil {
			t.Fatal(err)
		}
		b, _ := os.ReadFile(dir + "/terrain/shaders.js")
		w, _ := os.ReadFile(dir + "/terrain/world.js")
		out[i] = string(b) + string(w)
	}
	if out[0] != out[1] {
		t.Error("two runs over the site's scripts differ")
	}
}
