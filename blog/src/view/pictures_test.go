package view

import (
	"context"
	"html/template"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// listPictures loads a picture list for one test and drops it afterwards.
func listPictures(t *testing.T, list string) {
	t.Helper()
	old := PicturesFile
	PicturesFile = filepath.Join(t.TempDir(), "pictures.json")
	if err := os.WriteFile(PicturesFile, []byte(list), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		PicturesFile = old
		picturesMu.Lock()
		pictures, liveCopies = nil, nil
		picturesMu.Unlock()
	})
	if err := LoadPictures(); err != nil {
		t.Fatal(err)
	}
}

const testList = `{"posts/AB/AB-slide1": {"width": 2000, "height": 1000, "widths": [500, 1000, 2000]},
 "posts/AB/AB-toil": {"width": 800, "height": 610, "widths": [500, 800]}}`

const (
	storedSlide = `<img src="https://files.mitchelletzel.com/posts/AB/AB-slide1-1000.png"
        srcset="https://files.mitchelletzel.com/posts/AB/AB-slide1-2000.png 2000w, https://files.mitchelletzel.com/posts/AB/AB-slide1-500.png 500w"
        sizes="(max-width: 2000px) 100vw, 2000px" alt="Slide one">`
	storedToil  = `<img src="https://files.mitchelletzel.com/posts/AB/AB-toil.png" alt="" class="center-image-long">`
	storedSized = `<img src="https://files.mitchelletzel.com/posts/AB/AB-toil.png" alt="" height="610" width="800">`
	otherImg    = `<img src="https://files.mitchelletzel.com/posts/ZZ/ZZ-x-1000.png" alt=""><img src="https://files.mitchelletzel.com/public/images/icons/icon-one.svg" alt="">`
)

func TestBodyImagesSizePicturesBeforeTheirCopiesAreUp(t *testing.T) {
	listPictures(t, testList)
	in := storedSlide + storedToil + storedSized + otherImg
	got := string(BodyImages(template.HTML(in)))
	want := `<img loading="lazy" decoding="async" width="2000" height="1000" src="https://files.mitchelletzel.com/posts/AB/AB-slide1-1000.png"
        srcset="https://files.mitchelletzel.com/posts/AB/AB-slide1-2000.png 2000w, https://files.mitchelletzel.com/posts/AB/AB-slide1-500.png 500w"
        sizes="` + bodySizes + `" alt="Slide one">` +
		`<img loading="lazy" decoding="async" width="800" height="610" src="https://files.mitchelletzel.com/posts/AB/AB-toil.png" alt="" class="center-image-long">` +
		`<img loading="lazy" decoding="async" src="https://files.mitchelletzel.com/posts/AB/AB-toil.png" alt="" height="610" width="800">` +
		`<img loading="lazy" decoding="async" src="https://files.mitchelletzel.com/posts/ZZ/ZZ-x-1000.png" alt=""><img loading="lazy" decoding="async" src="https://files.mitchelletzel.com/public/images/icons/icon-one.svg" alt="">`
	if got != want {
		t.Errorf("not live:\n got %s\nwant %s", got, want)
	}
	if strings.Contains(got, "<picture>") {
		t.Error("a <picture> before its copies are on the files host")
	}
}

func TestBodyImagesAddModernSourcesOnceLive(t *testing.T) {
	listPictures(t, testList)
	MarkPicturesLive()
	got := string(BodyImages(template.HTML(`<p>` + storedSlide + `</p>` + storedToil + otherImg)))
	slide := `<picture><source type="image/avif" srcset="https://files.mitchelletzel.com/posts/AB/AB-slide1-500.avif 500w, https://files.mitchelletzel.com/posts/AB/AB-slide1-1000.avif 1000w, https://files.mitchelletzel.com/posts/AB/AB-slide1-2000.avif 2000w" sizes="` + bodySizes + `">` +
		`<source type="image/webp" srcset="https://files.mitchelletzel.com/posts/AB/AB-slide1-500.webp 500w, https://files.mitchelletzel.com/posts/AB/AB-slide1-1000.webp 1000w, https://files.mitchelletzel.com/posts/AB/AB-slide1-2000.webp 2000w" sizes="` + bodySizes + `">` +
		`<img loading="lazy" decoding="async" width="2000" height="1000" src="https://files.mitchelletzel.com/posts/AB/AB-slide1-1000.png"`
	if !strings.HasPrefix(got, `<p>`+slide) {
		t.Errorf("slide:\n got %s\nwant prefix <p>%s", got, slide)
	}
	toil := `<picture><source type="image/avif" srcset="https://files.mitchelletzel.com/posts/AB/AB-toil-500.avif 500w, https://files.mitchelletzel.com/posts/AB/AB-toil-800.avif 800w" sizes="` + bodySizes + `">` +
		`<source type="image/webp" srcset="https://files.mitchelletzel.com/posts/AB/AB-toil-500.webp 500w, https://files.mitchelletzel.com/posts/AB/AB-toil-800.webp 800w" sizes="` + bodySizes + `">` +
		`<img loading="lazy" decoding="async" width="800" height="610" src="https://files.mitchelletzel.com/posts/AB/AB-toil.png" alt="" class="center-image-long"></picture>`
	if !strings.Contains(got, `alt="Slide one"></picture></p>`+toil) {
		t.Errorf("toil:\n got %s\nwant %s", got, toil)
	}
	if strings.Count(got, "<picture>") != 2 {
		t.Errorf("only listed pictures get sources: %s", got)
	}
}

func TestBodyImagesWithoutAList(t *testing.T) {
	in := template.HTML(storedToil)
	if got := string(BodyImages(in)); got != `<img loading="lazy" decoding="async" src="https://files.mitchelletzel.com/posts/AB/AB-toil.png" alt="" class="center-image-long">` {
		t.Errorf("got %s", got)
	}
	if got := modernPictures("<p>no pictures</p>"); got != "<p>no pictures</p>" {
		t.Errorf("got %s", got)
	}
}

func TestLoadPicturesErrors(t *testing.T) {
	old := PicturesFile
	t.Cleanup(func() { PicturesFile = old })
	PicturesFile = filepath.Join(t.TempDir(), "missing.json")
	if err := LoadPictures(); err == nil {
		t.Error("a missing list loaded")
	}
	PicturesFile = filepath.Join(t.TempDir(), "bad.json")
	os.WriteFile(PicturesFile, []byte("{"), 0o644)
	if err := LoadPictures(); err == nil || !strings.Contains(err.Error(), "bad.json") {
		t.Errorf("bad list: %v", err)
	}
}

// filesHost answers 200 for the paths in up (and counts HEADs), 404 otherwise.
func filesHost(t *testing.T, up map[string]bool) (*httptest.Server, *atomic.Int32) {
	var heads atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodHead {
			t.Errorf("method %s", r.Method)
		}
		heads.Add(1)
		if up[r.URL.Path] {
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(srv.Close)
	old := checkOrigin
	checkOrigin = srv.URL
	t.Cleanup(func() { checkOrigin = old })
	return srv, &heads
}

func TestCheckPicturesWaitsForEveryCopy(t *testing.T) {
	listPictures(t, testList)
	up := map[string]bool{}
	for _, f := range []string{"AB-toil-500.avif", "AB-toil-800.avif", "AB-toil-500.webp", "AB-toil-800.webp", "AB-slide1-500.avif"} {
		up["/posts/AB/"+f] = true
	}
	_, heads := filesHost(t, up)
	ctx, cancel := context.WithCancel(context.Background())
	changed := make(chan struct{}, 4)
	done := make(chan struct{})
	go func() {
		CheckPictures(ctx, http.DefaultClient, time.Hour, func() { changed <- struct{}{} })
		close(done)
	}()
	select {
	case <-changed:
	case <-time.After(5 * time.Second):
		t.Fatal("no change after the first round")
	}
	picturesMu.RLock()
	toil, slide := liveCopies["posts/AB/AB-toil"], liveCopies["posts/AB/AB-slide1"]
	picturesMu.RUnlock()
	if !toil || slide {
		t.Errorf("live toil %v (want true), slide %v (want false: 5 of its 6 copies are missing)", toil, slide)
	}
	// slide stops at its second copy; toil needs all four
	if n := heads.Load(); n != 6 {
		t.Errorf("%d HEADs, want 6", n)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the check did not stop with its context")
	}
}

func TestCheckPicturesStopsWhenAllAreUp(t *testing.T) {
	listPictures(t, testList)
	up := map[string]bool{}
	for key, p := range pictures {
		for _, u := range copyURLs(key, p) {
			up[strings.TrimPrefix(u, FilesHost)] = true
		}
	}
	_, heads := filesHost(t, up)
	calls := 0
	CheckPictures(context.Background(), http.DefaultClient, time.Hour, func() { calls++ })
	if calls != 1 || heads.Load() != 10 {
		t.Errorf("changed %d times (want 1), %d HEADs (want 10)", calls, heads.Load())
	}
	// a second call has nothing left to ask
	CheckPictures(context.Background(), http.DefaultClient, time.Hour, func() { calls++ })
	if calls != 1 || heads.Load() != 10 {
		t.Errorf("second call: changed %d, %d HEADs", calls, heads.Load())
	}
}

func TestCheckPicturesAsksAgainLater(t *testing.T) {
	listPictures(t, `{"posts/AB/AB-toil": {"width": 800, "height": 610, "widths": [800]}}`)
	var uploaded atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !uploaded.Load() {
			uploaded.Store(true) // the first round sees 404, then the release uploads
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	old := checkOrigin
	checkOrigin = srv.URL
	t.Cleanup(func() { checkOrigin = old })
	done := make(chan struct{})
	go func() {
		CheckPictures(context.Background(), http.DefaultClient, time.Millisecond, func() {})
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("never found the upload")
	}
	picturesMu.RLock()
	defer picturesMu.RUnlock()
	if !liveCopies["posts/AB/AB-toil"] {
		t.Error("not live after the upload")
	}
}

func TestAllAnswerFailures(t *testing.T) {
	if allAnswer(context.Background(), http.DefaultClient, []string{"://bad"}) {
		t.Error("a bad URL answered")
	}
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close()
	if allAnswer(context.Background(), http.DefaultClient, []string{url + "/x.avif"}) {
		t.Error("a closed host answered")
	}
}
