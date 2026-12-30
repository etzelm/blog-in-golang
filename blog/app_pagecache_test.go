package main

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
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

// The trees and the buildings are read piece by piece: a browser that accepts
// gzip must still get the bytes it asked for, not a gzipped file.
func TestPiecewiseFilesKeepRanges(t *testing.T) {
	r, _ := integrationServer(t)
	srv := httptest.NewServer(r)
	defer srv.Close()
	for _, name := range []string{"forest.bin", "homes.bin"} {
		file, err := os.ReadFile("public/terrain/" + name)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodGet, srv.URL+"/public/terrain/"+name+"?v=0123456789", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Accept-Encoding", "gzip")
		req.Header.Set("Range", "bytes=100-299")
		resp, err := rawClient().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != http.StatusPartialContent || resp.Header.Get("Content-Encoding") != "" {
			t.Errorf("%s: status %d, encoding %q, want 206 and none", name, resp.StatusCode, resp.Header.Get("Content-Encoding"))
		}
		if !bytes.Equal(got, file[100:300]) {
			t.Errorf("%s: %d bytes that are not bytes 100 to 299 of the file", name, len(got))
		}
	}
}
