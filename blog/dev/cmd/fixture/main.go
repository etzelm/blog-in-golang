// Command fixture writes the article fixture JSON used by ARTICLES_FIXTURE:
//
//	go run ./dev/cmd/fixture -articles ../daemon/articles -out /tmp/articles.json
//	ARTICLES_FIXTURE=/tmp/articles.json LISTINGS_FIXTURE_DIR=../realtor/test-data go run .
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"github.com/etzelm/blog-in-golang/dev/fixture"
)

func main() {
	dir := flag.String("articles", "../daemon/articles", "daemon/articles directory")
	out := flag.String("out", "articles.json", "output JSON file")
	flag.Parse()
	if err := run(*dir, *out); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(dir, out string) error {
	items, err := fixture.Build(dir)
	if err != nil {
		return err
	}
	raw, err := json.MarshalIndent(items, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(out, raw, 0o644); err != nil {
		return err
	}
	fmt.Printf("wrote %d articles to %s\n", len(items), out)
	return nil
}
