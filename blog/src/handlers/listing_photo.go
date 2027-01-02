package handlers

import (
	"bytes"
	"container/list"
	"context"
	"fmt"
	"image"
	"image/draw"
	"image/jpeg"
	_ "image/png" // decode listing photos stored as PNG
	"io"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// The demo's tiles and listing pages draw the stored photos at a few hundred
// pixels wide, but people upload them straight from a camera (one is
// 3982x1383 and 800 KB). ListingPhotoGETAPI sends a stored photo scaled down
// to one of a few widths, so a phone does not fetch megabytes it shrinks.
// Only photos under imageURLBase + "media/" are fetched: the server never
// follows an address a visitor makes up.

const (
	photoMaxSourceBytes  = 12 << 20
	photoMaxSourcePixels = 40_000_000
	photoQuality         = 78
	photoCacheBytes      = 48 << 20
)

// photoWidths are the widths the demo asks for (tiles and the listing page).
var photoWidths = map[int]bool{480: true, 800: true, 1200: true}

// photoSlots caps the resizes running at once; each holds a decoded photo.
var photoSlots = make(chan struct{}, 2)

// fetchPhoto reads a stored photo; a seam for tests.
var fetchPhoto = func(ctx context.Context, src string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, src, nil)
	if err != nil {
		return nil, err
	}
	return photoClient.Do(req)
}

var photoClient = &http.Client{
	Timeout: 15 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

// photoSource returns src when it names a stored listing photo.
func photoSource(src string) (string, bool) {
	if !strings.HasPrefix(src, imageURLBase+"media/") || len(src) > 512 {
		return "", false
	}
	u, err := url.Parse(src)
	if err != nil || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return "", false
	}
	if u.Scheme+"://"+u.Host+"/" != imageURLBase || path.Clean(u.Path) != u.Path || strings.Contains(u.Path, "..") {
		return "", false
	}
	return u.String(), true
}

// photoCache keeps recent scaled photos, least recently used out first.
type photoCache struct {
	mu    sync.Mutex
	order *list.List
	items map[string]*list.Element
	bytes int
	limit int
}

type photoEntry struct {
	key  string
	body []byte
}

func newPhotoCache(limit int) *photoCache {
	return &photoCache{order: list.New(), items: map[string]*list.Element{}, limit: limit}
}

func (pc *photoCache) get(key string) ([]byte, bool) {
	pc.mu.Lock()
	defer pc.mu.Unlock()
	if e, ok := pc.items[key]; ok {
		pc.order.MoveToFront(e)
		return e.Value.(*photoEntry).body, true
	}
	return nil, false
}

func (pc *photoCache) put(key string, body []byte) {
	pc.mu.Lock()
	defer pc.mu.Unlock()
	if _, ok := pc.items[key]; ok || len(body) > pc.limit {
		return
	}
	pc.items[key] = pc.order.PushFront(&photoEntry{key, body})
	pc.bytes += len(body)
	for pc.bytes > pc.limit {
		last := pc.order.Back()
		ent := last.Value.(*photoEntry)
		pc.order.Remove(last)
		delete(pc.items, ent.key)
		pc.bytes -= len(ent.body)
	}
}

var photos = newPhotoCache(photoCacheBytes)

// errPhotoAsIs means the photo is better sent unchanged (small already, or a
// kind the standard library cannot decode, like WebP).
var errPhotoAsIs = fmt.Errorf("photo is sent as stored")

// ListingPhotoGETAPI : GET /realtor/photo?w=480&src=<stored photo address>
// Answers the photo scaled to w pixels wide as JPEG, or a redirect to the
// stored photo when scaling would not make it smaller. 400 for an address
// that is not a stored photo or a width the demo does not use, 502 when the
// photo cannot be read. With id=<id> instead of src it serves a photo whose
// address is kept from visitors (listingPhotoByID).
func ListingPhotoGETAPI(c *gin.Context) {
	if id, ok := c.GetQuery("id"); ok {
		listingPhotoByID(c, id)
		return
	}
	w, okW := photoWidth(c.Query("w"))
	src, ok := photoSource(c.Query("src"))
	if !okW || !ok {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	body, ok := scaledPhoto(c, src, w)
	if !ok {
		return
	}
	// Uploads get a new random key, so a stored photo never changes.
	c.Header("Cache-Control", "public, max-age=604800")
	if len(body) == 0 {
		c.Redirect(http.StatusFound, src)
		return
	}
	c.Data(http.StatusOK, "image/jpeg", body)
}

// photoWidth reads a width the demo asks for.
func photoWidth(s string) (int, bool) {
	w, err := strconv.Atoi(s)
	return w, err == nil && photoWidths[w]
}

// scaledPhoto returns the photo at width w, or nil when it is better sent as
// stored. On a read failure it has answered 502 and returns false.
func scaledPhoto(c *gin.Context, src string, w int) ([]byte, bool) {
	key := strconv.Itoa(w) + " " + src
	body, hit := photos.get(key)
	if !hit {
		var err error
		body, err = scalePhoto(c.Request.Context(), src, w)
		if err != nil && err != errPhotoAsIs {
			c.Header("Cache-Control", "no-store")
			c.AbortWithStatus(http.StatusBadGateway)
			return nil, false
		}
		// an empty entry remembers "send it as stored"
		photos.put(key, body)
	}
	return body, true
}

func scalePhoto(ctx context.Context, src string, w int) ([]byte, error) {
	select {
	case photoSlots <- struct{}{}:
		defer func() { <-photoSlots }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	resp, err := fetchPhoto(ctx, src)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("photo answered %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, photoMaxSourceBytes+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > photoMaxSourceBytes {
		return nil, fmt.Errorf("photo over %d bytes", photoMaxSourceBytes)
	}
	cfg, kind, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || (kind != "jpeg" && kind != "png") {
		return nil, errPhotoAsIs
	}
	if cfg.Width <= w || cfg.Width*cfg.Height > photoMaxSourcePixels {
		return nil, errPhotoAsIs
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, shrink(img, w), &jpeg.Options{Quality: photoQuality}); err != nil {
		return nil, err
	}
	if out.Len() >= len(raw) {
		return nil, errPhotoAsIs
	}
	return out.Bytes(), nil
}

// shrink scales img down to w pixels wide, each new pixel the average of the
// source pixels it covers (a box filter: sharp enough going down, no extra
// package).
func shrink(img image.Image, w int) *image.RGBA {
	b := img.Bounds()
	sw, sh := b.Dx(), b.Dy()
	h := max(1, (sh*w+sw/2)/sw)
	src := image.NewRGBA(image.Rect(0, 0, sw, sh))
	draw.Draw(src, src.Bounds(), img, b.Min, draw.Src)
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		y0, y1 := y*sh/h, max((y+1)*sh/h, y*sh/h+1)
		for x := 0; x < w; x++ {
			x0, x1 := x*sw/w, max((x+1)*sw/w, x*sw/w+1)
			var r, g, bl, a, n int
			for sy := y0; sy < y1; sy++ {
				row := src.Pix[sy*src.Stride+x0*4 : sy*src.Stride+x1*4]
				for i := 0; i < len(row); i += 4 {
					r += int(row[i])
					g += int(row[i+1])
					bl += int(row[i+2])
					a += int(row[i+3])
					n++
				}
			}
			o := dst.PixOffset(x, y)
			dst.Pix[o], dst.Pix[o+1], dst.Pix[o+2], dst.Pix[o+3] = uint8(r/n), uint8(g/n), uint8(bl/n), uint8(a/n)
		}
	}
	return dst
}
