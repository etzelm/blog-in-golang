// Package view holds the html/template helpers the blog templates use.
package view

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"html/template"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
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
		"commas":    Commas,
		"coord":     Coord,
		"pct":       Pct,
		"dict":      Dict,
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

// Commas formats an integer with thousands separators: 10351 -> "10,351".
func Commas(n int) string {
	s := strconv.Itoa(n)
	neg := strings.HasPrefix(s, "-")
	s = strings.TrimPrefix(s, "-")
	var b strings.Builder
	for i, r := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(r)
	}
	if neg {
		return "-" + b.String()
	}
	return b.String()
}

// Coord formats a latitude/longitude pair as "44.0582° N 121.3153° W".
func Coord(lat, lon float64) string {
	ns, ew := "N", "E"
	if lat < 0 {
		ns = "S"
	}
	if lon < 0 {
		ew = "W"
	}
	return fmt.Sprintf("%.4f° %s %.4f° %s", math.Abs(lat), ns, math.Abs(lon), ew)
}

// Pct formats a percentage for inline CSS custom properties: 12.345 -> "12.35%".
func Pct(v float64) string {
	return strconv.FormatFloat(v, 'f', 2, 64) + "%"
}

// Dict builds a map from key/value pairs so a template can pass several
// values to a sub-template: {{ template "x" (dict "S" "hero" "Eager" true) }}.
func Dict(kv ...any) (map[string]any, error) {
	if len(kv)%2 != 0 {
		return nil, fmt.Errorf("dict: odd number of arguments")
	}
	m := make(map[string]any, len(kv)/2)
	for i := 0; i < len(kv); i += 2 {
		k, ok := kv[i].(string)
		if !ok {
			return nil, fmt.Errorf("dict: key %v is not a string", kv[i])
		}
		m[k] = kv[i+1]
	}
	return m, nil
}
