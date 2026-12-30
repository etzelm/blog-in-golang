package main

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"
	log "github.com/sirupsen/logrus"
	"github.com/yukitsune/lokirus"
)

// recordHook records entries; when gate is set, Fire blocks until it closes.
type recordHook struct {
	mu      sync.Mutex
	got     []log.Fields
	gate    chan struct{}
	started chan struct{}
}

func (r *recordHook) Levels() []log.Level { return log.AllLevels }
func (r *recordHook) Fire(e *log.Entry) error {
	if r.gate != nil {
		select {
		case r.started <- struct{}{}:
		default:
		}
		<-r.gate
	}
	r.mu.Lock()
	r.got = append(r.got, e.Data)
	r.mu.Unlock()
	return nil
}

func entry(i int) *log.Entry {
	e := log.NewEntry(log.New())
	e.Data = log.Fields{"i": i}
	e.Message = "request"
	return e
}

// A stuck log sink must not hold the caller: entries beyond the queue are
// dropped and counted.
func TestAsyncHookNeverBlocksTheCaller(t *testing.T) {
	inner := &recordHook{gate: make(chan struct{}), started: make(chan struct{}, 1)}
	h := newAsyncHook(inner, 10)
	before := testutil.ToFloat64(logEntriesDropped)
	_ = h.Fire(entry(0))
	<-inner.started // the sender holds entry 0 and is stuck
	start := time.Now()
	const n = 500
	for i := 1; i <= n; i++ {
		_ = h.Fire(entry(i))
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Errorf("%d Fire calls with a stuck sink took %s", n, d)
	}
	if dropped := testutil.ToFloat64(logEntriesDropped) - before; dropped != n-10 {
		t.Errorf("dropped %v, want %d", dropped, n-10)
	}
	close(inner.gate)
	h.Close(5 * time.Second)
	if len(inner.got) != 11 {
		t.Errorf("delivered %d, want 11 (1 in flight + 10 queued)", len(inner.got))
	}
}

func TestAsyncHookCopiesFieldsAndDrainsOnClose(t *testing.T) {
	inner := &recordHook{}
	h := newAsyncHook(inner, 100)
	e := entry(1)
	_ = h.Fire(e)
	e.Data["i"] = "changed after Fire"
	for i := 2; i <= 5; i++ {
		_ = h.Fire(entry(i))
	}
	h.Close(5 * time.Second)
	h.Close(time.Second) // idempotent
	_ = h.Fire(entry(6)) // after close: ignored, no panic
	if len(inner.got) != 5 || inner.got[0]["i"] != 1 {
		t.Fatalf("got %v", inner.got)
	}
	if len(h.Levels()) != len(log.AllLevels) {
		t.Error("levels not passed through")
	}
}

func TestAsyncHookCloseGivesUpAfterTimeout(t *testing.T) {
	inner := &recordHook{gate: make(chan struct{}), started: make(chan struct{}, 1)}
	defer close(inner.gate)
	h := newAsyncHook(inner, 4)
	_ = h.Fire(entry(0))
	<-inner.started
	start := time.Now()
	h.Close(50 * time.Millisecond)
	if time.Since(start) > 2*time.Second {
		t.Error("Close waited past its timeout")
	}
}

// With the real lokirus hook and a Loki that never answers, logging still
// returns at once.
func TestLokiBlackholeDoesNotSlowLogging(t *testing.T) {
	release := make(chan struct{})
	loki := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer loki.Close()
	defer close(release)
	opts := lokirus.NewLokiHookOptions().WithHttpClient(&http.Client{Timeout: 200 * time.Millisecond})
	h := newAsyncHook(lokirus.NewLokiHookWithOpts(loki.URL, opts, log.InfoLevel), 16)
	logger := log.New()
	logger.SetOutput(new(discard))
	logger.AddHook(h)
	start := time.Now()
	for i := 0; i < 50; i++ {
		logger.WithField("i", i).Info("request")
	}
	if d := time.Since(start); d > time.Second {
		t.Errorf("50 log lines with a blackholed Loki took %s", d)
	}
	h.Close(100 * time.Millisecond)
}

type discard struct{}

func (discard) Write(p []byte) (int, error) { return len(p), nil }
