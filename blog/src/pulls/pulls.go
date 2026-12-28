// Package pulls keeps the number of merged pull requests in the résumé text
// current. It asks GitHub's public search every six hours, in the background,
// and hands each new number to the server; no visitor request ever waits for
// GitHub. The calls go through package upstream, so the time limits, the
// backoff and the copy on disk are the ones the weather sources use.
//
// resume.json keeps a hand-written number ("over 170 merged pull requests
// since September 2026"). It is what the PDF prints, what the page shows until
// a first count is known, and the lowest count that is believed.
package pulls

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/view"
	log "github.com/sirupsen/logrus"
)

const (
	// Interval is how long a good count is kept before GitHub is asked again.
	Interval = 6 * time.Hour
	// checkEvery is how often Run looks whether a call is due. Looking is
	// free: package upstream refuses a call before its time.
	checkEvery = 5 * time.Minute

	host = "api.github.com"
	// key names the stored count. Change it with the query, so that a count of
	// something else is never read back.
	key = "openclaw-org-since-2026-09"
	// Merged pull requests by etzelm in every public repository of the openclaw
	// organization. The date is the "since September 2026" of the résumé text.
	// No login: public search needs none.
	searchURL = "https://" + host + "/search/issues?per_page=1&q=" +
		"org:openclaw+author:etzelm+is:pr+is:merged+merged:%3E%3D2026-09-01"
	// GitHub refuses requests without a client name. This one says nothing
	// about the site or its owner.
	userAgent = "merged-pr-count/1.0"
)

// phrase is the résumé wording that carries the hand-written number.
var phrase = regexp.MustCompile(`\b[Oo]ver (\d{1,6}) (merged pull requests since September 2026)\b`)

// Fill puts the count n into text: "over 170 merged pull requests since ..."
// becomes "184 merged pull requests since ...". Text without the phrase, or
// with a higher number than n, is returned unchanged.
func Fill(text string, n int) string {
	return phrase.ReplaceAllStringFunc(text, func(s string) string {
		m := phrase.FindStringSubmatch(s)
		if floor, err := strconv.Atoi(m[1]); err != nil || n < floor {
			return s
		}
		return view.Commas(n) + " " + m[2]
	})
}

// FillResume puts the count n into the texts of r that the website shows. The
// PDF wording is left alone.
func FillResume(r *models.Resume, n int) {
	r.Summary = Fill(r.Summary, n)
	if r.Featured == nil {
		return
	}
	for i := range r.Featured.Items {
		r.Featured.Items[i].Detail = Fill(r.Featured.Items[i].Detail, n)
	}
}

// Floor is the hand-written number in the résumé summary, 0 without one.
func Floor(r *models.Resume) int {
	m := phrase.FindStringSubmatch(r.Summary)
	if m == nil {
		return 0
	}
	n, _ := strconv.Atoi(m[1])
	return n
}

// Counter refreshes the count. Its methods are for one goroutine at a time.
type Counter struct {
	client  *upstream.Client // nil: never asks GitHub
	src     *upstream.Source
	floor   int
	last    int // last believed count, 0 = none yet
	publish func(int)
}

// New returns a Counter that calls GitHub through client and passes every new
// count to publish. floor is the hand-written number (see Floor).
func New(client *upstream.Client, floor int, publish func(int)) *Counter {
	c := &Counter{client: client, floor: floor, publish: publish}
	c.src = &upstream.Source{
		Name: "github-pulls", Hosts: []string{host},
		MinInterval:   15 * time.Minute, // between tries while GitHub fails
		Refresh:       Interval,
		MaxStale:      math.MaxInt64, // an old count is still closer than the hand-written one
		Timeout:       10 * time.Second,
		MaxBytes:      1 << 20, // one search hit; its text alone can be 64k characters
		HourlyCeiling: 4,
		Accept:        "application/vnd.github+json",
		Decode:        c.decode,
	}
	return c
}

// FromEnv builds the Counter from the environment:
//
//	PR_COUNT=live (default) | off | <number>   a number is shown as is and
//	                                           GitHub is never asked (tests)
//
// The copy on disk lives next to the weather's (upstream.CacheDir). Under
// `go test` the default is off, so no test can reach the network. Without the
// phrase in the résumé there is nothing to fill in, and GitHub is not asked.
func FromEnv(getenv func(string) string, publish func(int)) *Counter {
	mode := getenv("PR_COUNT")
	if mode == "" && !testing.Testing() {
		mode = "live"
	}
	off := &Counter{publish: publish}
	switch mode {
	case "", "off":
		return off
	case "live":
		r, err := models.LoadResume()
		if err != nil || Floor(r) == 0 {
			log.Warn("pull request count: the résumé summary has no count to keep current; GitHub is not asked")
			return off
		}
		return New(upstream.NewClient(userAgent, upstream.CacheDir()), Floor(r), publish)
	}
	n, err := strconv.Atoi(mode)
	if err != nil || n < 1 {
		log.WithField("PR_COUNT", mode).Warn("pull request count: not live, off or a number; off")
		return off
	}
	log.WithField("count", n).Warn("PR_COUNT is a fixed number, not GitHub's count")
	off.last = n
	return off
}

// Restore publishes the count saved by an earlier process, without a call.
// Run it before serving, so the first page already has the number.
func (c *Counter) Restore() {
	if c.client == nil {
		if c.last > 0 {
			c.publish(c.last)
		}
		return
	}
	c.refresh(upstream.CacheOnly(context.Background()))
}

// Run keeps the count current until ctx ends.
func (c *Counter) Run(ctx context.Context) {
	if c.client == nil {
		return
	}
	t := time.NewTicker(checkEvery)
	defer t.Stop()
	for {
		c.refresh(ctx)
		select {
		case <-t.C:
		case <-ctx.Done():
			return
		}
	}
}

// refresh asks for the count (package upstream decides whether that is a call
// or the stored answer) and publishes it when it changed.
func (c *Counter) refresh(ctx context.Context) {
	r, err := c.client.Get(ctx, c.src, key, searchURL)
	if err != nil {
		return // nothing stored and GitHub failed; upstream logged and counted it
	}
	n, err := strconv.Atoi(string(r.Body))
	if err != nil || n == c.last || n < c.floor {
		return
	}
	log.WithFields(log.Fields{"count": n, "before": c.last}).Info("pull request count")
	c.last = n
	c.publish(n)
}

// decode reads the count from a search answer. An error keeps the last good
// count and makes package upstream try again later.
func (c *Counter) decode(body []byte) ([]byte, error) {
	var a struct {
		Total      *int  `json:"total_count"`
		Incomplete *bool `json:"incomplete_results"`
	}
	if err := json.Unmarshal(body, &a); err != nil {
		return nil, fmt.Errorf("pull request count: %w", err)
	}
	if a.Total == nil || a.Incomplete == nil {
		return nil, errors.New("pull request count: not a search answer")
	}
	if *a.Incomplete {
		// GitHub ran out of time and counted only a part.
		return nil, errors.New("pull request count: incomplete results")
	}
	if err := c.check(*a.Total); err != nil {
		return nil, err
	}
	return []byte(strconv.Itoa(*a.Total)), nil
}

// check says whether n can be the count. A merged pull request stays merged,
// so the count should only grow. It can still shrink a little for a real
// reason (a repository goes private or is deleted), and then GitHub's lower
// number is the true one. A big drop, or a count under the hand-written
// number, is a fault in the search, and so is a jump to ten times the count
// (the author filter ignored, for example).
func (c *Counter) check(n int) error {
	low := max(c.floor, c.last-c.last/20)
	high := 10 * max(c.floor, c.last)
	if c.last == 0 {
		high = 50 * c.floor // the hand-written number may be years old
	}
	if n < low || n > high {
		return fmt.Errorf("pull request count: %d is outside %d to %d", n, low, high)
	}
	return nil
}
