// Command fixture builds a JSON article fixture from daemon/articles so the
// blog can be previewed without DynamoDB or AWS credentials:
//
//	go run ./dev/fixture -articles ../daemon/articles -out /tmp/articles.json
//	ARTICLES_FIXTURE=/tmp/articles.json go run .
//
// It reads each article's Go source (the models.Item literal) and the HTML
// files next to it. It never writes to daemon/ and is not part of the
// production image (the Dockerfile copies only the built binary).
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strconv"

	"github.com/etzelm/blog-in-golang/src/models"
)

func main() {
	dir := flag.String("articles", "../daemon/articles", "daemon/articles directory")
	out := flag.String("out", "articles.json", "output JSON file")
	flag.Parse()
	items, err := Build(*dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	raw, _ := json.MarshalIndent(items, "", "  ")
	if err := os.WriteFile(*out, raw, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Printf("wrote %d articles to %s\n", len(items), *out)
}

// Build returns one Item per article directory, sorted by PostID.
func Build(dir string) ([]models.Item, error) {
	dirs, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	items := []models.Item{}
	for _, d := range dirs {
		if !d.IsDir() {
			continue
		}
		item, err := buildOne(filepath.Join(dir, d.Name()), d.Name())
		if err != nil {
			return nil, fmt.Errorf("%s: %w", d.Name(), err)
		}
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].PostID < items[j].PostID })
	return items, nil
}

func buildOne(dir, name string) (models.Item, error) {
	var item models.Item
	f, err := parser.ParseFile(token.NewFileSet(), filepath.Join(dir, name+".go"), nil, 0)
	if err != nil {
		return item, err
	}
	var lit *ast.CompositeLit
	ast.Inspect(f, func(n ast.Node) bool {
		if c, ok := n.(*ast.CompositeLit); ok {
			if sel, ok := c.Type.(*ast.SelectorExpr); ok && sel.Sel.Name == "Item" {
				lit = c
			}
		}
		return lit == nil
	})
	if lit == nil {
		return item, fmt.Errorf("no models.Item literal")
	}
	read := func(file string) (string, error) {
		b, err := os.ReadFile(filepath.Join(dir, file))
		return string(b), err
	}
	for _, e := range lit.Elts {
		kv, ok := e.(*ast.KeyValueExpr)
		if !ok {
			continue
		}
		key := kv.Key.(*ast.Ident).Name
		var s string
		switch key {
		case "ArticlePicture":
			s, err = read("articlePicture.html")
		case "PanelPicture":
			s, err = read("panelPicture.html")
		case "HTMLHold":
			s, err = read(name + ".html")
		default:
			s, err = evalString(kv.Value)
		}
		if err != nil {
			return item, fmt.Errorf("%s: %w", key, err)
		}
		switch key {
		case "ArticlePicture":
			item.ArticlePicture = s
		case "PanelPicture":
			item.PanelPicture = s
		case "HTMLHold":
			item.HTMLHold = s
		case "Author":
			item.Author = s
		case "Categories":
			item.Categories = s
		case "CreatedDate":
			item.CreatedDate = s
		case "Excerpt":
			item.Excerpt = s
		case "ModifiedDate":
			item.ModifiedDate = s
		case "PostTitle":
			item.PostTitle = s
		case "ShortTitle":
			item.ShortTitle = s
		case "PostType":
			item.PostType = s
		case "PostID":
			if item.PostID, err = strconv.Atoi(s); err != nil {
				return item, err
			}
		}
	}
	return item, nil
}

// evalString evaluates string or int literals and "a" + "b" concatenations.
func evalString(e ast.Expr) (string, error) {
	switch v := e.(type) {
	case *ast.BasicLit:
		if v.Kind == token.STRING {
			return strconv.Unquote(v.Value)
		}
		return v.Value, nil
	case *ast.BinaryExpr:
		if v.Op != token.ADD {
			return "", fmt.Errorf("unsupported operator %s", v.Op)
		}
		l, err := evalString(v.X)
		if err != nil {
			return "", err
		}
		r, err := evalString(v.Y)
		return l + r, err
	case *ast.ParenExpr:
		return evalString(v.X)
	}
	return "", fmt.Errorf("unsupported expression %T", e)
}
