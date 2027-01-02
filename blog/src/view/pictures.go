package view

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// The pictures in the text of an article are PNGs on files.mitchelletzel.com
// (posts/<DIR>/<name>[-<width>].png). AVIF and WebP copies of them are in
// blog/files/posts under the same names ("posts/RG/RG-article2-750.avif") and
// reach the files host with a release (studio-workflow.yml). PicturesFile
// lists each picture with its size and the widths of its copies.
//
// BodyImages gives every listed picture its width and height. It puts one in a
// <picture> with an AVIF and a WebP source ahead of the PNG only after every
// copy of it has answered on the files host (CheckPictures), so a build whose
// copies are not uploaded yet (develop before a release) keeps the PNG.

// PicturesFile is the list of copies, relative to the working directory.
var PicturesFile = "./data/pictures.json"

// FilesHost is where the stored pictures and their copies live.
const FilesHost = "https://files.mitchelletzel.com"

// checkOrigin is the host CheckPictures asks (tests use a local one).
var checkOrigin = FilesHost

// Picture is one stored picture: its full size and the widths of its copies.
type Picture struct {
	Width  int   `json:"width"`
	Height int   `json:"height"`
	Widths []int `json:"widths"`
}

var (
	picturesMu sync.RWMutex
	pictures   map[string]Picture // "posts/RG/RG-article2"
	liveCopies map[string]bool
)

// LoadPictures reads PicturesFile. Without it (or with a broken one) no picture
// is touched.
func LoadPictures() error {
	var list map[string]Picture
	raw, err := os.ReadFile(PicturesFile)
	if err == nil {
		if err = json.Unmarshal(raw, &list); err != nil {
			err = fmt.Errorf("%s: %w", PicturesFile, err)
			list = nil
		}
	}
	picturesMu.Lock()
	pictures, liveCopies = list, map[string]bool{}
	picturesMu.Unlock()
	return err
}

// copyURLs are the files host addresses of every copy of a picture.
func copyURLs(key string, p Picture) []string {
	urls := make([]string, 0, 2*len(p.Widths))
	for _, format := range []string{"avif", "webp"} {
		for _, w := range p.Widths {
			urls = append(urls, fmt.Sprintf("%s/%s-%d.%s", checkOrigin, key, w, format))
		}
	}
	return urls
}

// MarkPicturesLive takes every listed picture as uploaded, without asking the
// files host. For a test run without a network (PICTURES_LIVE=1).
func MarkPicturesLive() {
	picturesMu.Lock()
	for key := range pictures {
		liveCopies[key] = true
	}
	picturesMu.Unlock()
}

// CheckPictures asks the files host (HEAD) for every copy of each listed
// picture not yet seen there, and marks a picture live once all of its copies
// answer 200. It asks again every `every` until all are live, and calls changed
// after a round that made one live (the page cache holds the old markup).
func CheckPictures(ctx context.Context, client *http.Client, every time.Duration, changed func()) {
	for {
		picturesMu.RLock()
		todo := map[string]Picture{}
		for key, p := range pictures {
			if !liveCopies[key] {
				todo[key] = p
			}
		}
		picturesMu.RUnlock()
		if len(todo) == 0 {
			return
		}
		keys := make([]string, 0, len(todo))
		for key := range todo {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		found := 0
		for _, key := range keys {
			if allAnswer(ctx, client, copyURLs(key, todo[key])) {
				picturesMu.Lock()
				liveCopies[key] = true
				picturesMu.Unlock()
				found++
			}
		}
		if found > 0 {
			changed()
		}
		if found == len(todo) {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}

// allAnswer is true when every URL answers a HEAD with 200 (it stops at the
// first that does not).
func allAnswer(ctx context.Context, client *http.Client, urls []string) bool {
	for _, u := range urls {
		req, err := http.NewRequestWithContext(ctx, http.MethodHead, u, nil)
		if err != nil {
			return false
		}
		res, err := client.Do(req)
		if err != nil {
			return false
		}
		res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return false
		}
	}
	return true
}

var (
	bodyImg   = regexp.MustCompile(`<img\s[^>]*>`)
	storedPNG = regexp.MustCompile(`src="` + regexp.QuoteMeta(FilesHost) + `/(posts/[\w-]+/[\w-]+?)(?:-\d+)?\.png"`)
	sizesAttr = regexp.MustCompile(`\ssizes="([^"]*)"`)
	widthAttr = regexp.MustCompile(`\swidth="`)
)

// modernPictures gives each listed picture in s its size and, once its copies
// are live, its AVIF and WebP sources.
func modernPictures(s string) string {
	picturesMu.RLock()
	defer picturesMu.RUnlock()
	if len(pictures) == 0 || !strings.Contains(s, "<img") {
		return s
	}
	return bodyImg.ReplaceAllStringFunc(s, func(tag string) string {
		m := storedPNG.FindStringSubmatch(tag)
		if m == nil {
			return tag
		}
		p, ok := pictures[m[1]]
		if !ok {
			return tag
		}
		if !widthAttr.MatchString(tag) {
			tag = fmt.Sprintf(`<img width="%d" height="%d" %s`, p.Width, p.Height, tag[len("<img "):]) // the match starts "<img" and a space
		}
		if !liveCopies[m[1]] {
			return tag
		}
		sizes := bodySizes
		if sm := sizesAttr.FindStringSubmatch(tag); sm != nil {
			sizes = sm[1]
		}
		var b strings.Builder
		b.WriteString("<picture>")
		for _, format := range []string{"avif", "webp"} {
			set := make([]string, len(p.Widths))
			for i, w := range p.Widths {
				set[i] = fmt.Sprintf("%s/%s-%d.%s %dw", FilesHost, m[1], w, format, w)
			}
			fmt.Fprintf(&b, `<source type="image/%s" srcset="%s" sizes="%s">`, format, strings.Join(set, ", "), sizes)
		}
		b.WriteString(tag)
		b.WriteString("</picture>")
		return b.String()
	})
}
