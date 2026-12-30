package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/models"
)

func TestNewHandlerServesFixtureAndTakesFaults(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.json")
	raw, _ := json.Marshal([]models.Item{{PostID: 3, PostTitle: "Three", PostType: "standard", Categories: "x"}})
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	if got := splitList(" a, ,b "); len(got) != 2 || got[0] != "a" || got[1] != "b" {
		t.Errorf("splitList %q", got)
	}
	h, err := newHandler(path)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	scan := func() int {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/", strings.NewReader("{}"))
		req.Header.Set("X-Amz-Target", "DynamoDB_20120810.Scan")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	if c := scan(); c != 200 {
		t.Fatalf("scan: %d", c)
	}
	for q, want := range map[string]int{"mode=error500": 200, "mode=nope": 400, "mode=ok&latency=bad": 400, "mode=ok&latency=1ms": 200} {
		res, err := http.Post(srv.URL+"/_fault?"+q, "text/plain", nil)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != want {
			t.Errorf("%s: %d, want %d", q, res.StatusCode, want)
		}
	}
	if _, err := newHandler(filepath.Join(t.TempDir(), "missing.json")); err == nil {
		t.Error("missing fixture accepted")
	}
	bad := filepath.Join(t.TempDir(), "bad.json")
	_ = os.WriteFile(bad, []byte("{"), 0o644)
	if _, err := newHandler(bad); err == nil {
		t.Error("bad fixture accepted")
	}
}
