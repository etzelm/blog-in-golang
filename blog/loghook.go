package main

import (
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	log "github.com/sirupsen/logrus"
)

// The Loki hook (lokirus) sends one HTTP request per log line from the
// goroutine that logs, and the access log runs on every request. A slow or
// unreachable Loki would therefore hold visitors' requests. asyncHook moves
// delivery off the request path: entries go into a bounded queue, one
// goroutine sends them, and when the queue is full new entries are dropped
// and counted. The lokirus client also gets a request timeout.

const (
	logQueueSize   = 1024
	logSendTimeout = 2 * time.Second
)

var logEntriesDropped = prometheus.NewCounter(prometheus.CounterOpts{
	Name: "blog_log_entries_dropped_total",
	Help: "Log entries not shipped to Loki because the delivery queue was full.",
})

func init() { prometheus.MustRegister(logEntriesDropped) }

// asyncHook delivers entries to the wrapped hook in the background.
type asyncHook struct {
	inner  log.Hook
	queue  chan *log.Entry
	wg     sync.WaitGroup
	mu     sync.RWMutex // guards closed against a send on a closed queue
	closed bool
}

func newAsyncHook(inner log.Hook, size int) *asyncHook {
	h := &asyncHook{inner: inner, queue: make(chan *log.Entry, size)}
	h.wg.Add(1)
	go h.run()
	return h
}

func (h *asyncHook) run() {
	defer h.wg.Done()
	for e := range h.queue {
		_ = h.inner.Fire(e) // delivery errors must not log (that would loop)
	}
}

func (h *asyncHook) Levels() []log.Level { return h.inner.Levels() }

// Fire copies the entry (logrus reuses its fields after Fire returns) and
// queues it without blocking.
func (h *asyncHook) Fire(e *log.Entry) error {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.closed {
		return nil
	}
	c := *e
	c.Data = make(log.Fields, len(e.Data))
	for k, v := range e.Data {
		c.Data[k] = v
	}
	select {
	case h.queue <- &c:
	default:
		logEntriesDropped.Inc()
	}
	return nil
}

// Close stops accepting entries and waits up to timeout for the queue to
// drain (used at shutdown).
func (h *asyncHook) Close(timeout time.Duration) {
	h.mu.Lock()
	if !h.closed {
		h.closed = true
		close(h.queue)
	}
	h.mu.Unlock()
	done := make(chan struct{})
	go func() { h.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(timeout):
	}
}
