// Command flownorm builds src/weather/flow/norms.json: each gauge's normal
// range, per calendar month, from OWRD daily mean flows. Examples, from the
// blog directory:
//
//	go run ./dev/cmd/flownorm -fetch ../dl/mdf
//	go run ./dev/cmd/flownorm -src ../dl/mdf -out src/weather/flow/norms.json
package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/flow"
)

// The years the range is taken over: 30 calendar years.
const (
	firstYear = 1996
	lastYear  = 2025
	// one request per gauge, the whole record at once
	url = "https://apps.wrd.state.or.us/apps/sw/hydro_near_real_time/hydro_download.aspx?station_nbr=%s&start_date=1/1/%d&end_date=12/31/%d&dataset=MDF&format=tsv&units="
)

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr, http.DefaultClient, time.Now())) }

func run(args []string, stdout, stderr io.Writer, c *http.Client, now time.Time) int {
	fs := flag.NewFlagSet("flownorm", flag.ContinueOnError)
	fs.SetOutput(stderr)
	var fetch, src, out string
	fs.StringVar(&fetch, "fetch", "", "pull the daily means once into this directory")
	fs.StringVar(&src, "src", "", "directory with the saved daily means")
	fs.StringVar(&out, "out", "src/weather/flow/norms.json", "output file")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	var err error
	switch {
	case fetch != "":
		c.Timeout = 120 * time.Second
		err = pull(c, fetch, stdout)
	case src != "":
		err = build(src, out, now, stdout)
	default:
		fmt.Fprintln(stderr, "flownorm: -fetch or -src is required")
		return 2
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}

func pull(c *http.Client, dir string, log io.Writer) error {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	for _, g := range flow.Gauges {
		req, err := http.NewRequest(http.MethodGet, fmt.Sprintf(url, g.ID, firstYear, lastYear), nil)
		if err != nil {
			return err
		}
		req.Header.Set("User-Agent", "etzelm-blog flownorm (+https://mitchelletzel.com)")
		resp, err := c.Do(req)
		if err != nil {
			return err
		}
		b, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		resp.Body.Close()
		if err != nil {
			return err
		}
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("flownorm: %s: HTTP %d", g.ID, resp.StatusCode)
		}
		if err := os.WriteFile(filepath.Join(dir, g.ID+".tsv"), b, 0o640); err != nil {
			return err
		}
		fmt.Fprintf(log, "%s: %d bytes\n", g.ID, len(b))
	}
	return nil
}

// months reads one station's daily means, by calendar month.
func months(body []byte) (by [12][]float64, years int, err error) {
	lines := strings.Split(string(body), "\n")
	if !strings.HasPrefix(lines[0], "station_nbr\trecord_date\tmean_daily_flow_cfs") {
		return by, 0, errors.New("not a daily mean table")
	}
	seen := map[int]bool{}
	for _, l := range lines[1:] {
		f := strings.Split(l, "\t")
		if len(f) < 3 {
			continue
		}
		t, e := time.Parse("01-02-2006", f[1])
		v, e2 := strconv.ParseFloat(strings.TrimSpace(f[2]), 64)
		if e != nil || e2 != nil || v < 0 || t.Year() < firstYear || t.Year() > lastYear {
			continue
		}
		by[t.Month()-1] = append(by[t.Month()-1], v)
		seen[t.Year()] = true
	}
	return by, len(seen), nil
}

// percentile of a sorted list, linear between ranks
func percentile(v []float64, p float64) float64 {
	x := p / 100 * float64(len(v)-1)
	i := int(x)
	if i+1 >= len(v) {
		return v[len(v)-1]
	}
	return v[i] + (v[i+1]-v[i])*(x-float64(i))
}

// a month needs this many days to have a range (about three years)
const minDays = 90

func build(src, out string, now time.Time, log io.Writer) error {
	gauges := map[string]flow.Norm{}
	sums := map[string]string{}
	for _, g := range flow.Gauges {
		b, err := os.ReadFile(filepath.Join(src, g.ID+".tsv"))
		if err != nil {
			return err
		}
		by, years, err := months(b)
		if err != nil {
			return fmt.Errorf("flownorm: %s: %w", g.ID, err)
		}
		n := flow.Norm{Years: years}
		for m, v := range by {
			if len(v) < minDays {
				return fmt.Errorf("flownorm: %s: month %d has %d days", g.ID, m+1, len(v))
			}
			sort.Float64s(v)
			for i, p := range flow.Percentiles {
				n.Months[m][i] = math.Round(percentile(v, p)*10) / 10
			}
		}
		gauges[g.ID] = n
		sums[g.ID] = fmt.Sprintf("%x", sha256.Sum256(b))
		fmt.Fprintf(log, "%s: %d years\n", g.ID, years)
	}
	j, err := json.Marshal(map[string]any{
		"built": now.UTC().Format("2006-01-02"), "years": fmt.Sprintf("%d-%d", firstYear, lastYear),
		"source": "Oregon Water Resources Department, daily mean flow (dataset MDF)", "sourceSha256": sums, "gauges": gauges,
	})
	if err != nil {
		return err
	}
	return os.WriteFile(out, append(j, '\n'), 0o644)
}
