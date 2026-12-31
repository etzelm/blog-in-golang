package handlers

import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// googleCertsURL is where Google publishes the keys that sign ID tokens.
var googleCertsURL = "https://www.googleapis.com/oauth2/v3/certs"

// googleClientID returns the OAuth client ID, read at request time.
var googleClientID = func() string { return os.Getenv("GOOGLE_CLIENT_ID") }

// nowFunc is the clock, replaceable in tests.
var nowFunc = time.Now

const (
	googleKeysTTL        = time.Hour
	googleRefetchMinimum = time.Minute
	googleMaxTokenBytes  = 8 << 10
)

var emailPattern = regexp.MustCompile(`^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]+$`)

var googleHTTPClient = &http.Client{Timeout: 5 * time.Second}

type googleKeyCache struct {
	mu        sync.Mutex
	keys      map[string]*rsa.PublicKey
	fetchedAt time.Time
	// lastFetch is the last attempt, successful or not.
	lastFetch time.Time
}

var googleKeys = &googleKeyCache{}

type jwk struct {
	Kid string `json:"kid"`
	Kty string `json:"kty"`
	N   string `json:"n"`
	E   string `json:"e"`
}

func (g *googleKeyCache) fetch(ctx context.Context) (map[string]*rsa.PublicKey, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, googleCertsURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := googleHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("certs status %d", resp.StatusCode)
	}
	var doc struct {
		Keys []jwk `json:"keys"`
	}
	dec := json.NewDecoder(&limitedReader{r: resp.Body, n: 1 << 20})
	if err := dec.Decode(&doc); err != nil {
		return nil, err
	}
	out := map[string]*rsa.PublicKey{}
	for _, k := range doc.Keys {
		if k.Kty != "RSA" || k.Kid == "" {
			continue
		}
		nb, err1 := base64.RawURLEncoding.DecodeString(k.N)
		eb, err2 := base64.RawURLEncoding.DecodeString(k.E)
		if err1 != nil || err2 != nil || len(nb) == 0 || len(eb) == 0 || len(eb) > 4 {
			continue
		}
		e := 0
		for _, b := range eb {
			e = e<<8 | int(b)
		}
		out[k.Kid] = &rsa.PublicKey{N: new(big.Int).SetBytes(nb), E: e}
	}
	return out, nil
}

type limitedReader struct {
	r interface{ Read([]byte) (int, error) }
	n int64
}

func (l *limitedReader) Read(p []byte) (int, error) {
	if l.n <= 0 {
		return 0, errors.New("certs document too large")
	}
	if int64(len(p)) > l.n {
		p = p[:l.n]
	}
	n, err := l.r.Read(p)
	l.n -= int64(n)
	return n, err
}

// key returns the public key for kid. Keys are cached for an hour; an unknown
// kid triggers at most one refetch per minute.
func (g *googleKeyCache) key(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := nowFunc()
	if g.keys != nil && now.Sub(g.fetchedAt) < googleKeysTTL {
		if k, ok := g.keys[kid]; ok {
			return k, nil
		}
	}
	if !g.lastFetch.IsZero() && now.Sub(g.lastFetch) < googleRefetchMinimum {
		if k, ok := g.keys[kid]; ok && now.Sub(g.fetchedAt) < googleKeysTTL {
			return k, nil
		}
		return nil, errors.New("unknown key id")
	}
	g.lastFetch = now
	keys, err := g.fetch(ctx)
	if err != nil {
		return nil, err
	}
	g.keys = keys
	g.fetchedAt = now
	if k, ok := keys[kid]; ok {
		return k, nil
	}
	return nil, errors.New("unknown key id")
}

func decodeSegment(s string, v any) error {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

// verifyGoogleIDToken checks a Google ID token and returns the lowercased,
// verified email of the signed-in user.
func verifyGoogleIDToken(ctx context.Context, raw string) (string, error) {
	clientID := googleClientID()
	if clientID == "" {
		return "", errors.New("client id not set")
	}
	if len(raw) > googleMaxTokenBytes {
		return "", errors.New("token too long")
	}
	parts := strings.Split(raw, ".")
	if len(parts) != 3 {
		return "", errors.New("malformed token")
	}
	var header struct {
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	if err := decodeSegment(parts[0], &header); err != nil {
		return "", errors.New("bad header")
	}
	if header.Alg != "RS256" || header.Kid == "" {
		return "", errors.New("unsupported alg or missing kid")
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return "", errors.New("bad signature encoding")
	}
	pub, err := googleKeys.key(ctx, header.Kid)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if err := rsa.VerifyPKCS1v15(pub, crypto.SHA256, sum[:], sig); err != nil {
		return "", errors.New("bad signature")
	}
	var claims struct {
		Iss           string `json:"iss"`
		Aud           string `json:"aud"`
		Exp           int64  `json:"exp"`
		Iat           int64  `json:"iat"`
		Email         string `json:"email"`
		EmailVerified any    `json:"email_verified"`
	}
	if err := decodeSegment(parts[1], &claims); err != nil {
		return "", errors.New("bad claims")
	}
	if claims.Iss != "accounts.google.com" && claims.Iss != "https://accounts.google.com" {
		return "", errors.New("bad issuer")
	}
	if claims.Aud != clientID {
		return "", errors.New("bad audience")
	}
	now := nowFunc()
	if claims.Exp <= now.Unix() {
		return "", errors.New("token expired")
	}
	if claims.Iat > now.Add(5*time.Minute).Unix() {
		return "", errors.New("token issued in the future")
	}
	verified := false
	switch v := claims.EmailVerified.(type) {
	case bool:
		verified = v
	case string:
		verified = v == "true"
	}
	if !verified {
		return "", errors.New("email not verified")
	}
	email := strings.ToLower(strings.TrimSpace(claims.Email))
	if email == "" {
		return "", errors.New("no email")
	}
	return email, nil
}

// requireGoogleUser authenticates the request and returns the verified email.
// On failure it has already written the response and returns false.
func requireGoogleUser(c *gin.Context) (string, bool) {
	if googleClientID() == "" {
		log.Warn("GOOGLE_CLIENT_ID is not set; refusing write request")
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "sign-in is not set up"})
		return "", false
	}
	deny := func(reason string) (string, bool) {
		log.Info("sign-in refused: ", reason)
		c.JSON(http.StatusUnauthorized, gin.H{"error": "sign in required"})
		return "", false
	}
	h := c.GetHeader("Authorization")
	if len(h) < 8 || !strings.EqualFold(h[:7], "Bearer ") {
		return deny("missing bearer token")
	}
	email, err := verifyGoogleIDToken(c.Request.Context(), strings.TrimSpace(h[7:]))
	if err != nil {
		return deny(err.Error())
	}
	if !emailPattern.MatchString(email) {
		return deny("email shape not accepted")
	}
	return email, true
}
