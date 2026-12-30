package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/ddbfake"
)

// A second message from the same name replaced the first one, with a thank-you
// page for both. The stand-in keeps one item per key, as DynamoDB does, for a
// table whose key is the name and for one whose key is the name and the email.
func TestContactKeepsEveryMessage(t *testing.T) {
	silenceLogrus(t)
	useFakeDynamo(t, nil)
	for _, key := range [][]string{{"name"}, {"name", "email"}} {
		t.Run(strings.Join(key, " and "), func(t *testing.T) {
			table, writes, broken := map[string]ddbfake.Record{}, 0, false
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var in struct {
					Item                     ddbfake.Record
					ConditionExpression      string
					ExpressionAttributeNames map[string]string
				}
				if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
					t.Error(err)
				}
				writes++
				refuse := func(kind string) {
					w.WriteHeader(http.StatusBadRequest)
					_, _ = w.Write([]byte(`{"__type":"com.amazonaws.dynamodb.v20120810#` + kind + `"}`))
				}
				at := ""
				for _, k := range key {
					at += in.Item[k]["S"] + "|"
				}
				_, there := table[at]
				switch {
				case broken || in.Item["name"]["S"] == "":
					refuse("ValidationException")
				case there && in.ConditionExpression == "attribute_not_exists(#name)" && in.ExpressionAttributeNames["#name"] == "name":
					refuse("ConditionalCheckFailedException")
				default:
					table[at] = in.Item
					_, _ = w.Write([]byte("{}"))
				}
			}))
			defer srv.Close()
			t.Setenv("AWS_ENDPOINT_URL_DYNAMODB", srv.URL)
			router, _, _ := setupTestRouterWithHTMLTemplates(t, map[string]string{"response.html": "sent", "error.html": "{{.error}}"})
			one, two := 3, 5
			router.POST("/contact", ContactResponse(&one, &two))
			send := func(name, email, message string) int {
				form := url.Values{"name": {name}, "email": {email}, "message": {message}, "robot": {"1"}, "number": {"8"}}
				req := httptest.NewRequest(http.MethodPost, "/contact", strings.NewReader(form.Encode()))
				req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
				w := httptest.NewRecorder()
				router.ServeHTTP(w, req)
				return w.Code
			}

			for _, m := range [][3]string{
				{"Jane", "jane@example.com", "first"}, {"Jane", "jane@example.com", "second"},
				{"Jane", "jane@example.com", "third"}, {"Jane", "other@example.com", "another Jane"}, {"Joe", "joe@example.com", "Joe's"},
			} {
				if code := send(m[0], m[1], m[2]); code != http.StatusOK {
					t.Errorf("%v: %d", m, code)
				}
			}
			var got []string
			named := regexp.MustCompile(`^(Jane|Joe)( \(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{6} UTC\))?$`)
			for _, item := range table {
				got = append(got, item["message"]["S"])
				if n, m := item["name"]["S"], item["message"]["S"]; !named.MatchString(n) || (m == "first" && n != "Jane") || (m == "Joe's" && n != "Joe") {
					t.Errorf("%q is stored under %q", m, n)
				}
			}
			slices.Sort(got)
			if want := []string{"Joe's", "another Jane", "first", "second", "third"}; !slices.Equal(got, want) {
				t.Errorf("kept %q, want %q", got, want)
			}

			// any other refusal is a failure, and is not tried under a new name
			writes, broken = 0, true
			if code := send("Ann", "ann@example.com", "m"); code != http.StatusInternalServerError || writes != 1 {
				t.Errorf("a refused write: %d after %d writes, want 500 after 1", code, writes)
			}
		})
	}
}
