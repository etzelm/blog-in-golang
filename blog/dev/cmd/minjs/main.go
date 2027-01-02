// Command minjs takes the comments and spare white space out of the browser
// scripts and shortens the names inside them, in place. The images run it on
// their own copy of public/js (blog/Dockerfile and web/e2e/Dockerfile), so the
// files in the repository stay readable and visitors don't download the notes
// in them. That and the names are two fifths of the scripts' compressed size.
// The code stays as it is, and so does every name another file or the page
// uses. The shaders are text to esbuild: their own comment lines go too.
//
//	go run ./dev/cmd/minjs public/js
package main

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/evanw/esbuild/pkg/api"
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: minjs <directory>")
		os.Exit(2)
	}
	files, before, after, err := run(os.Args[1])
	if err != nil {
		fmt.Fprintln(os.Stderr, "minjs:", err)
		os.Exit(1)
	}
	fmt.Printf("minjs: %d files, %d to %d bytes\n", files, before, after)
}

// run rewrites every .js file under dir. It stops at the first one it cannot
// read, parse or write, and finding none is an error too: the image build must
// fail rather than ship something half done.
func run(dir string) (files, before, after int, err error) {
	err = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".js") {
			return err
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		out, err := strip(string(src))
		if err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
		files, before, after = files+1, before+len(src), after+len(out)
		return os.WriteFile(path, []byte(out), 0o644)
	})
	if err == nil && files == 0 {
		err = fmt.Errorf("no .js files under %s", dir)
	}
	return files, before, after, err
}

// a line of a shader that is only a comment, and the indent of the others. After
// esbuild the only line breaks left are those inside template strings
var (
	shaderNote   = regexp.MustCompile("\\n[ \\t]*//[^\\n`$]*(\\n|$)")
	shaderIndent = regexp.MustCompile("\\n[ \\t]+")
	shaderSpace  = regexp.MustCompile(` ?(==|!=|<=|>=|\+=|-=|\*=|/=|&&|\|\||[=+*/<>,;{}()?:]) ?`)
)

// squeeze takes the spaces around operators out of the lines of a shader (the
// lines after a line break). It leaves preprocessor lines alone (a space can
// matter there), lines that hold JavaScript (${ or a backtick) or a comment,
// and any line where a lost space would join two signs into one (++, --, /*).
func squeeze(code string) string {
	lines := strings.Split(code, "\n")
	for i := 1; i < len(lines); i++ {
		l := lines[i]
		if strings.HasPrefix(l, "#") || strings.Contains(l, "${") || strings.Contains(l, "`") || strings.Contains(l, "//") {
			continue
		}
		s := shaderSpace.ReplaceAllString(l, "$1")
		joined := false
		for _, t := range []string{"++", "--", "/*"} {
			joined = joined || strings.Count(s, t) > strings.Count(l, t)
		}
		if !joined {
			lines[i] = s
		}
	}
	return strings.Join(lines, "\n")
}

// a float with a zero before or after its point, in a shader line
var (
	leadZero  = regexp.MustCompile(`([^\w.])0\.(\d)`)
	trailZero = regexp.MustCompile(`(\d)\.0+([^\w.]|$)`)
)

// floats drops the zero in front of or behind a shader number's point (0.5 is
// .5, 1.0 is 1.), which means the same in GLSL. It skips the same lines squeeze
// does, and leaves exponents (1.0e3) and swizzles alone.
func floats(code string) string {
	lines := strings.Split(code, "\n")
	for i := 1; i < len(lines); i++ {
		l := lines[i]
		if strings.HasPrefix(l, "#") || strings.Contains(l, "${") || strings.Contains(l, "`") || strings.Contains(l, "//") {
			continue
		}
		lines[i] = leadZero.ReplaceAllString(trailZero.ReplaceAllString(l, "$1.$2"), "$1.$2")
	}
	return strings.Join(lines, "\n")
}

// strip returns src without comments and spare white space, its own names cut
// short. Imports, exports and the text of strings stay, and of templates (the
// shaders) all but comment lines, indents and the spaces around operators.
func strip(src string) (string, error) {
	r := api.Transform(src, api.TransformOptions{
		Loader: api.LoaderJS, Target: api.ESNext, Charset: api.CharsetUTF8,
		MinifyWhitespace: true, MinifyIdentifiers: true, LegalComments: api.LegalCommentsInline,
	})
	if len(r.Errors) > 0 {
		return "", fmt.Errorf("%s", r.Errors[0].Text)
	}
	code := string(r.Code)
	for {
		next := shaderNote.ReplaceAllString(code, "\n")
		if next == code {
			return floats(squeeze(shaderIndent.ReplaceAllString(code, "\n"))), nil
		}
		code = next // notes on neighbouring lines share a line break
	}
}
