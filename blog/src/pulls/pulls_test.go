package pulls

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/models"
	"github.com/etzelm/blog-in-golang/src/upstream"
	log "github.com/sirupsen/logrus"
)

// recorded is a real answer from the search (2026-12-28), with the one hit
// cut down to a few fields.
const recorded = `{"total_count":184,"incomplete_results":false,"items":[{"number":233845,"state":"closed","body":"has \"total_count\":1 in its text"}],"search_type":"lexical"}`

func search(n string) string {
	return `{"total_count":` + n + `,"incomplete_results":false,"items":[]}`
}

func TestMain(m *testing.M) {
	log.SetOutput(io.Discard)
	os.Exit(m.Run())
}

// world is a Counter with a fake GitHub and a fake clock. No network.
type world struct {
	t     *testing.T
	dir   string
	now   time.Time
	shown []int
	mu    sync.Mutex
	calls []time.Time
	reqs  []*http.Request
	reply func(*http.Request) (*http.Response, error)
	*Counter
}

func (w *world) RoundTrip(r *http.Request) (*http.Response, error) {
	w.mu.Lock()
	w.calls = append(w.calls, w.now)
	w.reqs = append(w.reqs, r)
	f := w.reply
	w.mu.Unlock()
	return f(r)
}

func answer(status int, body string, hdr ...string) func(*http.Request) (*http.Response, error) {
	return func(r *http.Request) (*http.Response, error) {
		h := http.Header{}
		for i := 0; i+1 < len(hdr); i += 2 {
			h.Set(hdr[i], hdr[i+1])
		}
		return &http.Response{StatusCode: status, Header: h, Body: io.NopCloser(strings.NewReader(body)), ContentLength: int64(len(body)), Request: r}, nil
	}
}

func newWorld(t *testing.T) *world {
	w := &world{t: t, dir: t.TempDir(), now: time.Date(2026, 12, 28, 18, 0, 0, 0, time.UTC), reply: answer(200, recorded)}
	w.start()
	return w
}

// start is a server start: a new client and Counter over the same directory.
func (w *world) start() {
	w.shown = nil
	client := upstream.NewClientWith(userAgent, w.dir, w, func() time.Time { return w.now })
	w.Counter = New(client, 170, func(n int) { w.shown = append(w.shown, n) })
	w.src.Timeout = 50 * time.Millisecond
	w.Restore()
}

// run lets d pass, looking for a due call as often as Run does.
func (w *world) run(d time.Duration) {
	for end := w.now.Add(d); !w.now.After(end); w.now = w.now.Add(checkEvery) {
		w.refresh(context.Background())
	}
}

func (w *world) want(shown ...int) {
	w.t.Helper()
	if !slices.Equal(w.shown, shown) {
		w.t.Errorf("shown %v, want %v", w.shown, shown)
	}
}

func TestFirstStartAsksGitHubOnce(t *testing.T) {
	w := newWorld(t)
	w.want() // nothing stored: the page keeps the text in resume.json
	if len(w.calls) != 0 {
		t.Fatalf("Restore made %d calls", len(w.calls))
	}
	w.run(0)
	w.want(184)
	r := w.reqs[0]
	if r.URL.String() != searchURL || r.Method != http.MethodGet {
		t.Errorf("asked %s %s", r.Method, r.URL)
	}
	if q := r.URL.Query().Get("q"); q != "org:openclaw author:etzelm is:pr is:merged merged:>=2026-09-01" {
		t.Errorf("query %q", q)
	}
	if r.Header.Get("User-Agent") != userAgent || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
		t.Errorf("headers %v", r.Header)
	}
}

func TestRefreshEverySixHours(t *testing.T) {
	w := newWorld(t)
	w.run(5 * time.Hour)
	w.reply = answer(200, search("190"))
	w.run(50 * time.Minute)
	w.want(184)
	w.run(17 * time.Hour)
	w.want(184, 190)
	if len(w.calls) != 4 {
		t.Errorf("%d calls in a day, want 4", len(w.calls))
	}
	for i := 1; i < len(w.calls); i++ {
		if d := w.calls[i].Sub(w.calls[i-1]); d < Interval || d > Interval+checkEvery {
			t.Errorf("call %d came %v after the one before", i, d)
		}
	}
}

func TestRestartKeepsTheCount(t *testing.T) {
	w := newWorld(t)
	w.run(0)
	w.reply = answer(500, "")
	for _, down := range []time.Duration{time.Hour, 60 * 24 * time.Hour} {
		w.now = w.now.Add(down)
		before := len(w.calls)
		w.start()
		w.want(184)
		if len(w.calls) != before {
			t.Errorf("after %v: Restore called GitHub", down)
		}
		w.run(time.Hour)
		w.want(184)
	}
	w.reply = answer(200, search("201"))
	w.run(time.Hour)
	w.want(184, 201)
}

func TestRestartWithADamagedCopy(t *testing.T) {
	w := newWorld(t)
	w.run(0)
	files, _ := filepath.Glob(filepath.Join(w.dir, "*.body"))
	if len(files) != 1 {
		t.Fatalf("files %v", files)
	}
	if err := os.WriteFile(files[0], []byte("999"), 0o600); err != nil {
		t.Fatal(err)
	}
	w.start()
	w.want()
	w.run(0)
	w.want(184)
}

// Every way GitHub can fail: the last good count stays, few calls are made,
// and the count is current again soon after GitHub is back. The same faults on
// a first start show nothing, so the text in resume.json stays.
func TestFaults(t *testing.T) {
	faults := map[string]func(*http.Request) (*http.Response, error){
		"slow": func(r *http.Request) (*http.Response, error) {
			<-r.Context().Done()
			return nil, r.Context().Err()
		},
		"hangs in the body": func(r *http.Request) (*http.Response, error) {
			pr, pw := io.Pipe()
			go func() { <-r.Context().Done(); pw.CloseWithError(r.Context().Err()) }()
			return &http.Response{StatusCode: 200, Header: http.Header{}, Body: pr, ContentLength: -1, Request: r}, nil
		},
		"no DNS": func(*http.Request) (*http.Response, error) {
			return nil, &net.DNSError{Err: "no such host", Name: host}
		},
		"refused":          func(*http.Request) (*http.Response, error) { return nil, errors.New("connection refused") },
		"500":              answer(500, "oops"),
		"503":              answer(503, ""),
		"rate limit 403":   answer(403, `{"message":"API rate limit exceeded"}`, "X-Ratelimit-Remaining", "0"),
		"rate limit 429":   answer(429, "", "Retry-After", "60"),
		"redirect":         answer(302, "", "Location", "https://example.org/"),
		"query refused":    answer(422, `{"message":"Validation Failed"}`),
		"empty":            answer(200, ""),
		"HTML":             answer(200, "<html>Unicorn!</html>"),
		"truncated":        answer(200, recorded[:40]),
		"other JSON":       answer(200, `{"message":"hello"}`),
		"null count":       answer(200, search("null")),
		"text count":       answer(200, search(`"190"`)),
		"fraction":         answer(200, search("190.5")),
		"huge count":       answer(200, search("99999999999999999999")),
		"zero":             answer(200, search("0")),
		"negative":         answer(200, search("-190")),
		"everybody's":      answer(200, search("52000")),
		"big drop":         answer(200, search("171")),
		"under the résumé": answer(200, search("169")),
		"incomplete":       answer(200, `{"total_count":190,"incomplete_results":true,"items":[]}`),
		"no completeness":  answer(200, `{"total_count":190,"items":[]}`),
		"oversized":        answer(200, search("190")+strings.Repeat(" ", 1<<20)),
	}
	for name, fault := range faults {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			w := newWorld(t)
			w.run(0)
			w.now = w.now.Add(Interval)
			w.calls, w.reply = nil, fault
			w.run(24 * time.Hour)
			w.want(184)
			if n := len(w.calls); n < 24 || n > 60 {
				t.Errorf("%d calls in a day of failures", n)
			}
			w.reply = answer(200, search("190"))
			w.run(35 * time.Minute)
			w.want(184, 190)

			if name == "big drop" {
				return // believable without an earlier count to compare with
			}
			cold := newWorld(t)
			cold.reply = fault
			cold.run(time.Hour)
			cold.want()
			cold.reply = answer(200, recorded)
			cold.run(35 * time.Minute)
			cold.want(184)
		})
	}
}

func TestRetryAfterIsHonoured(t *testing.T) {
	w := newWorld(t)
	w.reply = answer(429, "", "Retry-After", "7200")
	w.run(115 * time.Minute)
	if len(w.calls) != 1 {
		t.Errorf("%d calls inside Retry-After", len(w.calls))
	}
	w.reply = answer(200, recorded)
	w.run(10 * time.Minute)
	w.want(184)
}

func TestFallingCount(t *testing.T) {
	for _, c := range []struct {
		last, n int
		ok      bool
	}{
		{0, 170, true}, {0, 169, false}, {0, 8500, true}, {0, 8501, false},
		{184, 184, true}, {184, 183, true}, {184, 175, true}, {184, 174, false},
		{172, 170, true}, {172, 169, false}, {184, 1840, true}, {184, 1841, false},
	} {
		k := &Counter{floor: 170, last: c.last}
		if err := k.check(c.n); (err == nil) != c.ok {
			t.Errorf("after %d, %d: %v", c.last, c.n, err)
		}
	}
	// A small drop is shown: it is what GitHub's own page says too.
	w := newWorld(t)
	w.run(0)
	w.reply = answer(200, search("182"))
	w.run(Interval)
	w.want(184, 182)
}

// The hand-written number was raised past the stored count.
func TestStoredCountUnderTheResumeIsNotShown(t *testing.T) {
	w := newWorld(t)
	w.run(0)
	w.start()
	w.shown, w.last, w.floor = nil, 0, 200
	w.Restore()
	w.want()
}

func TestRunStopsWithTheServer(t *testing.T) {
	w := newWorld(t)
	got := make(chan int, 1)
	w.publish = func(n int) { got <- n }
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() { w.Run(ctx); close(done) }()
	for _, step := range []string{"publish", "stop"} {
		select {
		case n := <-got:
			if n != 184 {
				t.Errorf("published %d", n)
			}
			cancel()
		case <-done:
		case <-time.After(10 * time.Second):
			t.Fatalf("no %s", step)
		}
	}
}

func TestFromEnv(t *testing.T) {
	t.Chdir("../..") // LoadResume reads data/resume.json
	t.Setenv("WEATHER_CACHE_DIR", t.TempDir())
	for mode, want := range map[string]struct {
		live bool
		n    int
	}{"": {}, "off": {}, "live": {live: true}, "184": {n: 184}, "0": {}, "-3": {}, "lots": {}} {
		n := 0
		c := FromEnv(func(k string) string { return map[string]string{"PR_COUNT": mode}[k] }, func(got int) { n = got })
		if (c.client != nil) != want.live {
			t.Errorf("PR_COUNT=%q: live %v", mode, c.client != nil)
		}
		c.Restore()
		if n != want.n {
			t.Errorf("PR_COUNT=%q shows %d", mode, n)
		}
		if !want.live {
			c.Run(context.Background()) // returns at once
		} else if r, err := models.LoadResume(); err != nil || c.floor != Floor(r) {
			t.Errorf("floor %d, %v", c.floor, err)
		}
	}
	t.Chdir(t.TempDir())
	if c := FromEnv(func(string) string { return "live" }, nil); c.client != nil {
		t.Error("asks GitHub with no résumé to fill")
	}
}

func TestFill(t *testing.T) {
	for _, c := range []struct {
		in   string
		n    int
		want string
	}{
		{"an AI agent, with over 170 merged pull requests since September 2026. More.", 184, "an AI agent, with 184 merged pull requests since September 2026. More."},
		{"An agent. Over 170 merged pull requests since September 2026.", 1234, "An agent. 1,234 merged pull requests since September 2026."},
		{"Over 170 merged pull requests since September 2026.", 170, "170 merged pull requests since September 2026."},
		{"Over 170 merged pull requests since September 2026.", 169, "Over 170 merged pull requests since September 2026."},
		{"Over 170 merged pull requests since September 2026.", 0, "Over 170 merged pull requests since September 2026."},
		{"Over 170 merged pull requests since May 2025.", 184, "Over 170 merged pull requests since May 2025."},
		{"Moreover 170 merged pull requests since September 2026", 184, "Moreover 170 merged pull requests since September 2026"},
		{"no count", 184, "no count"},
	} {
		if got := Fill(c.in, c.n); got != c.want {
			t.Errorf("Fill(%q, %d) = %q", c.in, c.n, got)
		}
	}
}

// Every count in the real résumé must be one that Fill finds: a rewording
// that breaks this fails here instead of quietly freezing the number.
func TestTheRealResume(t *testing.T) {
	r, err := models.LoadResumeFrom("../../data/resume.json")
	if err != nil {
		t.Fatal(err)
	}
	if Floor(r) == 0 {
		t.Fatal("the summary has no count")
	}
	pdf := r.Featured.Items[0].PDF.Detail
	n := 1404
	FillResume(r, n)
	texts := []string{r.Summary}
	for _, it := range r.Featured.Items {
		texts = append(texts, it.Detail)
	}
	found := 0
	for _, s := range texts {
		if !strings.Contains(s, "merged pull request") {
			continue
		}
		found++
		if !strings.Contains(s, "1,404 merged pull requests since September 2026") || strings.Contains(strings.ToLower(s), "over") {
			t.Errorf("not filled in: %q", s)
		}
	}
	if found != 2 {
		t.Errorf("%d texts state the count, want 2", found)
	}
	if r.Featured.Items[0].PDF.Detail != pdf {
		t.Error("the PDF wording changed")
	}
	FillResume(&models.Resume{}, n) // no featured block
	if Floor(&models.Resume{}) != 0 {
		t.Error("a floor without a summary")
	}
}
