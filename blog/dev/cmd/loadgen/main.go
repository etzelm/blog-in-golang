// Command loadgen is a small bounded HTTP load generator for local drills.
// It spreads requests over a fixed URL mix, records latency percentiles and
// status counts, and samples go_goroutines, process_resident_memory_bytes and
// process_open_fds from /metrics while it runs.
//
//	loadgen -base http://127.0.0.1:8150 -c 20 -d 30s
package main

import (
	"bufio"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var defaultPaths = "/,/posts,/article/2,/article/3,/article/4,/article/5,/robots.txt,/healthz,/metrics"

type result struct {
	status int // 0 means transport error
	dur    time.Duration
}

type summary struct {
	Total      int
	Counts     map[string]int
	P50, P95   time.Duration
	P99, Max   time.Duration
	Throughput float64
}

// percentile returns the p-th percentile (0..1) of a sorted slice.
func percentile(sorted []time.Duration, p float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	i := int(p*float64(len(sorted))+0.5) - 1
	if i < 0 {
		i = 0
	}
	if i >= len(sorted) {
		i = len(sorted) - 1
	}
	return sorted[i]
}

func summarize(rs []result, elapsed time.Duration) summary {
	s := summary{Total: len(rs), Counts: map[string]int{}}
	ds := make([]time.Duration, 0, len(rs))
	for _, r := range rs {
		k := strconv.Itoa(r.status)
		if r.status == 0 {
			k = "error"
		}
		s.Counts[k]++
		ds = append(ds, r.dur)
	}
	sort.Slice(ds, func(i, j int) bool { return ds[i] < ds[j] })
	s.P50, s.P95, s.P99 = percentile(ds, .50), percentile(ds, .95), percentile(ds, .99)
	if len(ds) > 0 {
		s.Max = ds[len(ds)-1]
	}
	if elapsed > 0 {
		s.Throughput = float64(len(rs)) / elapsed.Seconds()
	}
	return s
}

// parseGauges extracts the named unlabelled metrics from Prometheus text.
func parseGauges(r io.Reader, names ...string) map[string]float64 {
	out := map[string]float64{}
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) != 2 {
			continue
		}
		for _, n := range names {
			if f[0] == n {
				if v, err := strconv.ParseFloat(f[1], 64); err == nil {
					out[n] = v
				}
			}
		}
	}
	return out
}

var gaugeNames = []string{"go_goroutines", "process_resident_memory_bytes", "process_open_fds"}

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }

// run returns 0 on success, 1 when any request failed, 2 on bad flags.
func run(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("loadgen", flag.ContinueOnError)
	fs.SetOutput(stderr)
	base := fs.String("base", "http://127.0.0.1:8150", "server base URL")
	c := fs.Int("c", 20, "concurrent workers")
	d := fs.Duration("d", 30*time.Second, "run duration")
	paths := fs.String("paths", defaultPaths, "comma-separated URL paths, cycled")
	timeout := fs.Duration("timeout", 15*time.Second, "per-request timeout")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *c < 1 {
		fmt.Fprintln(stderr, "loadgen: -c must be at least 1")
		return 2
	}
	ps := strings.Split(*paths, ",")
	cl := &http.Client{Timeout: *timeout, Transport: &http.Transport{MaxIdleConnsPerHost: *c, MaxConnsPerHost: *c}}

	var mu sync.Mutex
	var all []result
	peak := map[string]float64{}
	stop := make(chan struct{})
	var wg, swg sync.WaitGroup
	sc := &http.Client{Timeout: 3 * time.Second}
	sample := func() {
		resp, err := sc.Get(*base + "/metrics")
		if err != nil {
			return
		}
		g := parseGauges(resp.Body, gaugeNames...)
		resp.Body.Close()
		mu.Lock()
		for k, v := range g {
			if v > peak[k] {
				peak[k] = v
			}
		}
		mu.Unlock()
	}

	swg.Add(1)
	go func() {
		defer swg.Done()
		t := time.NewTicker(250 * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case <-stop:
				return
			case <-t.C:
				sample()
			}
		}
	}()

	start := time.Now()
	deadline := start.Add(*d)
	var idx int
	for w := 0; w < *c; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var local []result
			for time.Now().Before(deadline) {
				mu.Lock()
				p := ps[idx%len(ps)]
				idx++
				mu.Unlock()
				t0 := time.Now()
				resp, err := cl.Get(*base + p)
				r := result{dur: 0}
				if err == nil {
					_, _ = io.Copy(io.Discard, resp.Body)
					resp.Body.Close()
					r.status = resp.StatusCode
				}
				r.dur = time.Since(t0)
				local = append(local, r)
			}
			mu.Lock()
			all = append(all, local...)
			mu.Unlock()
		}()
	}
	wg.Wait()
	elapsed := time.Since(start)
	close(stop)
	swg.Wait()
	sample() // at least one sample, however short the run

	s := summarize(all, elapsed)
	fmt.Fprintf(stdout, "requests=%d elapsed=%s throughput=%.1f/s\n", s.Total, elapsed.Round(time.Millisecond), s.Throughput)
	fmt.Fprintf(stdout, "latency p50=%s p95=%s p99=%s max=%s\n", s.P50, s.P95, s.P99, s.Max)
	keys := make([]string, 0, len(s.Counts))
	for k := range s.Counts {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		fmt.Fprintf(stdout, "status %s: %d\n", k, s.Counts[k])
	}
	for _, n := range gaugeNames {
		fmt.Fprintf(stdout, "peak %s=%.0f\n", n, peak[n])
	}
	if s.Counts["error"] > 0 {
		return 1
	}
	return 0
}
