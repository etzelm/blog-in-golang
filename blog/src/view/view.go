// Package view holds the html/template helpers the blog templates use.
package view

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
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
		"splitStat": SplitStat,
		"sliders":   FocusableSliders,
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

// Stat is a highlight value split for display: the figure is shown large and
// the rest as a small label. Figure + " " + Rest is the original text.
type Stat struct {
	Figure string
	Rest   string
}

// SplitStat splits a highlight value at its first space, so
// "~40-50% a month in cloud spend" becomes "~40-50%" and "a month in cloud
// spend". A value without a space is all figure.
func SplitStat(s string) Stat {
	figure, rest, _ := strings.Cut(s, " ")
	return Stat{Figure: figure, Rest: rest}
}

// FocusableSliders makes the scroll-snap slide tracks in stored article HTML
// reachable by keyboard before (and without) site.js: each
// <div class="slider__slides"> gets tabindex="0", role="region" and a label,
// the same attributes site.js sets when it adds the slide buttons.
func FocusableSliders(h template.HTML) template.HTML {
	const tag = `<div class="slider__slides">`
	s := string(h)
	if !strings.Contains(s, tag) {
		return h
	}
	var b strings.Builder
	n := 0
	for {
		i := strings.Index(s, tag)
		if i < 0 {
			b.WriteString(s)
			break
		}
		n++
		b.WriteString(s[:i])
		fmt.Fprintf(&b, `<div class="slider__slides" tabindex="0" role="region" aria-label="Slides %d">`, n)
		s = s[i+len(tag):]
	}
	return template.HTML(b.String())
}
