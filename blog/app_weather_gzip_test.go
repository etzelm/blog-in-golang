package main

import (
	"encoding/json"
	"net/http/httptest"
	"strconv"
	"testing"
)

// Through the real middleware chain /api/weather and its stored gzip copy:
// one gzip layer with its length for gzip clients, plain JSON for plain
// clients (card f45d9838), one ETag for both.
func TestWeatherAPIServesStoredGzip(t *testing.T) {
	silenceLogrus(t)
	r := weatherServer(t, "fixture:rain")
	srv := httptest.NewServer(r)
	defer srv.Close()
	var tags []string
	for _, gz := range []bool{false, true} {
		f := fetch(t, srv.URL, "/api/weather", gz)
		if f.status != 200 || !json.Valid(f.body) || f.header.Get("Content-Length") != strconv.Itoa(f.wire) || gz != (f.encoding == "gzip") {
			t.Fatalf("gzip=%v: %d, valid %v, %q, Content-Length %s for %d bytes", gz, f.status, json.Valid(f.body), f.encoding, f.header.Get("Content-Length"), f.wire)
		}
		tags = append(tags, f.header.Get("ETag"))
	}
	if tags[0] == "" || tags[0] != tags[1] {
		t.Errorf("ETags %q", tags)
	}
}
