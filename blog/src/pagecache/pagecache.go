// Package pagecache is a small in-memory cache for rendered HTML pages.
//
// It replaces gin-contrib/cache's CachePage on the page routes. The rules:
//   - It stores the uncompressed body, the status and an allow-listed set of
//     headers. A gzip copy is made once when the page is stored; compression
//     happens after the cache, so every client gets a body that matches its
//     Content-Encoding and Content-Length.
//   - The key is the method (HEAD shares the GET entry), the cleaned path and
//     only the query parameters on an explicit allow-list (default none).
//   - Concurrent misses for one key run the handler once (single flight).
//   - Only 200 responses to GET and HEAD are stored, never a response with
//     Set-Cookie or Cache-Control no-store/private, and never anything for a
//     request that carries a session cookie or an Authorization header.
//   - Size is bounded by entry count and bytes (least recently used goes
//     first). Entries are fresh for TTL; an expired entry may still be served
//     for MaxStale when a re-render fails with a 5xx.
package pagecache

import (
	"bytes"
	"compress/gzip"
	"container/list"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
)

// Result is what the cache did for one request.
type Result string

// Results reported to Options.Observe.
const (
	Hit       Result = "hit"       // served a fresh stored page
	Coalesced Result = "coalesced" // waited for a concurrent render of the same key and served its result
	Miss      Result = "miss"      // ran the handler
	Stale     Result = "stale"     // re-render failed (5xx or degraded); served an expired stored page
	Bypass    Result = "bypass"    // request carries a session; cache not used
	Degraded  Result = "degraded"  // handler rendered without some of its data and no stored page existed
)

// degradedKey is the gin context key set by MarkDegraded.
const degradedKey = "pagecache.degraded"

// MarkDegraded tells the page cache that the handler rendered this response
// without some of its data (a dependency was down). The response is never
// stored, a stored page for the key is served instead when one exists (even
// an expired one within MaxStale), and otherwise the degraded response goes
// out with Cache-Control: no-store so no CDN keeps it.
func MarkDegraded(c *gin.Context) { c.Set(degradedKey, true) }

// HeaderState is the response header that names the Result.
const HeaderState = "X-Page-Cache"

// StaleCacheControl is sent with a stale page so a CDN asks again soon
// instead of keeping an old copy for the page's normal lifetime.
const StaleCacheControl = "public, max-age=0, s-maxage=60, must-revalidate"

// storedHeaders are the only response headers kept in an entry.
var storedHeaders = []string{"Cache-Control", "Content-Language", "Content-Type", "Last-Modified", "X-Robots-Tag"}

// Options configure a Cache. Zero values get the defaults noted.
type Options struct {
	MaxEntries    int              // default 128
	MaxBytes      int              // plain plus gzip bytes; default 16 MiB
	TTL           time.Duration    // fresh lifetime; default 1 hour
	MaxStale      time.Duration    // extra time an expired page may be served on a 5xx; default 7 days, negative = never
	AllowQuery    []string         // query parameters that are part of the key; default none
	BypassCookies []string         // cookies that mark a session; such requests skip the cache
	MinGzip       int              // smallest body that is compressed; default 512 bytes
	Now           func() time.Time // clock; default time.Now
	Observe       func(Result)     // called once per request; may be nil
	OnSize        func(entries, bytes int)
}

type entry struct {
	key    string
	status int
	header http.Header
	body   []byte
	gz     []byte
	etag   string
	etagGz string
	stored time.Time
	elem   *list.Element
}

func (e *entry) size() int { return len(e.body) + len(e.gz) }

type call struct {
	done  chan struct{}
	entry *entry // set when the leader stored a page

	// Set when the leader's render failed because a dependency was down
	// (degraded or 5xx), so waiters share that outcome instead of each
	// spending another upstream budget. At most one of the two is set.
	stale  *entry    // expired stored page the leader served
	outage *captured // uncached failure response, already marked no-store
}

// Cache is safe for concurrent use.
type Cache struct {
	opt      Options
	allow    map[string]bool
	mu       sync.Mutex
	entries  map[string]*entry
	lru      *list.List // front = most recently used
	bytes    int
	inflight map[string]*call
	waiting  atomic.Int32 // requests blocked on another request's render
}

// New returns a Cache with defaults applied.
func New(opt Options) *Cache {
	if opt.MaxEntries <= 0 {
		opt.MaxEntries = 128
	}
	if opt.MaxBytes <= 0 {
		opt.MaxBytes = 16 << 20
	}
	if opt.TTL <= 0 {
		opt.TTL = time.Hour
	}
	if opt.MaxStale < 0 {
		opt.MaxStale = 0
	} else if opt.MaxStale == 0 {
		opt.MaxStale = 7 * 24 * time.Hour
	}
	if opt.MinGzip <= 0 {
		opt.MinGzip = 512
	}
	if opt.Now == nil {
		opt.Now = time.Now
	}
	allow := map[string]bool{}
	for _, q := range opt.AllowQuery {
		allow[q] = true
	}
	return &Cache{opt: opt, allow: allow, entries: map[string]*entry{}, lru: list.New(), inflight: map[string]*call{}}
}

// Len is the number of stored pages.
func (pc *Cache) Len() int {
	pc.mu.Lock()
	defer pc.mu.Unlock()
	return len(pc.entries)
}

// Bytes is the stored size (plain plus gzip bodies).
func (pc *Cache) Bytes() int {
	pc.mu.Lock()
	defer pc.mu.Unlock()
	return pc.bytes
}

// Purge drops every stored page. It is the invalidation hook (the server
// calls it on SIGHUP).
func (pc *Cache) Purge() {
	pc.mu.Lock()
	pc.entries = map[string]*entry{}
	pc.lru.Init()
	pc.bytes = 0
	pc.sizeChanged()
	pc.mu.Unlock()
}

// Invalidate drops the stored page for one path (all allow-listed query
// variants of it).
func (pc *Cache) Invalidate(p string) {
	base := http.MethodGet + " " + cleanPath(p)
	pc.mu.Lock()
	for k, e := range pc.entries {
		if k == base || strings.HasPrefix(k, base+"?") {
			pc.remove(e)
		}
	}
	pc.sizeChanged()
	pc.mu.Unlock()
}

// Expire makes the stored page for one path (all allow-listed query variants)
// due for a new render, because something it shows has changed. Unlike
// Invalidate it keeps the old page, to serve if that render fails.
func (pc *Cache) Expire(p string) {
	base := http.MethodGet + " " + cleanPath(p)
	due := pc.opt.Now().Add(-pc.opt.TTL)
	pc.mu.Lock()
	defer pc.mu.Unlock()
	for k, e := range pc.entries {
		if (k == base || strings.HasPrefix(k, base+"?")) && e.stored.After(due) {
			// A copy, because a request may be reading the old entry.
			old := *e
			old.stored = due
			old.elem.Value = &old
			pc.entries[k] = &old
		}
	}
}

// Key is the cache key for a request.
func (pc *Cache) Key(r *http.Request) string {
	k := http.MethodGet + " " + cleanPath(r.URL.Path)
	if len(pc.allow) == 0 || r.URL.RawQuery == "" {
		return k
	}
	kept := url.Values{}
	for name, vals := range r.URL.Query() {
		if pc.allow[name] {
			v := append([]string(nil), vals...)
			sort.Strings(v)
			kept[name] = v
		}
	}
	if len(kept) == 0 {
		return k
	}
	return k + "?" + kept.Encode() // Encode sorts by name
}

func cleanPath(p string) string {
	return path.Clean("/" + p)
}

func (pc *Cache) bypass(r *http.Request) bool {
	if r.Header.Get("Authorization") != "" {
		return true
	}
	for _, name := range pc.opt.BypassCookies {
		if ck, err := r.Cookie(name); err == nil && ck.Value != "" {
			return true
		}
	}
	return false
}

func (pc *Cache) observe(r Result) {
	if pc.opt.Observe != nil {
		pc.opt.Observe(r)
	}
}

// sizeChanged must be called with mu held.
func (pc *Cache) sizeChanged() {
	if pc.opt.OnSize != nil {
		pc.opt.OnSize(len(pc.entries), pc.bytes)
	}
}

// remove must be called with mu held.
func (pc *Cache) remove(e *entry) {
	if cur, ok := pc.entries[e.key]; ok && cur == e {
		delete(pc.entries, e.key)
		pc.lru.Remove(e.elem)
		pc.bytes -= e.size()
	}
}

// Handler is the gin middleware for the page routes. Put it in the route's
// chain right before the page handler.
func (pc *Cache) Handler() gin.HandlerFunc {
	return func(c *gin.Context) {
		defer c.Abort() // the page handler runs inside capture, never after us
		r := c.Request
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			c.Next()
			return
		}
		if pc.bypass(r) {
			resp := capture(c)
			pc.observe(Bypass)
			pc.finishUncached(c, resp, Bypass)
			return
		}
		key := pc.Key(r)
		now := pc.opt.Now()

		pc.mu.Lock()
		e := pc.entries[key]
		if e != nil && now.Sub(e.stored) < pc.opt.TTL {
			pc.lru.MoveToFront(e.elem)
			pc.mu.Unlock()
			pc.observe(Hit)
			pc.writeEntry(c, e, Hit)
			return
		}
		if cl, ok := pc.inflight[key]; ok {
			pc.mu.Unlock()
			pc.waiting.Add(1)
			select {
			case <-cl.done:
				pc.waiting.Add(-1)
			case <-r.Context().Done():
				pc.waiting.Add(-1)
				return
			}
			if cl.entry != nil {
				pc.observe(Coalesced)
				pc.writeEntry(c, cl.entry, Coalesced)
				return
			}
			if cl.stale != nil {
				pc.observe(Stale)
				pc.writeEntry(c, cl.stale, Stale)
				return
			}
			if cl.outage != nil {
				pc.observe(Degraded)
				pc.writeCaptured(c, cl.outage, Degraded)
				return
			}
			// The leader's response was not storable for a reason that may
			// differ per request (a 404 or a Set-Cookie, for example): render
			// this request on its own.
			resp := capture(c)
			pc.finishUncached(c, resp, Miss)
			return
		}
		cl := &call{done: make(chan struct{})}
		pc.inflight[key] = cl
		stale := e
		pc.mu.Unlock()
		// Runs once: as soon as there is an entry to serve, before it is written
		// to this client, so a slow reader does not hold up the others.
		release := sync.OnceFunc(func() {
			pc.mu.Lock()
			delete(pc.inflight, key)
			pc.mu.Unlock()
			close(cl.done)
		})
		defer release()

		resp := capture(c)
		degraded := c.GetBool(degradedKey)
		if !degraded && resp.storable() {
			ne := pc.store(key, resp, now)
			cl.entry = ne
			release()
			pc.observe(Miss)
			pc.writeEntry(c, ne, Miss)
			return
		}
		outage := degraded || resp.status >= 500
		if outage && stale != nil && now.Sub(stale.stored) < pc.opt.TTL+pc.opt.MaxStale {
			cl.stale = stale
			release()
			pc.observe(Stale)
			pc.writeEntry(c, stale, Stale)
			return
		}
		if outage && len(resp.header.Values("Set-Cookie")) == 0 {
			// Nothing from an outage may be cached downstream either.
			resp.header.Set("Cache-Control", "no-store")
			cl.outage = resp // published to waiters when cl.done closes
		}
		pc.finishUncached(c, resp, Miss)
	}
}

// finishUncached sends a response that is not stored. A degraded one is
// marked no-store and reported as Degraded.
func (pc *Cache) finishUncached(c *gin.Context, resp *captured, state Result) {
	if c.GetBool(degradedKey) {
		resp.header.Set("Cache-Control", "no-store")
		if state == Miss {
			state = Degraded
		}
	}
	if state != Bypass {
		pc.observe(state)
	}
	pc.writeCaptured(c, resp, state)
}

func (pc *Cache) store(key string, resp *captured, now time.Time) *entry {
	h := http.Header{}
	for _, name := range storedHeaders {
		if v := resp.header.Values(name); len(v) > 0 {
			h[name] = append([]string(nil), v...)
		}
	}
	body := append([]byte(nil), resp.body.Bytes()...)
	sum := sha256.Sum256(body)
	tag := hex.EncodeToString(sum[:8])
	e := &entry{key: key, status: resp.status, header: h, body: body, stored: now,
		etag: `"` + tag + `"`, etagGz: `"` + tag + `-gz"`}
	if len(body) >= pc.opt.MinGzip {
		e.gz = gzipBytes(body)
	}
	pc.mu.Lock()
	defer pc.mu.Unlock()
	if old, ok := pc.entries[key]; ok {
		pc.remove(old)
	}
	if e.size() > pc.opt.MaxBytes {
		pc.sizeChanged()
		return e // served to this request and its waiters, not kept
	}
	e.elem = pc.lru.PushFront(e)
	pc.entries[key] = e
	pc.bytes += e.size()
	for len(pc.entries) > pc.opt.MaxEntries || pc.bytes > pc.opt.MaxBytes {
		pc.remove(pc.lru.Back().Value.(*entry))
	}
	pc.sizeChanged()
	return e
}

func gzipBytes(b []byte) []byte {
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	_, _ = zw.Write(b)
	_ = zw.Close()
	return buf.Bytes()
}

// AcceptsGzip reports whether the request's Accept-Encoding allows gzip.
func AcceptsGzip(r *http.Request) bool {
	star := false
	for _, part := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		fields := strings.Split(part, ";")
		name := strings.ToLower(strings.TrimSpace(fields[0]))
		q := 1.0
		for _, p := range fields[1:] {
			p = strings.TrimSpace(p)
			if strings.HasPrefix(p, "q=") {
				if v, err := strconv.ParseFloat(p[2:], 64); err == nil {
					q = v
				}
			}
		}
		switch name {
		case "gzip", "x-gzip":
			return q > 0
		case "*":
			star = q > 0
		}
	}
	return star
}

func etagMatches(r *http.Request, tags ...string) bool {
	inm := r.Header.Get("If-None-Match")
	if inm == "" {
		return false
	}
	for _, cand := range strings.Split(inm, ",") {
		cand = strings.TrimPrefix(strings.TrimSpace(cand), "W/")
		if cand == "*" {
			return true
		}
		for _, t := range tags {
			if cand == t {
				return true
			}
		}
	}
	return false
}

func (pc *Cache) writeEntry(c *gin.Context, e *entry, state Result) {
	h := c.Writer.Header()
	for k, v := range e.header {
		h[k] = append([]string(nil), v...)
	}
	if state == Stale {
		h.Set("Cache-Control", StaleCacheControl)
	}
	h.Set("Vary", "Accept-Encoding")
	h.Set(HeaderState, string(state))
	body, tag := e.body, e.etag
	if e.gz != nil && AcceptsGzip(c.Request) {
		body, tag = e.gz, e.etagGz
		h.Set("Content-Encoding", "gzip")
	}
	h.Set("ETag", tag)
	if etagMatches(c.Request, e.etag, e.etagGz) {
		h.Del("Content-Encoding")
		h.Del("Content-Type")
		c.Writer.WriteHeader(http.StatusNotModified)
		c.Writer.WriteHeaderNow()
		return
	}
	writeBody(c, e.status, body)
}

func (pc *Cache) writeCaptured(c *gin.Context, resp *captured, state Result) {
	h := c.Writer.Header()
	for k, v := range resp.header {
		h[k] = append([]string(nil), v...)
	}
	h.Set("Vary", "Accept-Encoding")
	h.Set(HeaderState, string(state))
	body := resp.body.Bytes()
	if len(body) >= pc.opt.MinGzip && AcceptsGzip(c.Request) {
		body = gzipBytes(body)
		h.Set("Content-Encoding", "gzip")
	}
	writeBody(c, resp.status, body)
}

func writeBody(c *gin.Context, status int, body []byte) {
	c.Writer.Header().Set("Content-Length", strconv.Itoa(len(body)))
	c.Writer.WriteHeader(status)
	if c.Request.Method == http.MethodHead {
		c.Writer.WriteHeaderNow()
		return
	}
	_, _ = c.Writer.Write(body)
}

// captured is a response rendered into memory.
type captured struct {
	status int
	header http.Header
	body   bytes.Buffer
}

func (r *captured) storable() bool {
	if r.status != http.StatusOK || len(r.header.Values("Set-Cookie")) > 0 {
		return false
	}
	cc := strings.ToLower(strings.Join(r.header.Values("Cache-Control"), ","))
	return !strings.Contains(cc, "no-store") && !strings.Contains(cc, "private")
}

// capture runs the rest of the chain with a buffering writer, so nothing
// reaches the client until the render is complete. The original writer is
// restored even if the handler panics, so the recovery middleware writes its
// 500 to the client.
func capture(c *gin.Context) *captured {
	orig := c.Writer
	bw := &bufWriter{ResponseWriter: orig, resp: &captured{status: http.StatusOK, header: http.Header{}}}
	c.Writer = bw
	defer func() { c.Writer = orig }()
	c.Next()
	return bw.resp
}

// bufWriter is a gin.ResponseWriter that keeps everything in memory.
type bufWriter struct {
	gin.ResponseWriter
	resp    *captured
	written bool
}

func (w *bufWriter) Header() http.Header { return w.resp.header }
func (w *bufWriter) WriteHeader(code int) {
	if code > 0 && !w.written {
		w.resp.status = code
	}
}
func (w *bufWriter) WriteHeaderNow() { w.written = true }
func (w *bufWriter) Write(b []byte) (int, error) {
	w.written = true
	return w.resp.body.Write(b)
}
func (w *bufWriter) WriteString(s string) (int, error) {
	w.written = true
	return w.resp.body.WriteString(s)
}
func (w *bufWriter) Status() int   { return w.resp.status }
func (w *bufWriter) Size() int     { return w.resp.body.Len() }
func (w *bufWriter) Written() bool { return w.written }
func (w *bufWriter) Flush()        {}
