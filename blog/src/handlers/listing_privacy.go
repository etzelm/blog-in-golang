package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/gin-gonic/gin"
)

// The demo's stored listings name their owner by Google email: in User, and
// in the address of every uploaded photo (media/<email>/...). DynamoDB keeps
// both (the owner condition on writes needs User). What a read sends out is
// a listingView: no User, a "mine" flag worked out here from a verified
// Google ID token, and for listings that are not the caller's, every photo
// address holding an email replaced by /realtor/photo?id=<digest>, which
// this server resolves back to the stored photo.

// listingView is a listing as the read routes send it.
type listingView struct {
	models.Listing
	// User shadows the embedded owner email; it is never set, so the JSON
	// has no User at all.
	User string `json:"User,omitempty"`
	// Mine is true when the request carried a valid Google ID token for the
	// listing's owner.
	Mine bool `json:"mine"`
}

// viewerEmail returns the verified email of the caller, or "" when the
// request has no valid Google ID token. Reads never fail over a bad token.
func viewerEmail(c *gin.Context) string {
	h := c.GetHeader("Authorization")
	if googleClientID() == "" || len(h) < 8 || !strings.EqualFold(h[:7], "Bearer ") {
		return ""
	}
	email, err := verifyGoogleIDToken(c.Request.Context(), strings.TrimSpace(h[7:]))
	if err != nil || !emailPattern.MatchString(email) {
		return ""
	}
	return email
}

// readHeaders marks a read whose body depends on the caller's token.
func readHeaders(c *gin.Context) {
	c.Header("Vary", "Authorization")
	if c.GetHeader("Authorization") != "" {
		c.Header("Cache-Control", "private, no-cache")
		return
	}
	c.Header("Cache-Control", "no-cache")
}

func listingViews(listings []models.Listing, viewer string) []listingView {
	out := make([]listingView, 0, len(listings))
	for _, l := range listings {
		mine := viewer != "" && strings.EqualFold(l.User, viewer)
		if !mine {
			l.ListPhoto = publicPhoto(l.ListPhoto)
			if l.PhotoArray != nil {
				photos := make([]string, len(l.PhotoArray))
				for i, p := range l.PhotoArray {
					photos[i] = publicPhoto(p)
				}
				l.PhotoArray = photos
			}
		}
		l.User = ""
		out = append(out, listingView{Listing: l, Mine: mine})
	}
	return out
}

// photoByID is the address a visitor gets for a stored photo whose address
// holds an email.
const photoByID = "/realtor/photo?id="

var photoIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

func hasEmail(s string) bool {
	return strings.Contains(s, "@") || strings.Contains(strings.ToLower(s), "%40")
}

// publicPhoto returns src, or its /realtor/photo?id= stand-in when src holds
// an email. An address with an email that is not a stored photo is dropped.
func publicPhoto(src string) string {
	if !hasEmail(src) {
		return src
	}
	stored, ok := photoSource(src)
	if !ok {
		return ""
	}
	sum := sha256.Sum256([]byte(stored))
	id := hex.EncodeToString(sum[:16])
	photoIDs.remember(id, stored)
	return photoByID + id
}

// photoIndex maps photo ids to stored photo addresses. It fills as listings
// are read; an id it has not seen (after a restart) refills it from the
// listings, at most once per photoIndexRefill.
type photoIndex struct {
	mu       sync.Mutex
	ids      map[string]string
	refillMu sync.Mutex
	last     time.Time
}

const photoIndexRefill = 30 * time.Second

var photoIDs = &photoIndex{ids: map[string]string{}}

// loadListings reads every listing; a seam for tests.
var loadListings = models.GetRealtorListings

func (p *photoIndex) remember(id, src string) {
	p.mu.Lock()
	p.ids[id] = src
	p.mu.Unlock()
}

func (p *photoIndex) get(id string) (string, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	src, ok := p.ids[id]
	return src, ok
}

func (p *photoIndex) lookup(id string) (string, bool) {
	if src, ok := p.get(id); ok {
		return src, true
	}
	p.refillMu.Lock()
	defer p.refillMu.Unlock()
	if src, ok := p.get(id); ok {
		return src, true
	}
	if time.Since(p.last) < photoIndexRefill {
		return "", false
	}
	p.last = time.Now()
	listingViews(loadListings(), "")
	return p.get(id)
}

// listingPhotoByID answers GET /realtor/photo?id=<id>[&w=<width>]. The
// stored address is never sent to the visitor (not even as a redirect):
// the photo comes through this server.
func listingPhotoByID(c *gin.Context, id string) {
	src, ok := "", photoIDPattern.MatchString(id)
	if ok {
		src, ok = photoIDs.lookup(id)
	}
	if !ok {
		c.Header("Cache-Control", "no-store")
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	var body []byte
	if ws := c.Query("w"); ws != "" {
		w, valid := photoWidth(ws)
		if !valid {
			c.AbortWithStatus(http.StatusBadRequest)
			return
		}
		if body, ok = scaledPhoto(c, src, w); !ok {
			return
		}
	}
	if len(body) == 0 {
		var err error
		if body, err = readStoredPhoto(c.Request.Context(), src); err != nil {
			c.Header("Cache-Control", "no-store")
			c.AbortWithStatus(http.StatusBadGateway)
			return
		}
	}
	c.Header("Cache-Control", "public, max-age=604800")
	c.Data(http.StatusOK, http.DetectContentType(body), body)
}

var errPhotoUnreadable = errors.New("stored photo unreadable")

// readLimited reads r, failing past limit bytes.
func readLimited(r io.Reader, limit int64) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > limit {
		return nil, errPhotoUnreadable
	}
	return raw, nil
}

// readStoredPhoto reads a stored photo as it is; only images are passed on.
func readStoredPhoto(ctx context.Context, src string) ([]byte, error) {
	resp, err := fetchPhoto(ctx, src)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errPhotoUnreadable
	}
	raw, err := readLimited(resp.Body, photoMaxSourceBytes)
	if err != nil {
		return nil, err
	}
	if !strings.HasPrefix(http.DetectContentType(raw), "image/") {
		return nil, errPhotoUnreadable
	}
	return raw, nil
}

// MyListingsGETAPI : GET /listings/mine, the signed-in user's listings
// (taken off the market ones too), filtered here by the verified token.
func MyListingsGETAPI(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	email, ok := requireGoogleUser(c)
	if !ok {
		return
	}
	mine := []models.Listing{}
	for _, l := range models.GetRealtorListings() {
		if strings.EqualFold(l.User, email) {
			mine = append(mine, l)
		}
	}
	c.JSON(http.StatusOK, listingViews(mine, email))
}
