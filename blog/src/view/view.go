// Package view holds the html/template helpers the blog templates use.
package view

import (
	"crypto/sha256"
	"encoding/hex"
	"html/template"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

// Funcs returns the template FuncMap. Register it before LoadHTMLGlob.
func Funcs() template.FuncMap {
	return template.FuncMap{
		"asset":     AssetURL,
		"lazy":      LazyImages,
		"trimColon": TrimColon,
	}
}

// PublicRoot is the directory that backs the /public URL prefix.
var PublicRoot = "./public"

var assetCache sync.Map

// AssetURL appends a content hash to a /public URL ("?v=1a2b3c4d") so the
// one-year immutable Cache-Control from staticCacheMiddleware never serves a
// stale file after a deploy. Missing files are returned unchanged.
func AssetURL(url string) string {
	if v, ok := assetCache.Load(url); ok {
		return v.(string)
	}
	rel, ok := strings.CutPrefix(url, "/public/")
	if !ok {
		return url
	}
	raw, err := os.ReadFile(filepath.Join(PublicRoot, filepath.FromSlash(rel)))
	if err != nil {
		return url
	}
	sum := sha256.Sum256(raw)
	out := url + "?v=" + hex.EncodeToString(sum[:])[:10]
	assetCache.Store(url, out)
	return out
}

var imgTag = regexp.MustCompile(`<img\s`)

// LazyImages adds loading="lazy" and decoding="async" to every <img> in
// stored article HTML that does not set loading itself.
func LazyImages(h template.HTML) template.HTML {
	s := string(h)
	if !strings.Contains(s, "<img") {
		return h
	}
	return template.HTML(imgTag.ReplaceAllStringFunc(s, func(m string) string {
		return `<img loading="lazy" decoding="async" `
	}))
}

// TrimColon drops a trailing colon from résumé labels such as
// "Main Solo Projects:" so they read as headings.
func TrimColon(s string) string {
	return strings.TrimSuffix(strings.TrimSpace(s), ":")
}
