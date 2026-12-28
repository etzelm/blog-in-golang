package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/flow"
)

var now = time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)

// table is a made station record: every day of four years, the flow the day
// of the month.
func table() string {
	var b strings.Builder
	b.WriteString("station_nbr\trecord_date\tmean_daily_flow_cfs\tpublished_status\n")
	for d := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC); d.Year() < 2004; d = d.AddDate(0, 0, 1) {
		fmt.Fprintf(&b, "1\t%s\t%d   \tPublished\n", d.Format("01-02-2006"), d.Day())
	}
	b.WriteString("1\t01-01-1990\t999999\n1\t01-01-2000\t\tMissing\nshort\n")
	return b.String()
}

func TestBuild(t *testing.T) {
	dir := t.TempDir()
	out := filepath.Join(dir, "norms.json")
	var stdout, stderr bytes.Buffer
	args := []string{"-src", dir, "-out", out}
	if run(args, &stdout, &stderr, http.DefaultClient, now) != 1 {
		t.Fatal("missing inputs")
	}
	for _, g := range flow.Gauges {
		if err := os.WriteFile(filepath.Join(dir, g.ID+".tsv"), []byte(table()), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if run(args, &stdout, &stderr, http.DefaultClient, now) != 0 {
		t.Fatal(stderr.String())
	}
	var f struct {
		Gauges map[string]flow.Norm `json:"gauges"`
	}
	b, _ := os.ReadFile(out)
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	jan := f.Gauges["14064500"]
	// days 1..31, four times over: the median is 16, the 10th percentile 4
	if jan.Years != 4 || jan.Months[0][2] != 16 || jan.Months[0][0] != 4 || jan.Months[0][4] != 28 {
		t.Errorf("%+v", jan)
	}
	for _, bad := range []string{"<html>", "station_nbr\trecord_date\tmean_daily_flow_cfs\n1\t01-01-2000\t5\n"} {
		if err := os.WriteFile(filepath.Join(dir, flow.Gauges[0].ID+".tsv"), []byte(bad), 0o600); err != nil {
			t.Fatal(err)
		}
		if run(args, &stdout, &stderr, http.DefaultClient, now) != 1 {
			t.Errorf("accepted %q", bad)
		}
	}
}

// rewrite sends every request to the test server instead of OWRD
type rewrite struct{ base string }

func (r rewrite) RoundTrip(req *http.Request) (*http.Response, error) {
	u := *req.URL
	u.Scheme, u.Host = "http", strings.TrimPrefix(r.base, "http://")
	req2 := req.Clone(req.Context())
	req2.URL = &u
	return http.DefaultTransport.RoundTrip(req2)
}

func TestRun(t *testing.T) {
	var out, errb bytes.Buffer
	if run([]string{"-nope"}, &out, &errb, http.DefaultClient, now) != 2 || run(nil, &out, &errb, http.DefaultClient, now) != 2 {
		t.Error("usage")
	}
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		w.Write([]byte(table()))
	}))
	defer srv.Close()
	c := &http.Client{Transport: rewrite{srv.URL}}
	dir := t.TempDir()
	if run([]string{"-fetch", dir}, &out, &errb, c, now) != 0 {
		t.Fatal(errb.String())
	}
	if _, err := os.Stat(filepath.Join(dir, flow.Gauges[0].ID+".tsv")); err != nil {
		t.Error(err)
	}
	status = http.StatusServiceUnavailable
	if run([]string{"-fetch", dir}, &out, &errb, c, now) != 1 || !strings.Contains(errb.String(), "HTTP 503") {
		t.Error(errb.String())
	}
}
