package main

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSummarize(t *testing.T) {
	var rs []result
	for i := 1; i <= 100; i++ {
		rs = append(rs, result{status: 200, dur: time.Duration(i) * time.Millisecond})
	}
	rs = append(rs, result{status: 503, dur: 200 * time.Millisecond}, result{status: 0, dur: 200 * time.Millisecond})
	s := summarize(rs, 2*time.Second)
	if s.Total != 102 || s.Counts["200"] != 100 || s.Counts["503"] != 1 || s.Counts["error"] != 1 {
		t.Fatalf("counts wrong: %+v", s)
	}
	if s.P50 != 51*time.Millisecond {
		t.Fatalf("p50=%s", s.P50)
	}
	if s.Max != 200*time.Millisecond || s.Throughput != 51 {
		t.Fatalf("max/throughput wrong: %+v", s)
	}
	if percentile(nil, .5) != 0 {
		t.Fatal("empty percentile must be 0")
	}
}

func TestParseGauges(t *testing.T) {
	in := "# HELP go_goroutines x\ngo_goroutines 12\nprocess_open_fds 7\nprocess_resident_memory_bytes 1.5e+07\nother 3\nlabelled{a=\"b\"} 1\n"
	g := parseGauges(strings.NewReader(in), gaugeNames...)
	if g["go_goroutines"] != 12 || g["process_open_fds"] != 7 || g["process_resident_memory_bytes"] != 1.5e7 || len(g) != 3 {
		t.Fatalf("got %v", g)
	}
}

func TestRunReportsStatusesAndPeaks(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/metrics", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, "go_goroutines 12\nprocess_open_fds 7\nprocess_resident_memory_bytes 3e+07\n")
	})
	mux.HandleFunc("/ok", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "ok") })
	mux.HandleFunc("/gone", func(w http.ResponseWriter, _ *http.Request) { http.NotFound(w, nil) })
	srv := httptest.NewServer(mux)
	defer srv.Close()
	var out bytes.Buffer
	code := run([]string{"-base", srv.URL, "-c", "2", "-d", "20ms", "-paths", "/ok,/gone"}, &out, io.Discard)
	got := out.String()
	if code != 0 {
		t.Fatalf("exit %d\n%s", code, got)
	}
	for _, want := range []string{"status 200: ", "status 404: ", "peak go_goroutines=12", "peak process_open_fds=7", "peak process_resident_memory_bytes=30000000", "latency p50="} {
		if !strings.Contains(got, want) {
			t.Errorf("output lacks %q:\n%s", want, got)
		}
	}
}

func TestRunFailsWhenRequestsFail(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close() // nothing listens any more: every request errors
	var out bytes.Buffer
	if code := run([]string{"-base", url, "-c", "1", "-d", "10ms", "-timeout", "1s"}, &out, io.Discard); code != 1 {
		t.Fatalf("exit %d, want 1\n%s", code, out.String())
	}
	if !strings.Contains(out.String(), "status error: ") {
		t.Errorf("no error count:\n%s", out.String())
	}
}

func TestRunRejectsBadFlags(t *testing.T) {
	for _, args := range [][]string{{"-nope"}, {"-c", "0"}} {
		if code := run(args, io.Discard, io.Discard); code != 2 {
			t.Errorf("%v: exit %d, want 2", args, code)
		}
	}
}
