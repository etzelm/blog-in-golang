package handlers

import (
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/etzelm/blog-in-golang/src/ddbfake"
)

// The contact form took only a to z, numbers and spaces: José, Anne-Marie and
// O'Brien were told that their name is wrong. What is sent goes to a stand-in
// for the database here, which shows what would be stored, the longest address
// that mail can carry (254 characters) included.
func TestContactNames(t *testing.T) {
	silenceLogrus(t)
	useFakeDynamo(t, nil)
	var stored, email string
	longest := strings.Repeat("a", 64) + "@" + strings.Repeat("b", 63) + "." + strings.Repeat("c", 63) + "." + strings.Repeat("d", 57) + ".com"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			TableName string
			Item      ddbfake.Record
		}
		b, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(b, &in); err != nil {
			t.Errorf("%s: %v", b, err)
		}
		if !strings.HasSuffix(r.Header.Get("X-Amz-Target"), ".PutItem") || in.TableName != "Contact" {
			t.Errorf("asked for %s on %q", r.Header.Get("X-Amz-Target"), in.TableName)
		}
		// exactly the names the table knows, "name" its key
		if got := slices.Sorted(maps.Keys(in.Item)); !slices.Equal(got, []string{"email", "message", "name", "number", "robot", "website"}) {
			t.Errorf("stored under %v", got)
		}
		stored, email = in.Item["name"]["S"], in.Item["email"]["S"]
		_, _ = w.Write([]byte("{}"))
	}))
	defer srv.Close()
	t.Setenv("AWS_ENDPOINT_URL_DYNAMODB", srv.URL)
	router, _, _ := setupTestRouterWithHTMLTemplates(t, map[string]string{"response.html": "sent", "error.html": "{{.error}}"})
	one, two := 3, 5
	router.POST("/contact", ContactResponse(&one, &two))
	send := func(name string) (int, string) {
		stored = ""
		form := url.Values{"name": {name}, "email": {longest}, "message": {"m"}, "robot": {"1"}, "number": {"8"}}
		req := httptest.NewRequest(http.MethodPost, "/contact", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w.Code, w.Body.String()
	}

	for _, name := range []string{
		"Jane Doe", "R2 D2", "Anne-Marie", "José", "Jose\u0301", "O'Brien", "O’Brien", "'t Hooft", "李雷", "李　雷", "J. Doe",
		"Σωκράτης", "Юлия Нагибина", "محمد علي", "ශ්\u200dරී", "Nguyễn Thị Ánh",
	} {
		if code, body := send(name); code != http.StatusOK || stored != name || email != longest {
			t.Errorf("%q: %d %s, stored as %q with email %q", name, code, body, stored, email)
		}
	}
	for _, name := range []string{
		"<b>Jane</b>", "<script>", "Jane & Joe", "Jane\nBcc: x", "Jane\tDoe", "Jane\x00", "Jane\x7f", "Jane\u202eeoD", `"Jane"`, "a=b", "{{.}}",
		"https://example.com", "!@#$", "...", "- '", "\u200d", "bad\xff",
	} {
		if code, body := send(name); code != http.StatusUnauthorized || !strings.Contains(body, "Name can have letters") || stored != "" {
			t.Errorf("%q: %d %s, stored %q; want a refusal", name, code, body, stored)
		}
	}
}

// The browser's rule and the server's are the same one, written for each.
func TestContactPageAsksForTheSameNames(t *testing.T) {
	page, err := os.ReadFile("../../templates/contact.html")
	if err != nil {
		t.Fatal(err)
	}
	forBrowser := strings.NewReplacer(`\x{200C}`, `\u200C`, `\x{200D}`, `\u200D`, "’-]", `’\-]`, "^", "", "$", "").Replace(contactName.String())
	if !utf8.Valid(page) || !strings.Contains(string(page), `maxlength="40" required pattern="`+forBrowser+`"`) {
		t.Errorf("contact.html does not have pattern %q", forBrowser)
	}
}
