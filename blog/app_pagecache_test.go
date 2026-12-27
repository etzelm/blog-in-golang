package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// The page routes answer HEAD with the GET headers and no body, send exactly
// one Vary: Accept-Encoding to every client, and report cache results to
// /metrics.
func TestPageRoutes_HEADVaryAndMetrics(t *testing.T) {
	silenceLogrus(t)
	r, _ := integrationServer(t)
	srv := httptest.NewServer(r)
	defer srv.Close()
	for _, p := range pageRoutes {
		for _, gz := range []bool{false, true} {
			get := fetch(t, srv.URL, p, gz)
			head := fetchMethod(t, http.MethodHead, srv.URL, p, gz)
			if head.status != 200 || head.wire != 0 {
				t.Errorf("HEAD %s gzip=%v: %d, %d body bytes", p, gz, head.status, head.wire)
			}
			if head.header.Get("Content-Length") != strconv.Itoa(get.wire) {
				t.Errorf("HEAD %s gzip=%v: Content-Length %s, GET sent %d", p, gz, head.header.Get("Content-Length"), get.wire)
			}
			for _, f := range []fetched{get, head} {
				if v := f.header.Values("Vary"); len(v) != 1 || v[0] != "Accept-Encoding" {
					t.Errorf("%s gzip=%v: Vary %q", p, gz, v)
				}
				if f.header.Get("ETag") == "" || f.header.Get("X-Frame-Options") != "DENY" {
					t.Errorf("%s gzip=%v: ETag %q XFO %q", p, gz, f.header.Get("ETag"), f.header.Get("X-Frame-Options"))
				}
			}
		}
	}
	res, err := http.Get(srv.URL + "/metrics")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	for _, want := range []string{`blog_page_cache_requests_total{result="hit"}`, `blog_page_cache_requests_total{result="miss"}`, "blog_page_cache_entries", "blog_page_cache_bytes"} {
		if !strings.Contains(string(body), want) {
			t.Errorf("/metrics lacks %s", want)
		}
	}
}

// Requests that carry the realtor session cookies are never served from or
// stored in the page cache.
func TestPageRoutes_SessionBypass(t *testing.T) {
	silenceLogrus(t)
	r, _ := integrationServer(t)
	srv := httptest.NewServer(r)
	defer srv.Close()
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/posts", nil)
	req.Header.Set("Cookie", "userToken=x; user=y")
	res, err := rawClient().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.Header.Get("X-Page-Cache") != "bypass" {
		t.Errorf("session request: X-Page-Cache %q", res.Header.Get("X-Page-Cache"))
	}
	if f := fetch(t, srv.URL, "/posts", false); f.header.Get("X-Page-Cache") != "miss" {
		t.Errorf("first anonymous request after a session request: %q, want miss", f.header.Get("X-Page-Cache"))
	}
}
