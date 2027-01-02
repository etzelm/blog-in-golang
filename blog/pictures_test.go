package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/view"
)

var (
	storedBodyPNG = regexp.MustCompile(`https://files\.mitchelletzel\.com/(posts/[\w-]+/[\w-]+?)(?:-\d+)?\.png`)
	sourceTag     = regexp.MustCompile(`<source type="image/(avif|webp)" srcset="([^"]*)" sizes="[^"]+">`)
)

// picturesLive loads data/pictures.json as the server does with PICTURES_LIVE=1
// and drops it after the test.
func picturesLive(t *testing.T) map[string]view.Picture {
	t.Helper()
	t.Cleanup(func() {
		view.PicturesFile = filepath.Join(t.TempDir(), "none.json")
		view.LoadPictures()
		view.PicturesFile = "./data/pictures.json"
	})
	startPictureCheck(context.Background(), func(k string) string {
		return map[string]string{"PICTURES_LIVE": "1"}[k]
	}, func() { t.Error("purged the page cache without a check") })
	raw, err := os.ReadFile("data/pictures.json")
	if err != nil {
		t.Fatal(err)
	}
	var list map[string]view.Picture
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatal(err)
	}
	return list
}

// TestArticlePictureCopies: every PNG in the text of an article is listed, has
// every copy the list names in files/posts (and nothing else is there), and its
// page names them in a <picture>. A desktop column (960 px slot) and a sharp
// phone or laptop (1170 and 1920 px) fetch at most the budget per article.
func TestArticlePictureCopies(t *testing.T) {
	r, items := integrationServer(t)
	list := picturesLive(t)

	want := map[string]bool{}
	for key, p := range list {
		if p.Width <= 0 || p.Height <= 0 || len(p.Widths) == 0 || p.Widths[len(p.Widths)-1] != p.Width || !sort.IntsAreSorted(p.Widths) {
			t.Errorf("%s: bad entry %+v", key, p)
		}
		for _, w := range p.Widths {
			for _, f := range []string{"avif", "webp"} {
				want["files/"+key+"-"+strconv.Itoa(w)+"."+f] = true
			}
		}
	}
	filepath.Walk("files/posts", func(path string, info os.FileInfo, err error) error {
		if err != nil {
			t.Fatal(err)
		}
		if !info.IsDir() && !strings.HasSuffix(path, ".md") {
			if !want[path] {
				t.Errorf("%s is not in data/pictures.json", path)
			}
			delete(want, path)
		}
		return nil
	})
	for path := range want {
		t.Errorf("%s is listed but missing", path)
	}

	budgetKiB := map[string][3]int64{ // per article: 960, 1170 and 1920 px slots
		"avif EMR": {175, 275, 380}, "webp EMR": {280, 500, 560},
		"avif IAC": {195, 210, 230}, "webp IAC": {295, 250, 260},
		"avif RG": {210, 350, 575}, "webp RG": {405, 850, 1335},
		"avif SRE": {75, 75, 75}, "webp SRE": {85, 85, 85},
	}
	checked := 0
	for _, it := range items {
		stored := map[string]bool{}
		for _, m := range storedBodyPNG.FindAllStringSubmatch(it.HTMLHold, -1) {
			stored[m[1]] = true
		}
		body := get(r, http.MethodGet, "/article/"+strconv.Itoa(it.PostID), "").Body.String()
		sources := sourceTag.FindAllStringSubmatch(body, -1)
		if len(sources) != 2*len(stored) || strings.Count(body, "<picture>") != len(stored) {
			t.Errorf("article %d: %d stored pictures, %d <picture> and %d sources", it.PostID, len(stored), strings.Count(body, "<picture>"), len(sources))
		}
		dir := ""
		for key := range stored {
			if _, ok := list[key]; !ok {
				t.Errorf("article %d: %s has no copies in data/pictures.json", it.PostID, key)
			}
			dir = strings.Split(key, "/")[1]
		}
		for _, s := range sources {
			var total [3]int64
			for _, px := range []int{0, 1, 2} {
				total[px] = pickedBytes(t, s[2], []int{960, 1170, 1920}[px])
			}
			budget := budgetKiB[s[1]+" "+dir]
			for i := range total {
				budget[i] -= total[i] // what is left, over all of the page's pictures
			}
			budgetKiB[s[1]+" "+dir] = budget
			checked++
		}
	}
	for k, left := range budgetKiB {
		for i, l := range left {
			if l < 0 {
				t.Errorf("%s at %d px: %d KiB over budget", k, []int{960, 1170, 1920}[i], -l)
			}
		}
	}
	if checked != 32 {
		t.Errorf("%d sources checked, want 32 (16 pictures)", checked)
	}
}

// pickedBytes is the size in KiB (rounded up) of the file a browser takes from
// srcset for a slot of px pixels: the smallest at least that wide, else the
// widest.
func pickedBytes(t *testing.T, srcset string, px int) int64 {
	t.Helper()
	var file string
	for _, c := range strings.Split(srcset, ", ") {
		u, w, _ := strings.Cut(c, " ")
		file = strings.Replace(u, view.FilesHost+"/", "files/", 1)
		if n, _ := strconv.Atoi(strings.TrimSuffix(w, "w")); n >= px {
			break
		}
	}
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	return (info.Size() + 1023) / 1024
}

func TestStartPictureCheckWithoutAList(t *testing.T) {
	view.PicturesFile = filepath.Join(t.TempDir(), "none.json")
	t.Cleanup(func() { view.PicturesFile = "./data/pictures.json" })
	startPictureCheck(context.Background(), func(string) string { return "" }, func() { t.Error("purged") })
	if got := view.BodyImages(`<img src="https://files.mitchelletzel.com/posts/RG/RG-article2-1000.png">`); strings.Contains(string(got), "width=") {
		t.Errorf("sized without a list: %s", got)
	}
}

func TestStartPictureCheckAsksTheFilesHost(t *testing.T) {
	t.Cleanup(func() {
		view.PicturesFile = filepath.Join(t.TempDir(), "none.json")
		view.LoadPictures()
		view.PicturesFile = "./data/pictures.json"
	})
	ctx, cancel := context.WithCancel(context.Background())
	cancel() // the check stops at its first request
	startPictureCheck(ctx, func(string) string { return "" }, func() {})
	got := string(view.BodyImages(`<img src="https://files.mitchelletzel.com/posts/RG/RG-article2-1000.png">`))
	if !strings.Contains(got, `width="2000" height="1000"`) || strings.Contains(got, "<picture>") {
		t.Errorf("before the copies answer: %s", got)
	}
}
