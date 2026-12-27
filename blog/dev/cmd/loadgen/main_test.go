package main

import (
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
