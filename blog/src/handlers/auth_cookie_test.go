package handlers

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// secureGet asks for /secure with the given user and userToken cookies.
func secureGet(t *testing.T, user, token string) *httptest.ResponseRecorder {
	t.Helper()
	router, _, _ := setupTestRouterWithHTMLTemplates(t, map[string]string{
		"secure.html": "User: {{.payload}}",
		"error.html":  "{{.title}}",
	})
	router.GET("/secure", SecurePage)
	req := httptest.NewRequest(http.MethodGet, "/secure", nil)
	req.AddCookie(&http.Cookie{Name: "user", Value: user})
	req.AddCookie(&http.Cookie{Name: "userToken", Value: token})
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	return w
}

// The old token was bcrypt(email), which needs no secret: anyone could make
// one for any address without a password and /secure let them in.
func TestSecureRefusesForgedBcryptCookie(t *testing.T) {
	silenceLogrus(t)
	victim := "someone@example.com"
	forged, err := HashPassword(victim)
	if err != nil {
		t.Fatal(err)
	}
	w := secureGet(t, victim, forged)
	if w.Code != http.StatusUnauthorized || strings.Contains(w.Body.String(), victim) {
		t.Fatalf("forged cookie: status %d body %q, want 401 without the address", w.Code, w.Body.String())
	}
}

func TestSecureAcceptsSignedSession(t *testing.T) {
	silenceLogrus(t)
	user := "test@example.com"
	w := secureGet(t, user, signSession(user, time.Now().Add(time.Hour)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "User: "+user) {
		t.Fatalf("signed session: status %d body %q, want 200 with the address", w.Code, w.Body.String())
	}
}

func TestSecureRefusesBadSessions(t *testing.T) {
	silenceLogrus(t)
	user := "test@example.com"
	exp := time.Now().Add(time.Hour)
	good := signSession(user, exp)
	expPart, macPart, _ := strings.Cut(good, ".")
	mac, _ := base64.RawURLEncoding.DecodeString(macPart)
	mac[0] ^= 1
	otherKey := bytes.Repeat([]byte("k"), 32)
	cases := []struct{ name, user, token string }{
		{"token of another address", "other@example.com", good},
		{"expiry moved later", user, strconv.FormatInt(exp.Unix()+86400, 10) + "." + macPart},
		{"signature changed", user, expPart + "." + base64.RawURLEncoding.EncodeToString(mac)},
		{"signed with another key", user, expPart + "." + base64.RawURLEncoding.EncodeToString(sessionMAC(otherKey, user, exp.Unix()))},
		{"expired", user, signSession(user, time.Now().Add(-time.Second))},
		{"no user", "", signSession("", exp)},
		{"empty token", user, ""},
		{"no dot", user, "abc"},
		{"no signature", user, expPart + "."},
		{"no expiry", user, "." + macPart},
		{"expiry not a number", user, "x." + macPart},
		{"signature not base64", user, expPart + ".!!!"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := secureGet(t, tc.user, tc.token)
			if w.Code != http.StatusUnauthorized {
				t.Errorf("status %d body %q, want 401", w.Code, w.Body.String())
			}
		})
	}
}

// A session ends when its expiry passes even if the cookie is kept.
func TestSessionExpiresAfterADay(t *testing.T) {
	silenceLogrus(t)
	user := "test@example.com"
	start := time.Now()
	token := signSession(user, start.Add(authCookieTTL))
	if !validSession(user, token, start.Add(authCookieTTL-time.Second)) {
		t.Error("refused one second before expiry")
	}
	if validSession(user, token, start.Add(authCookieTTL)) {
		t.Error("accepted at expiry")
	}
}

func TestLoadAuthCookieKey(t *testing.T) {
	silenceLogrus(t)
	long := strings.Repeat("s", 40)
	t.Setenv(AuthCookieKeyEnv, long)
	if got := string(loadAuthCookieKey()); got != long {
		t.Errorf("key from env: got %d bytes, want the env value", len(got))
	}
	for _, v := range []string{"", "too-short"} {
		t.Setenv(AuthCookieKeyEnv, v)
		a, b := loadAuthCookieKey(), loadAuthCookieKey()
		if len(a) != 32 || bytes.Equal(a, b) || string(a) == v {
			t.Errorf("env %q: want a fresh random 32-byte key each time, got %d bytes, equal=%v", v, len(a), bytes.Equal(a, b))
		}
	}
}

// A real sign-in on /auth sets a signed session that /secure accepts; a wrong
// password sets nothing.
func TestAuthLoginSetsSignedSession(t *testing.T) {
	silenceLogrus(t)
	useFakeDynamo(t, nil)
	hash, err := bcrypt.GenerateFromPassword([]byte("right-password"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		var in struct{ TableName string }
		_ = json.Unmarshal(b, &in)
		if !strings.HasSuffix(r.Header.Get("X-Amz-Target"), ".GetItem") || in.TableName != "Auth" {
			t.Errorf("asked for %s on %q", r.Header.Get("X-Amz-Target"), in.TableName)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"Item": map[string]any{
			"email":    map[string]string{"S": "me@example.com"},
			"password": map[string]string{"S": string(hash)},
		}})
	}))
	defer srv.Close()
	t.Setenv("AWS_ENDPOINT_URL_DYNAMODB", srv.URL)

	router, _, _ := setupTestRouterWithHTMLTemplates(t, map[string]string{
		"secure.html": "User: {{.payload}}",
		"error.html":  "{{.title}}",
	})
	router.POST("/auth", AuthResponse)
	router.GET("/secure", SecurePage)
	login := func(password string) *httptest.ResponseRecorder {
		form := url.Values{"email": {"me@example.com"}, "password": {password}}
		req := httptest.NewRequest(http.MethodPost, "/auth", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}

	w := login("wrong-password")
	if w.Code != http.StatusBadRequest || len(w.Result().Cookies()) != 0 {
		t.Fatalf("wrong password: status %d cookies %v, want 400 and none", w.Code, w.Result().Cookies())
	}

	w = login("right-password")
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/secure" {
		t.Fatalf("right password: status %d location %q, want 302 to /secure", w.Code, w.Header().Get("Location"))
	}
	req := httptest.NewRequest(http.MethodGet, "/secure", nil)
	for _, c := range w.Result().Cookies() {
		if !c.HttpOnly || !c.Secure || c.MaxAge != int(authCookieTTL.Seconds()) {
			t.Errorf("cookie %s: HttpOnly %v Secure %v MaxAge %d", c.Name, c.HttpOnly, c.Secure, c.MaxAge)
		}
		if c.Name == "userToken" && strings.HasPrefix(c.Value, "$2") {
			t.Errorf("userToken is still a bcrypt hash: %q", c.Value)
		}
		req.AddCookie(&http.Cookie{Name: c.Name, Value: c.Value})
	}
	if n := len(w.Result().Cookies()); n != 2 {
		t.Fatalf("got %d cookies, want user and userToken", n)
	}
	sw := httptest.NewRecorder()
	router.ServeHTTP(sw, req)
	if sw.Code != http.StatusOK || !strings.Contains(sw.Body.String(), "User: me@example.com") {
		t.Fatalf("/secure with the login cookies: status %d body %q", sw.Code, sw.Body.String())
	}
}
