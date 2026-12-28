// Command minjs takes the comments and spare white space out of the browser
// scripts, in place. The images run it on their own copy of public/js (blog/
// Dockerfile and web/e2e/Dockerfile), so the files in the repository stay
// readable and visitors don't download the notes in them: that is a third of
// the scripts' compressed size. Names and code are left as they are.
//
//	go run ./dev/cmd/minjs public/js
package main

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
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

// strip returns src without comments and spare white space. Imports, exports,
// names and the text of strings and templates (the shaders) stay.
func strip(src string) (string, error) {
	r := api.Transform(src, api.TransformOptions{
		Loader: api.LoaderJS, Target: api.ESNext, Charset: api.CharsetUTF8,
		MinifyWhitespace: true, LegalComments: api.LegalCommentsInline,
	})
	if len(r.Errors) > 0 {
		return "", fmt.Errorf("%s", r.Errors[0].Text)
	}
	return string(r.Code), nil
}
