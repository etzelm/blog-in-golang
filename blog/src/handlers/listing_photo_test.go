package handlers

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func photoJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{uint8(x * 7), uint8(y * 13), uint8((x ^ y) * 3), 255})
		}
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// stubPhotos answers every stored photo with status and body, counting fetches.
func stubPhotos(t *testing.T, status int, body []byte) *int {
	t.Helper()
	fetches := 0
	old, oldCache := fetchPhoto, photos
	fetchPhoto = func(_ context.Context, src string) (*http.Response, error) {
		fetches++
		return &http.Response{StatusCode: status, Body: io.NopCloser(bytes.NewReader(body))}, nil
	}
	photos = newPhotoCache(photoCacheBytes)
	t.Cleanup(func() { fetchPhoto, photos = old, oldCache })
	return &fetches
}

func getPhoto(w, src string) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/realtor/photo", ListingPhotoGETAPI)
	rec := httptest.NewRecorder()
	q := url.Values{"w": {w}, "src": {src}}
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/realtor/photo?"+q.Encode(), nil))
	return rec
}

const storedPhoto = imageURLBase + "media/someone@example.com/big-house.jpg"

func TestListingPhotoScalesAStoredPhoto(t *testing.T) {
	orig := photoJPEG(t, 1600, 900)
	fetches := stubPhotos(t, http.StatusOK, orig)
	rec := getPhoto("800", storedPhoto)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d, want 200", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "image/jpeg" {
		t.Errorf("Content-Type %q", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "public, max-age=604800" {
		t.Errorf("Cache-Control %q", cc)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(rec.Body.Bytes()))
	if err != nil || cfg.Width != 800 || cfg.Height != 450 {
		t.Fatalf("got %dx%d (%v), want 800x450", cfg.Width, cfg.Height, err)
	}
	if rec.Body.Len() >= len(orig) {
		t.Errorf("scaled photo %d bytes, stored %d", rec.Body.Len(), len(orig))
	}
	// the second visitor gets it from memory
	if again := getPhoto("800", storedPhoto); again.Code != http.StatusOK || !bytes.Equal(again.Body.Bytes(), rec.Body.Bytes()) {
		t.Errorf("second answer differs: %d", again.Code)
	}
	if *fetches != 1 {
		t.Errorf("fetched %d times, want 1", *fetches)
	}
}

func TestListingPhotoSendsSmallPhotosAsStored(t *testing.T) {
	for name, body := range map[string][]byte{"narrower than asked": photoJPEG(t, 300, 200), "not jpeg or png": []byte("RIFF....WEBPVP8 ")} {
		t.Run(name, func(t *testing.T) {
			fetches := stubPhotos(t, http.StatusOK, body)
			for i := 0; i < 2; i++ {
				rec := getPhoto("480", storedPhoto)
				if rec.Code != http.StatusFound || rec.Header().Get("Location") != storedPhoto {
					t.Fatalf("got %d to %q, want 302 to the stored photo", rec.Code, rec.Header().Get("Location"))
				}
			}
			if *fetches != 1 {
				t.Errorf("fetched %d times, want 1", *fetches)
			}
		})
	}
}

func TestListingPhotoUnreadablePhotoIs502(t *testing.T) {
	fetches := stubPhotos(t, http.StatusForbidden, []byte("<Error/>"))
	for i := 0; i < 2; i++ {
		rec := getPhoto("480", storedPhoto)
		if rec.Code != http.StatusBadGateway {
			t.Fatalf("status %d, want 502", rec.Code)
		}
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("Cache-Control %q, want no-store", rec.Header().Get("Cache-Control"))
		}
	}
	if *fetches != 2 {
		t.Errorf("a failure was remembered: %d fetches", *fetches)
	}
}

func TestListingPhotoTooBigIs502(t *testing.T) {
	stubPhotos(t, http.StatusOK, make([]byte, photoMaxSourceBytes+1))
	if rec := getPhoto("480", storedPhoto); rec.Code != http.StatusBadGateway {
		t.Fatalf("status %d, want 502", rec.Code)
	}
}

func TestListingPhotoRefusesOtherAddressesAndWidths(t *testing.T) {
	fetches := stubPhotos(t, http.StatusOK, photoJPEG(t, 1600, 900))
	cases := map[string][2]string{
		"other host":        {"480", "https://example.com/media/a.jpg"},
		"look-alike host":   {"480", "https://files.mitchelletzel.com.example.com/media/a.jpg"},
		"outside media":     {"480", imageURLBase + "full-house.jpg"},
		"climbs out":        {"480", imageURLBase + "media/../secret.jpg"},
		"encoded climb":     {"480", imageURLBase + "media/%2e%2e/secret.jpg"},
		"query":             {"480", storedPhoto + "?x=1"},
		"user info":         {"480", "https://u@files.mitchelletzel.com/media/a.jpg"},
		"plain http":        {"480", "http://files.mitchelletzel.com/media/a.jpg"},
		"very long":         {"480", imageURLBase + "media/" + strings.Repeat("a", 600) + ".jpg"},
		"width not offered": {"555", storedPhoto},
		"no width":          {"", storedPhoto},
		"no address":        {"480", ""},
	}
	for name, c := range cases {
		if rec := getPhoto(c[0], c[1]); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", name, rec.Code)
		}
	}
	if *fetches != 0 {
		t.Errorf("fetched %d times for refused requests", *fetches)
	}
}

func TestShrinkAveragesTheSourcePixels(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 4, 2))
	for x := 0; x < 4; x++ {
		for y := 0; y < 2; y++ {
			v := uint8(0)
			if x >= 2 {
				v = 200
			}
			img.Set(x, y, color.RGBA{v, v / 2, 10, 255})
		}
	}
	out := shrink(img, 2)
	if out.Bounds().Dx() != 2 || out.Bounds().Dy() != 1 {
		t.Fatalf("size %v, want 2x1", out.Bounds())
	}
	if got := out.RGBAAt(0, 0); got != (color.RGBA{0, 0, 10, 255}) {
		t.Errorf("left %v", got)
	}
	if got := out.RGBAAt(1, 0); got != (color.RGBA{200, 100, 10, 255}) {
		t.Errorf("right %v", got)
	}
}

func TestPhotoCacheDropsTheLeastRecentlyUsed(t *testing.T) {
	pc := newPhotoCache(10)
	pc.put("a", []byte("aaaa"))
	pc.put("b", []byte("bbbb"))
	pc.get("a")
	pc.put("c", []byte("cccc"))
	if _, ok := pc.get("b"); ok {
		t.Error("b should be gone")
	}
	for _, k := range []string{"a", "c"} {
		if _, ok := pc.get(k); !ok {
			t.Errorf("%s should stay", k)
		}
	}
	pc.put("huge", make([]byte, 11))
	if _, ok := pc.get("huge"); ok {
		t.Error("an entry over the limit is not kept")
	}
	if pc.bytes != 8 {
		t.Errorf("bytes %d, want 8", pc.bytes)
	}
}
