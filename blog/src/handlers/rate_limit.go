package handlers

import (
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const rateLimiterPruneAt = 10000

type windowCount struct {
	start time.Time
	n     int
}

// fixedWindowLimiter counts hits per key in fixed windows.
type fixedWindowLimiter struct {
	mu     sync.Mutex
	limit  int
	window time.Duration
	hits   map[string]*windowCount
}

func newFixedWindowLimiter(limit int, window time.Duration) *fixedWindowLimiter {
	return &fixedWindowLimiter{limit: limit, window: window, hits: map[string]*windowCount{}}
}

// allow records one hit. When refused it returns the time until the window resets.
func (l *fixedWindowLimiter) allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := nowFunc()
	if len(l.hits) > rateLimiterPruneAt {
		for k, w := range l.hits {
			if now.Sub(w.start) >= l.window {
				delete(l.hits, k)
			}
		}
	}
	w := l.hits[key]
	if w == nil || now.Sub(w.start) >= l.window {
		w = &windowCount{start: now}
		l.hits[key] = w
	}
	if w.n >= l.limit {
		return false, w.start.Add(l.window).Sub(now)
	}
	w.n++
	return true, 0
}

var (
	listingLimiter = newFixedWindowLimiter(60, time.Hour)
	uploadLimiter  = newFixedWindowLimiter(30, time.Hour)
)

// rateLimited checks the per-user and per-IP counters. When it refuses it has
// written the 429 response.
func rateLimited(c *gin.Context, l *fixedWindowLimiter, email string) bool {
	var wait time.Duration
	refused := false
	for _, key := range []string{"user:" + email, "ip:" + c.ClientIP()} {
		if ok, w := l.allow(key); !ok {
			refused = true
			if w > wait {
				wait = w
			}
		}
	}
	if !refused {
		return false
	}
	secs := int((wait + time.Second - 1) / time.Second)
	if secs < 1 {
		secs = 1
	}
	c.Header("Retry-After", strconv.Itoa(secs))
	c.JSON(http.StatusTooManyRequests, gin.H{"error": "too many requests"})
	return true
}
