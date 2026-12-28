package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRun(t *testing.T) {
	var out, errb bytes.Buffer
	now := time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)
	if run([]string{"-nope"}, &out, &errb, http.DefaultClient, now) != 2 {
		t.Error("bad flag")
	}
	if run(nil, &out, &errb, http.DefaultClient, now) != 2 || !strings.Contains(errb.String(), "-fetch or -src") {
		t.Error("no mode")
	}
	if run([]string{"-src", t.TempDir(), "-grid", filepath.Join(t.TempDir(), "none.bin")}, &out, &errb, http.DefaultClient, now) != 1 {
		t.Error("missing grid")
	}
	// the fetch fails at the first service error and says so
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
	defer srv.Close()
	c := srv.Client()
	c.Transport = rewrite{srv.URL}
	errb.Reset()
	if run([]string{"-fetch", t.TempDir()}, &out, &errb, c, now) != 1 || !strings.Contains(errb.String(), "HTTP 503") {
		t.Errorf("fetch: %s", errb.String())
	}
	if c.Timeout != 240*time.Second {
		t.Errorf("timeout %v", c.Timeout)
	}
	ok := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`{"features":[{}]}`)) }))
	defer ok.Close()
	c2 := ok.Client()
	c2.Transport = rewrite{ok.URL}
	if run([]string{"-fetch", t.TempDir()}, &out, &errb, c2, now) != 0 {
		t.Errorf("fetch ok: %s", errb.String())
	}
}

// rewrite sends every request to the test server instead of the NHD service
type rewrite struct{ base string }

func (r rewrite) RoundTrip(req *http.Request) (*http.Response, error) {
	u := *req.URL
	u.Scheme, u.Host = "http", strings.TrimPrefix(r.base, "http://")
	req2 := req.Clone(req.Context())
	req2.URL = &u
	return http.DefaultTransport.RoundTrip(req2)
}
