package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	ownerA = "owner.a@example.com"
	ownerB = "owner.b@example.com"
)

func photoOf(owner, name string) string { return imageURLBase + "media/" + owner + "/" + name }

// privacyFixture serves listings of two owners from a fixture directory and
// gives each test a fresh photo index.
func privacyFixture(t *testing.T) *googleFixture {
	t.Helper()
	f := newGoogleFixture(t)
	dir := t.TempDir()
	write := func(name string, l models.Listing) {
		b, err := json.Marshal(l)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(dir, name), b, 0o644))
	}
	write("a1.json", models.Listing{MLS: "A1", User: ownerA, Street1: "1 A St", Deleted: "false", LastModified: "3",
		ListPhoto:  photoOf(ownerA, "front.jpg"),
		PhotoArray: []string{photoOf(ownerA, "front.jpg"), photoOf(strings.Replace(ownerA, "@", "%40", 1), "hall.jpg"), "https://files.mitchelletzel.com/full-house.jpg"}})
	write("a2.json", models.Listing{MLS: "A2", User: ownerA, Street1: "2 A St", Deleted: "true", LastModified: "2",
		ListPhoto: photoOf(ownerA, "off.jpg")})
	write("b1.json", models.Listing{MLS: "B1", User: ownerB, Street1: "1 B St", Deleted: "false", LastModified: "1",
		ListPhoto:  "https://elsewhere.example/" + ownerB + "/x.jpg",
		PhotoArray: []string{photoOf(ownerB, "yard.png")}})
	t.Setenv(models.ListingsFixtureEnv, dir)

	old := photoIDs
	photoIDs = &photoIndex{ids: map[string]string{}}
	t.Cleanup(func() { photoIDs = old })

	f.router.GET("/listings", ListingsGETAPI)
	f.router.GET("/listings/mine", MyListingsGETAPI)
	f.router.GET("/listing/:listing", ListingGETAPI)
	f.router.GET("/realtor/photo", ListingPhotoGETAPI)
	return f
}

func (f *googleFixture) get(path, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	f.router.ServeHTTP(w, req)
	return w
}

func decodeViews(t *testing.T, body []byte) []map[string]any {
	t.Helper()
	var out []map[string]any
	require.NoError(t, json.Unmarshal(body, &out))
	return out
}

// assertNoEmail fails when the raw answer holds anything like an address.
func assertNoEmail(t *testing.T, w *httptest.ResponseRecorder) {
	t.Helper()
	body := w.Body.String()
	assert.NotContains(t, body, "@")
	assert.NotContains(t, strings.ToLower(body), "%40")
	assert.NotContains(t, strings.ToLower(body), `\u0040`)
	assertNoEmailHeaders(t, w)
}

// assertNoEmailHeaders is the check for answers whose body is a photo.
func assertNoEmailHeaders(t *testing.T, w *httptest.ResponseRecorder) {
	t.Helper()
	for k, v := range w.Header() {
		assert.NotContains(t, strings.Join(v, " "), "@", k)
	}
}

func TestPublicListingReadsHaveNoEmail(t *testing.T) {
	f := privacyFixture(t)
	wrongSigner := f.mint(t, tokenOpts{signer: f.other, claims: f.claims(ownerA)})
	for name, tc := range map[string]struct{ path, token string }{
		"all listings":                  {"/listings", ""},
		"one listing":                   {"/listing/A1", ""},
		"other owner's listing":         {"/listing/B1", ""},
		"all listings, forged token":    {"/listings", wrongSigner},
		"all listings, malformed token": {"/listings", "not-a-token"},
	} {
		t.Run(name, func(t *testing.T) {
			w := f.get(tc.path, tc.token)
			require.Equal(t, http.StatusOK, w.Code)
			assertNoEmail(t, w)
			assert.Contains(t, w.Header().Get("Vary"), "Authorization")
			views := decodeViews(t, w.Body.Bytes())
			require.NotEmpty(t, views)
			for _, v := range views {
				assert.NotContains(t, v, "User")
				assert.Equal(t, false, v["mine"])
			}
		})
	}
	t.Run("photos become stand-ins, others stay, foreign addresses with an email go", func(t *testing.T) {
		views := decodeViews(t, f.get("/listing/A1", "").Body.Bytes())
		require.Len(t, views, 1)
		photos := views[0]["Photo Array"].([]any)
		assert.True(t, strings.HasPrefix(views[0]["List Photo"].(string), photoByID))
		assert.Equal(t, views[0]["List Photo"], photos[0], "same photo, same stand-in")
		assert.True(t, strings.HasPrefix(photos[1].(string), photoByID))
		assert.Equal(t, "https://files.mitchelletzel.com/full-house.jpg", photos[2])
		b := decodeViews(t, f.get("/listing/B1", "").Body.Bytes())
		assert.Equal(t, "", b[0]["List Photo"])
	})
	t.Run("anonymous reads stay no-cache", func(t *testing.T) {
		assert.Equal(t, "no-cache", f.get("/listings", "").Header().Get("Cache-Control"))
	})
}

func TestListingReadsMarkTheCallersOwn(t *testing.T) {
	f := privacyFixture(t)
	w := f.get("/listings", f.token(t, ownerA))
	require.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "private, no-cache", w.Header().Get("Cache-Control"))
	assert.NotContains(t, w.Body.String(), ownerB)
	assert.NotContains(t, w.Body.String(), `"User"`)
	mine := map[string]bool{}
	for _, v := range decodeViews(t, w.Body.Bytes()) {
		mine[v["MLS"].(string)] = v["mine"].(bool)
		if v["MLS"] == "A1" {
			// the owner gets the real addresses back, to edit and save
			assert.Equal(t, photoOf(ownerA, "front.jpg"), v["List Photo"])
		}
	}
	assert.Equal(t, map[string]bool{"A1": true, "A2": true, "B1": false}, mine)

	one := decodeViews(t, f.get("/listing/A1", f.token(t, strings.ToUpper(ownerA))).Body.Bytes())
	assert.Equal(t, true, one[0]["mine"])
}

func TestMyListingsNeedsAValidToken(t *testing.T) {
	f := privacyFixture(t)
	for name, tok := range map[string]string{
		"no token":     "",
		"wrong signer": f.mint(t, tokenOpts{signer: f.other, claims: f.claims(ownerA)}),
		"wrong aud": f.mint(t, tokenOpts{claims: func() map[string]any {
			c := f.claims(ownerA)
			c["aud"] = "someone-else"
			return c
		}()}),
		"alg none": f.mint(t, tokenOpts{alg: "none", claims: f.claims(ownerA)}),
	} {
		t.Run(name, func(t *testing.T) {
			w := f.get("/listings/mine", tok)
			assert.Equal(t, http.StatusUnauthorized, w.Code)
			assertNoEmail(t, w)
		})
	}
	t.Run("sign-in not set up", func(t *testing.T) {
		tok := f.token(t, ownerA)
		t.Setenv("GOOGLE_CLIENT_ID", "")
		assert.Equal(t, http.StatusServiceUnavailable, f.get("/listings/mine", tok).Code)
	})
}

func TestMyListingsReturnsOnlyTheCallers(t *testing.T) {
	f := privacyFixture(t)
	w := f.get("/listings/mine", f.token(t, ownerA))
	require.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "private, no-store", w.Header().Get("Cache-Control"))
	assert.NotContains(t, w.Body.String(), ownerB)
	views := decodeViews(t, w.Body.Bytes())
	var mls []string
	for _, v := range views {
		mls = append(mls, v["MLS"].(string))
		assert.Equal(t, true, v["mine"])
		assert.NotContains(t, v, "User")
	}
	assert.ElementsMatch(t, []string{"A1", "A2"}, mls, "taken-down listings included")

	w = f.get("/listings/mine", f.token(t, "nobody@example.com"))
	require.Equal(t, http.StatusOK, w.Code)
	assert.JSONEq(t, "[]", w.Body.String())
}

func standIn(t *testing.T, f *googleFixture) string {
	t.Helper()
	views := decodeViews(t, f.get("/listing/A1", "").Body.Bytes())
	return views[0]["List Photo"].(string)
}

func TestPhotoStandInServesThePhotoWithoutItsAddress(t *testing.T) {
	f := privacyFixture(t)
	orig := photoJPEG(t, 1600, 900)
	fetches := stubPhotos(t, http.StatusOK, orig)
	src := standIn(t, f)

	t.Run("scaled", func(t *testing.T) {
		w := f.get(src+"&w=800", "")
		require.Equal(t, http.StatusOK, w.Code)
		assert.Equal(t, "image/jpeg", w.Header().Get("Content-Type"))
		assert.Equal(t, "public, max-age=604800", w.Header().Get("Cache-Control"))
		assert.Less(t, w.Body.Len(), len(orig))
		assertNoEmailHeaders(t, w)
	})
	t.Run("as stored, never a redirect", func(t *testing.T) {
		w := f.get(src, "")
		require.Equal(t, http.StatusOK, w.Code)
		assert.Equal(t, orig, w.Body.Bytes())
		assert.Empty(t, w.Header().Get("Location"))
		assertNoEmailHeaders(t, w)
	})
	t.Run("small photo at a width is sent through, not redirected", func(t *testing.T) {
		small := photoJPEG(t, 300, 200)
		stubPhotos(t, http.StatusOK, small)
		w := f.get(src+"&w=480", "")
		require.Equal(t, http.StatusOK, w.Code)
		assert.Equal(t, small, w.Body.Bytes())
		assert.Empty(t, w.Header().Get("Location"))
	})
	t.Run("bad width", func(t *testing.T) {
		assert.Equal(t, http.StatusBadRequest, f.get(src+"&w=999", "").Code)
	})
	t.Run("stored photo unreadable or not an image", func(t *testing.T) {
		stubPhotos(t, http.StatusForbidden, []byte("<Error/>"))
		assert.Equal(t, http.StatusBadGateway, f.get(src, "").Code)
		stubPhotos(t, http.StatusOK, []byte("<html>hello</html>"))
		w := f.get(src, "")
		assert.Equal(t, http.StatusBadGateway, w.Code)
		assert.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		stubPhotos(t, http.StatusOK, make([]byte, photoMaxSourceBytes+1))
		assert.Equal(t, http.StatusBadGateway, f.get(src, "").Code)
	})
	t.Run("unknown or malformed id", func(t *testing.T) {
		for _, id := range []string{strings.Repeat("0", 32), "zz", "", strings.Repeat("a", 64)} {
			w := f.get(photoByID+id, "")
			assert.Equal(t, http.StatusNotFound, w.Code, id)
		}
	})
	_ = fetches
}

func TestPhotoIndexRefillsAfterARestart(t *testing.T) {
	f := privacyFixture(t)
	stubPhotos(t, http.StatusOK, photoJPEG(t, 300, 200))
	src := standIn(t, f)

	loads := 0
	old := loadListings
	loadListings = func() []models.Listing { loads++; return models.GetRealtorListings() }
	t.Cleanup(func() { loadListings = old })

	photoIDs = &photoIndex{ids: map[string]string{}} // what a restart leaves
	assert.Equal(t, http.StatusOK, f.get(src, "").Code)
	assert.Equal(t, 1, loads)
	// an id no listing has does not scan again right away
	assert.Equal(t, http.StatusNotFound, f.get(photoByID+strings.Repeat("1", 32), "").Code)
	assert.Equal(t, http.StatusNotFound, f.get(photoByID+strings.Repeat("2", 32), "").Code)
	assert.Equal(t, 1, loads)
}

func TestListingWriteWithoutUserOrWithStandIns(t *testing.T) {
	f := newGoogleFixture(t)
	tok := f.token(t, ownerA)
	t.Run("no User is the signed-in user", func(t *testing.T) {
		puts := useConditionalDynamo(t, false)
		w := f.postListing(tok, listingBody(t, "A1", ""))
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		require.Len(t, *puts, 1)
		item := (*puts)[0]["Item"].(map[string]any)
		assert.Equal(t, map[string]any{"S": ownerA}, item["User"])
	})
	t.Run("a stand-in photo address is refused", func(t *testing.T) {
		for _, l := range []models.Listing{
			{MLS: "A1", ListPhoto: photoByID + strings.Repeat("0", 32)},
			{MLS: "A1", PhotoArray: []string{photoOf(ownerA, "ok.jpg"), photoByID + strings.Repeat("0", 32)}},
		} {
			puts := useConditionalDynamo(t, false)
			b, _ := json.Marshal(l)
			assert.Equal(t, http.StatusBadRequest, f.postListing(tok, string(b)).Code)
			assert.Empty(t, *puts)
		}
	})
}
