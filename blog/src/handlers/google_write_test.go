package handlers

import (
	"bytes"
	"context"
	"crypto"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/ddbfake"
	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const testClientID = "test-client.apps.googleusercontent.com"

type googleFixture struct {
	key    *rsa.PrivateKey
	other  *rsa.PrivateKey
	router *gin.Engine
	puts   []putCall
	putErr error
}

type putCall struct {
	key, contentType string
	body             []byte
}

func b64(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

func newGoogleFixture(t *testing.T) *googleFixture {
	t.Helper()
	silenceLogrus(t)
	gin.SetMode(gin.TestMode)
	f := &googleFixture{}
	var err error
	f.key, err = rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	f.other, err = rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)

	certs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		doc := map[string]any{"keys": []map[string]string{{
			"kid": "k1", "kty": "RSA", "alg": "RS256", "use": "sig",
			"n": b64(f.key.N.Bytes()), "e": b64(big.NewInt(int64(f.key.E)).Bytes()),
		}}}
		json.NewEncoder(w).Encode(doc)
	}))
	t.Cleanup(certs.Close)

	oldURL, oldKeys, oldNow := googleCertsURL, googleKeys, nowFunc
	oldList, oldUp, oldPut := listingLimiter, uploadLimiter, putImage
	t.Cleanup(func() {
		googleCertsURL, googleKeys, nowFunc = oldURL, oldKeys, oldNow
		listingLimiter, uploadLimiter, putImage = oldList, oldUp, oldPut
	})
	googleCertsURL = certs.URL
	googleKeys = &googleKeyCache{}
	listingLimiter = newFixedWindowLimiter(1000, time.Hour)
	uploadLimiter = newFixedWindowLimiter(1000, time.Hour)
	putImage = func(ctx context.Context, key, ct string, body io.Reader) error {
		b, _ := io.ReadAll(body)
		f.puts = append(f.puts, putCall{key, ct, b})
		return f.putErr
	}
	t.Setenv("GOOGLE_CLIENT_ID", testClientID)

	f.router = setupTestRouter()
	f.router.POST("/listings/add", ListingPOSTAPI)
	f.router.POST("/upload/image", UploadImagePOSTAPI)
	return f
}

type tokenOpts struct {
	alg    string
	signer *rsa.PrivateKey
	claims map[string]any
}

func (f *googleFixture) claims(email string) map[string]any {
	now := time.Now()
	return map[string]any{
		"iss": "https://accounts.google.com", "aud": testClientID,
		"exp": now.Add(time.Hour).Unix(), "iat": now.Unix(),
		"email": email, "email_verified": true,
	}
}

func (f *googleFixture) mint(t *testing.T, o tokenOpts) string {
	t.Helper()
	alg := o.alg
	if alg == "" {
		alg = "RS256"
	}
	hb, _ := json.Marshal(map[string]string{"alg": alg, "kid": "k1", "typ": "JWT"})
	cb, _ := json.Marshal(o.claims)
	signing := b64(hb) + "." + b64(cb)
	switch alg {
	case "none":
		return signing + "."
	case "HS256":
		m := hmac.New(sha256.New, []byte("secret"))
		m.Write([]byte(signing))
		return signing + "." + b64(m.Sum(nil))
	}
	signer := o.signer
	if signer == nil {
		signer = f.key
	}
	sum := sha256.Sum256([]byte(signing))
	sig, err := rsa.SignPKCS1v15(rand.Reader, signer, crypto.SHA256, sum[:])
	require.NoError(t, err)
	return signing + "." + b64(sig)
}

func (f *googleFixture) token(t *testing.T, email string) string {
	return f.mint(t, tokenOpts{claims: f.claims(email)})
}

func (f *googleFixture) postListing(token string, body string) *httptest.ResponseRecorder {
	req, _ := http.NewRequest(http.MethodPost, "/listings/add", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	f.router.ServeHTTP(w, req)
	return w
}

func listingBody(t *testing.T, mls, user string) string {
	b, err := json.Marshal(models.Listing{MLS: mls, User: user, Street1: "1 Main St"})
	require.NoError(t, err)
	return string(b)
}

func multipartBody(t *testing.T, files map[string][]byte, names ...string) (*bytes.Buffer, string) {
	t.Helper()
	body := new(bytes.Buffer)
	mw := multipart.NewWriter(body)
	for _, name := range names {
		h := textproto.MIMEHeader{}
		h.Set("Content-Disposition", `form-data; name="file"; filename="`+name+`"`)
		part, err := mw.CreatePart(h)
		require.NoError(t, err)
		_, err = part.Write(files[name])
		require.NoError(t, err)
	}
	require.NoError(t, mw.Close())
	return body, mw.FormDataContentType()
}

func (f *googleFixture) postUpload(token string, body io.Reader, contentType string) *httptest.ResponseRecorder {
	req, _ := http.NewRequest(http.MethodPost, "/upload/image", body)
	req.Header.Set("Content-Type", contentType)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	f.router.ServeHTTP(w, req)
	return w
}

var pngBytes = append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte{0}, 64)...)

func TestVerifyGoogleIDToken(t *testing.T) {
	f := newGoogleFixture(t)
	ctx := context.Background()

	t.Run("valid", func(t *testing.T) {
		email, err := verifyGoogleIDToken(ctx, f.token(t, "Agent@Example.COM"))
		require.NoError(t, err)
		assert.Equal(t, "agent@example.com", email)
	})
	t.Run("issuer without scheme and string verified", func(t *testing.T) {
		c := f.claims("a@example.com")
		c["iss"] = "accounts.google.com"
		c["email_verified"] = "true"
		_, err := verifyGoogleIDToken(ctx, f.mint(t, tokenOpts{claims: c}))
		assert.NoError(t, err)
	})
	bad := map[string]func(c map[string]any){
		"wrong aud":        func(c map[string]any) { c["aud"] = "someone-else" },
		"wrong iss":        func(c map[string]any) { c["iss"] = "https://evil.example" },
		"expired":          func(c map[string]any) { c["exp"] = time.Now().Add(-time.Minute).Unix() },
		"iat in future":    func(c map[string]any) { c["iat"] = time.Now().Add(10 * time.Minute).Unix() },
		"unverified":       func(c map[string]any) { c["email_verified"] = false },
		"unverified str":   func(c map[string]any) { c["email_verified"] = "false" },
		"verified missing": func(c map[string]any) { delete(c, "email_verified") },
		"empty email":      func(c map[string]any) { c["email"] = "" },
	}
	for name, mutate := range bad {
		t.Run(name, func(t *testing.T) {
			c := f.claims("a@example.com")
			mutate(c)
			_, err := verifyGoogleIDToken(ctx, f.mint(t, tokenOpts{claims: c}))
			assert.Error(t, err)
		})
	}
	t.Run("wrong signature", func(t *testing.T) {
		_, err := verifyGoogleIDToken(ctx, f.mint(t, tokenOpts{signer: f.other, claims: f.claims("a@example.com")}))
		assert.Error(t, err)
	})
	t.Run("alg none", func(t *testing.T) {
		_, err := verifyGoogleIDToken(ctx, f.mint(t, tokenOpts{alg: "none", claims: f.claims("a@example.com")}))
		assert.Error(t, err)
	})
	t.Run("alg HS256", func(t *testing.T) {
		_, err := verifyGoogleIDToken(ctx, f.mint(t, tokenOpts{alg: "HS256", claims: f.claims("a@example.com")}))
		assert.Error(t, err)
	})
	t.Run("malformed", func(t *testing.T) {
		for _, raw := range []string{"", "abc", "a.b", "a.b.c", "a.b.c.d"} {
			_, err := verifyGoogleIDToken(ctx, raw)
			assert.Error(t, err, raw)
		}
	})
}

func TestGoogleKeyCache(t *testing.T) {
	newGoogleFixture(t)
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		io.WriteString(w, `{"keys":[]}`)
	}))
	defer srv.Close()
	googleCertsURL = srv.URL
	clock := time.Now()
	nowFunc = func() time.Time { return clock }

	for i := 0; i < 3; i++ {
		_, err := googleKeys.key(context.Background(), "nope")
		assert.Error(t, err)
	}
	assert.Equal(t, 1, hits, "unknown kid refetches at most once a minute")
	clock = clock.Add(2 * time.Minute)
	_, err := googleKeys.key(context.Background(), "nope")
	assert.Error(t, err)
	assert.Equal(t, 2, hits)

}

func TestRequireGoogleUser(t *testing.T) {
	f := newGoogleFixture(t)

	t.Run("valid token", func(t *testing.T) {
		w := f.postListing(f.token(t, "agent@example.com"), listingBody(t, "MLS-1", "agent@example.com"))
		assert.NotEqual(t, http.StatusUnauthorized, w.Code)
		assert.NotEqual(t, http.StatusServiceUnavailable, w.Code)
	})
	t.Run("missing header", func(t *testing.T) {
		w := f.postListing("", listingBody(t, "MLS-1", "agent@example.com"))
		assert.Equal(t, http.StatusUnauthorized, w.Code)
		assert.JSONEq(t, `{"error":"sign in required"}`, w.Body.String())
	})
	t.Run("malformed token", func(t *testing.T) {
		assert.Equal(t, http.StatusUnauthorized, f.postListing("not-a-token", "{}").Code)
	})
	t.Run("wrong signature", func(t *testing.T) {
		tok := f.mint(t, tokenOpts{signer: f.other, claims: f.claims("a@example.com")})
		assert.Equal(t, http.StatusUnauthorized, f.postListing(tok, "{}").Code)
	})
	t.Run("wrong aud", func(t *testing.T) {
		c := f.claims("a@example.com")
		c["aud"] = "other"
		assert.Equal(t, http.StatusUnauthorized, f.postListing(f.mint(t, tokenOpts{claims: c}), "{}").Code)
	})
	t.Run("wrong iss", func(t *testing.T) {
		c := f.claims("a@example.com")
		c["iss"] = "https://evil.example"
		assert.Equal(t, http.StatusUnauthorized, f.postListing(f.mint(t, tokenOpts{claims: c}), "{}").Code)
	})
	t.Run("expired", func(t *testing.T) {
		c := f.claims("a@example.com")
		c["exp"] = time.Now().Add(-time.Hour).Unix()
		assert.Equal(t, http.StatusUnauthorized, f.postListing(f.mint(t, tokenOpts{claims: c}), "{}").Code)
	})
	t.Run("alg none and HS256", func(t *testing.T) {
		for _, alg := range []string{"none", "HS256"} {
			tok := f.mint(t, tokenOpts{alg: alg, claims: f.claims("a@example.com")})
			assert.Equal(t, http.StatusUnauthorized, f.postListing(tok, "{}").Code, alg)
		}
	})
	t.Run("unverified email", func(t *testing.T) {
		c := f.claims("a@example.com")
		c["email_verified"] = false
		assert.Equal(t, http.StatusUnauthorized, f.postListing(f.mint(t, tokenOpts{claims: c}), "{}").Code)
	})
	t.Run("odd email shape", func(t *testing.T) {
		tok := f.token(t, "a/b@example.com")
		assert.Equal(t, http.StatusUnauthorized, f.postListing(tok, "{}").Code)
	})
	t.Run("client id unset", func(t *testing.T) {
		t.Setenv("GOOGLE_CLIENT_ID", "")
		w := f.postListing(f.token(t, "a@example.com"), "{}")
		assert.Equal(t, http.StatusServiceUnavailable, w.Code)
		assert.JSONEq(t, `{"error":"sign-in is not set up"}`, w.Body.String())
	})
}

func TestListingWriteChecks(t *testing.T) {
	f := newGoogleFixture(t)
	tok := f.token(t, "agent@example.com")

	t.Run("old literal key route is gone", func(t *testing.T) {
		req, _ := http.NewRequest(http.MethodPost, "/listings/add/HowMuchDoesSecurityCost", strings.NewReader("{}"))
		w := httptest.NewRecorder()
		f.router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)
	})
	t.Run("bad json", func(t *testing.T) {
		assert.Equal(t, http.StatusBadRequest, f.postListing(tok, `{"MLS": "x"`).Code)
	})
	t.Run("bad MLS", func(t *testing.T) {
		for _, mls := range []string{"", "has space", "a/b", "x;y", strings.Repeat("a", 65)} {
			w := f.postListing(tok, listingBody(t, mls, "agent@example.com"))
			assert.Equal(t, http.StatusBadRequest, w.Code, mls)
		}
	})
	t.Run("field too long", func(t *testing.T) {
		b, _ := json.Marshal(models.Listing{MLS: "A1", User: "agent@example.com", Description: strings.Repeat("x", 5001)})
		assert.Equal(t, http.StatusBadRequest, f.postListing(tok, string(b)).Code)
	})
	t.Run("too many photos", func(t *testing.T) {
		b, _ := json.Marshal(models.Listing{MLS: "A1", User: "agent@example.com", PhotoArray: make([]string, 31)})
		assert.Equal(t, http.StatusBadRequest, f.postListing(tok, string(b)).Code)
	})
	t.Run("user mismatch", func(t *testing.T) {
		w := f.postListing(tok, listingBody(t, "A1", "someone@else.com"))
		assert.Equal(t, http.StatusForbidden, w.Code)
	})
	t.Run("someone else's MLS", func(t *testing.T) {
		puts := useConditionalDynamo(t, true)
		w := f.postListing(tok, listingBody(t, "A1", "agent@example.com"))
		assert.Equal(t, http.StatusForbidden, w.Code)
		assert.Len(t, *puts, 1)
	})
	t.Run("own or new listing is saved only on the owner condition", func(t *testing.T) {
		puts := useConditionalDynamo(t, false)
		w := f.postListing(tok, listingBody(t, "A1", "AGENT@example.com"))
		assert.Equal(t, http.StatusOK, w.Code, w.Body.String())
		assert.Equal(t, "no-cache", w.Header().Get("Cache-Control"))
		require.Len(t, *puts, 1)
		in := (*puts)[0]
		assert.Equal(t, "attribute_not_exists(MLS) OR #u = :u", in["ConditionExpression"])
		assert.Equal(t, map[string]any{"#u": "User"}, in["ExpressionAttributeNames"])
		assert.Equal(t, map[string]any{":u": map[string]any{"S": "agent@example.com"}}, in["ExpressionAttributeValues"])
		item := in["Item"].(map[string]any)
		assert.Equal(t, map[string]any{"S": "agent@example.com"}, item["User"])
	})
	t.Run("a DynamoDB failure refuses the write", func(t *testing.T) {
		fake := useFakeDynamo(t, nil)
		fake.SetMode(ddbfake.Denied, 0)
		w := f.postListing(tok, listingBody(t, "A1", "agent@example.com"))
		assert.Equal(t, http.StatusInternalServerError, w.Code)
	})
}

func TestListingRateLimit(t *testing.T) {
	f := newGoogleFixture(t)
	listingLimiter = newFixedWindowLimiter(2, time.Hour)
	tok := f.token(t, "agent@example.com")
	body := listingBody(t, "A1", "someone@else.com") // refused later with 403, still counts
	assert.Equal(t, http.StatusForbidden, f.postListing(tok, body).Code)
	assert.Equal(t, http.StatusForbidden, f.postListing(tok, body).Code)
	w := f.postListing(tok, body)
	assert.Equal(t, http.StatusTooManyRequests, w.Code)
	assert.JSONEq(t, `{"error":"too many requests"}`, w.Body.String())
	secs := w.Header().Get("Retry-After")
	assert.Regexp(t, `^[0-9]+$`, secs)
	assert.NotEqual(t, "0", secs)
}

func TestRateLimiterWindowAndPrune(t *testing.T) {
	newGoogleFixture(t)
	clock := time.Now()
	nowFunc = func() time.Time { return clock }
	l := newFixedWindowLimiter(1, time.Minute)
	ok, _ := l.allow("a")
	assert.True(t, ok)
	ok, wait := l.allow("a")
	assert.False(t, ok)
	assert.Equal(t, time.Minute, wait)
	clock = clock.Add(time.Minute)
	ok, _ = l.allow("a")
	assert.True(t, ok, "new window")

	for i := 0; i < rateLimiterPruneAt+5; i++ {
		l.allow("k" + string(rune('a'+i%26)) + strings.Repeat("x", i%7) + big.NewInt(int64(i)).String())
	}
	clock = clock.Add(2 * time.Minute)
	l.allow("fresh")
	assert.LessOrEqual(t, len(l.hits), 2, "expired keys pruned")
}

func TestUploadWriteChecks(t *testing.T) {
	f := newGoogleFixture(t)
	tok := f.token(t, "agent@example.com")

	t.Run("needs sign-in", func(t *testing.T) {
		body, ct := multipartBody(t, map[string][]byte{"a.png": pngBytes}, "a.png")
		assert.Equal(t, http.StatusUnauthorized, f.postUpload("", body, ct).Code)
		assert.Empty(t, f.puts)
	})
	t.Run("old route with user is gone", func(t *testing.T) {
		req, _ := http.NewRequest(http.MethodPost, "/upload/image/someone", nil)
		w := httptest.NewRecorder()
		f.router.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)
	})
	t.Run("not an image", func(t *testing.T) {
		for name, data := range map[string][]byte{
			"a.png": []byte("just some text"),
			"b.png": []byte("%PDF-1.4\n..."),
			"c.png": {},
			"d.png": []byte("<html><script>alert(1)</script>"),
		} {
			body, ct := multipartBody(t, map[string][]byte{name: data}, name)
			assert.Equal(t, http.StatusUnsupportedMediaType, f.postUpload(tok, body, ct).Code, name)
		}
		assert.Empty(t, f.puts)
	})
	t.Run("oversize", func(t *testing.T) {
		big := append(append([]byte{}, pngBytes...), bytes.Repeat([]byte{1}, maxImageBytes)...)
		body, ct := multipartBody(t, map[string][]byte{"a.png": big}, "a.png")
		assert.Equal(t, http.StatusRequestEntityTooLarge, f.postUpload(tok, body, ct).Code)
		assert.Empty(t, f.puts)
	})
	t.Run("far oversize hits the body cap", func(t *testing.T) {
		big := bytes.Repeat([]byte{1}, maxImageBytes+multipartOverhead+1024)
		body, ct := multipartBody(t, map[string][]byte{"a.png": big}, "a.png")
		assert.Equal(t, http.StatusRequestEntityTooLarge, f.postUpload(tok, body, ct).Code)
	})
	t.Run("zero files", func(t *testing.T) {
		body, ct := multipartBody(t, nil)
		assert.Equal(t, http.StatusBadRequest, f.postUpload(tok, body, ct).Code)
	})
	t.Run("two files", func(t *testing.T) {
		body, ct := multipartBody(t, map[string][]byte{"a.png": pngBytes}, "a.png", "a.png")
		assert.Equal(t, http.StatusBadRequest, f.postUpload(tok, body, ct).Code)
		assert.Empty(t, f.puts)
	})
	t.Run("not multipart", func(t *testing.T) {
		assert.Equal(t, http.StatusBadRequest, f.postUpload(tok, strings.NewReader("x"), "text/plain").Code)
	})
	t.Run("s3 failure", func(t *testing.T) {
		f.putErr = errors.New("boom")
		defer func() { f.putErr = nil; f.puts = nil }()
		body, ct := multipartBody(t, map[string][]byte{"a.png": pngBytes}, "a.png")
		w := f.postUpload(tok, body, ct)
		assert.Equal(t, http.StatusBadGateway, w.Code)
		assert.JSONEq(t, `{"error":"upload failed"}`, w.Body.String())
		assert.NotContains(t, w.Body.String(), "boom")
	})
	t.Run("success ignores client filename", func(t *testing.T) {
		f.puts = nil
		body, ct := multipartBody(t, map[string][]byte{"../../x.png": pngBytes}, "../../x.png")
		w := f.postUpload(tok, body, ct)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		var resp map[string]string
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		require.Len(t, f.puts, 1)
		key := f.puts[0].key
		assert.Regexp(t, regexp.MustCompile(`^media/agent@example\.com/[0-9a-f]{32}\.png$`), key)
		assert.Equal(t, "https://realtor-site-images.s3-us-west-1.amazonaws.com/"+key, resp["url"])
		assert.Equal(t, "image/png", f.puts[0].contentType)
		assert.Equal(t, pngBytes, f.puts[0].body, "whole file is sent")
		assert.NotContains(t, key, "..")
	})
	t.Run("other image types", func(t *testing.T) {
		cases := map[string]struct {
			data []byte
			ext  string
		}{
			"jpg":  {[]byte("\xff\xd8\xff\xe0\x00\x10JFIF\x00"), ".jpg"},
			"gif":  {[]byte("GIF89a\x01\x00\x01\x00"), ".gif"},
			"webp": {[]byte("RIFF\x24\x00\x00\x00WEBPVP8 "), ".webp"},
		}
		for name, tc := range cases {
			f.puts = nil
			body, ct := multipartBody(t, map[string][]byte{"f": tc.data}, "f")
			w := f.postUpload(tok, body, ct)
			require.Equal(t, http.StatusOK, w.Code, name)
			assert.True(t, strings.HasSuffix(f.puts[0].key, tc.ext), name)
		}
	})
}

func TestUploadRateLimit(t *testing.T) {
	f := newGoogleFixture(t)
	uploadLimiter = newFixedWindowLimiter(1, time.Hour)
	tok := f.token(t, "agent@example.com")
	body, ct := multipartBody(t, map[string][]byte{"a.png": pngBytes}, "a.png")
	assert.Equal(t, http.StatusOK, f.postUpload(tok, body, ct).Code)
	body, ct = multipartBody(t, map[string][]byte{"a.png": pngBytes}, "a.png")
	w := f.postUpload(tok, body, ct)
	assert.Equal(t, http.StatusTooManyRequests, w.Code)
	assert.NotEmpty(t, w.Header().Get("Retry-After"))
}

// useConditionalDynamo answers DynamoDB calls for one test and records each
// PutItem request. With refuse set, every PutItem fails its condition.
func useConditionalDynamo(t *testing.T, refuse bool) *[]map[string]any {
	t.Helper()
	puts := &[]map[string]any{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-amz-json-1.0")
		if !strings.HasSuffix(r.Header.Get("X-Amz-Target"), ".PutItem") {
			_, _ = w.Write([]byte("{}"))
			return
		}
		var in map[string]any
		_ = json.NewDecoder(r.Body).Decode(&in)
		*puts = append(*puts, in)
		if refuse {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"__type":"com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException","message":"The conditional request failed"}`))
			return
		}
		_, _ = w.Write([]byte("{}"))
	}))
	t.Cleanup(srv.Close)
	t.Setenv("AWS_ENDPOINT_URL_DYNAMODB", srv.URL)
	t.Setenv("AWS_ACCESS_KEY_ID", "fake-key-id")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "fake-secret")
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
	t.Setenv(models.ArticlesFixtureEnv, "")
	return puts
}
