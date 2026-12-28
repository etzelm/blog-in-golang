package upstream

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	log "github.com/sirupsen/logrus"
)

// Ranged fetches read parts of one large object with HTTP range requests
// instead of the whole body (see Source.Ranged). The rules of Get still hold:
// the first request is the one Get counts and is conditional; every further
// request is counted against the source's hourly ceiling before it is made
// and is refused once the ceiling is reached; the bytes of all requests
// together stay under MaxBytes; the whole fetch ends within Timeout. Later
// requests carry If-Range, so if the object changes during the fetch the
// server sends the new object whole and every part is read from that copy.
// A server that ignores Range (200 to the first request) costs nothing
// extra: the whole object is kept and parts are cut from it.

// ErrNotModified is returned by Ranger.ReadAt when the first request was
// answered 304. A Ranged function must return it unchanged.
var ErrNotModified = errors.New("upstream: not modified")

// ErrCeiling is returned by Ranger.ReadAt when one more request would pass
// the source's hourly ceiling.
var ErrCeiling = errors.New("upstream: hourly ceiling reached during ranged fetch")

// errChanged: the object changed during the fetch and came whole.
var errChanged = errors.New("upstream: object changed during ranged fetch")

// ErrShort is returned when the server sends fewer bytes than asked for
// inside the object (a truncated answer).
var ErrShort = errors.New("upstream: short range answer")

// Ranger makes the requests of one ranged fetch.
type Ranger struct {
	c       *Client
	ctx     context.Context
	src     *Source
	rawURL  string
	prev    *Entry // conditional first request when not nil
	more    func() error
	reqs    int
	bytes   int64
	whole   []byte // the full object, when the server sent it
	size    int64  // object size from Content-Range, -1 unknown
	etag    string
	lastMod string
	header  http.Header // headers of the first answer (cache lifetime)
	err     error       // the last error ReadAt returned
}

// Requests is the number of requests made so far.
func (r *Ranger) Requests() int { return r.reqs }

// Size is the object size when known (from Content-Range or the whole
// body), else -1.
func (r *Ranger) Size() int64 { return r.size }

// ReadAt returns n bytes at off. Near the end of the object it returns
// fewer: only the bytes that exist. off past the end is an error.
func (r *Ranger) ReadAt(off, n int64) ([]byte, error) {
	b, err := r.readAt(off, n)
	r.err = err
	return b, err
}

func (r *Ranger) readAt(off, n int64) ([]byte, error) {
	if off < 0 || n <= 0 {
		return nil, fmt.Errorf("upstream: bad range %d+%d", off, n)
	}
	if r.whole != nil {
		return cut(r.whole, off, n)
	}
	if r.size >= 0 && off >= r.size {
		return nil, fmt.Errorf("upstream: range at %d past end %d", off, r.size)
	}
	if r.reqs > 0 {
		if err := r.more(); err != nil {
			return nil, err
		}
	}
	r.reqs++
	req, err := http.NewRequestWithContext(withSource(r.ctx, r.src.Name), http.MethodGet, r.rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", r.c.userAgent)
	if r.src.Accept != "" {
		req.Header.Set("Accept", r.src.Accept)
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", off, off+n-1))
	switch {
	case r.reqs == 1 && r.prev != nil:
		if r.prev.ETag != "" {
			req.Header.Set("If-None-Match", r.prev.ETag)
		}
		if r.prev.LastModified != "" {
			req.Header.Set("If-Modified-Since", r.prev.LastModified)
		}
	case r.reqs > 1 && r.etag != "" && !strings.HasPrefix(r.etag, "W/"):
		req.Header.Set("If-Range", r.etag)
	case r.reqs > 1 && r.lastMod != "":
		req.Header.Set("If-Range", r.lastMod)
	}
	resp, err := r.c.http.Do(req)
	if err != nil {
		upstreamCalls.WithLabelValues(r.src.Name, "error").Inc()
		return nil, scrub(err)
	}
	defer resp.Body.Close()
	now := r.c.now()
	if r.reqs == 1 {
		r.header = resp.Header
	}
	switch resp.StatusCode {
	case http.StatusNotModified:
		if r.reqs == 1 && r.prev != nil {
			upstreamCalls.WithLabelValues(r.src.Name, "not_modified").Inc()
			return nil, ErrNotModified
		}
	case http.StatusOK:
		// Range ignored (first request), or the object changed (If-Range on
		// a later one): the whole object. After a change the parts read so
		// far are from the old object, so the fetch starts again on the
		// whole new one (errChanged, see fetchRanged).
		body, err := r.read(resp, r.src.MaxBytes-r.bytes)
		if err != nil {
			return nil, err
		}
		upstreamCalls.WithLabelValues(r.src.Name, "ok").Inc()
		r.whole, r.size = body, int64(len(body))
		r.etag, r.lastMod = resp.Header.Get("ETag"), resp.Header.Get("Last-Modified")
		r.header = resp.Header
		if r.reqs > 1 {
			return nil, errChanged
		}
		return cut(body, off, n)
	case http.StatusPartialContent:
		start, end, size, ok := contentRange(resp.Header.Get("Content-Range"))
		if !ok || start != off || end < start || end-start+1 > n || (size >= 0 && end >= size) {
			upstreamCalls.WithLabelValues(r.src.Name, "invalid").Inc()
			return nil, fmt.Errorf("upstream: Content-Range %q does not match %d+%d", resp.Header.Get("Content-Range"), off, n)
		}
		if r.reqs > 1 && r.size >= 0 && size >= 0 && size != r.size {
			upstreamCalls.WithLabelValues(r.src.Name, "invalid").Inc()
			return nil, errors.New("upstream: object size changed during ranged fetch")
		}
		body, err := r.read(resp, min(end-start+1, r.src.MaxBytes-r.bytes))
		if err != nil {
			return nil, err
		}
		if int64(len(body)) != end-start+1 {
			upstreamCalls.WithLabelValues(r.src.Name, "error").Inc()
			return nil, ErrShort
		}
		upstreamCalls.WithLabelValues(r.src.Name, "ok").Inc()
		if r.reqs == 1 {
			r.etag, r.lastMod = resp.Header.Get("ETag"), resp.Header.Get("Last-Modified")
		}
		r.size = size
		return body, nil
	}
	upstreamCalls.WithLabelValues(r.src.Name, "error").Inc()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	return nil, &statusError{code: resp.StatusCode, retryAfter: retryAfter(resp.Header, now)}
}

// read reads the body, at most limit bytes (the rest of MaxBytes).
func (r *Ranger) read(resp *http.Response, limit int64) ([]byte, error) {
	if limit <= 0 || resp.ContentLength > limit {
		upstreamCalls.WithLabelValues(r.src.Name, "error").Inc()
		return nil, errors.New("upstream: ranged fetch over byte limit")
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		upstreamCalls.WithLabelValues(r.src.Name, "error").Inc()
		return nil, scrub(err)
	}
	if int64(len(body)) > limit {
		upstreamCalls.WithLabelValues(r.src.Name, "error").Inc()
		return nil, errors.New("upstream: ranged fetch over byte limit")
	}
	r.bytes += int64(len(body))
	return body, nil
}

func cut(b []byte, off, n int64) ([]byte, error) {
	if off >= int64(len(b)) {
		return nil, fmt.Errorf("upstream: range at %d past end %d", off, len(b))
	}
	return b[off:min(off+n, int64(len(b)))], nil
}

// contentRange parses "bytes start-end/size" (size may be "*": -1).
func contentRange(v string) (start, end, size int64, ok bool) {
	rest, found := strings.CutPrefix(strings.TrimSpace(v), "bytes ")
	if !found {
		return 0, 0, 0, false
	}
	span, total, found := strings.Cut(rest, "/")
	if !found {
		return 0, 0, 0, false
	}
	a, b, found := strings.Cut(span, "-")
	if !found {
		return 0, 0, 0, false
	}
	var err error
	if start, err = strconv.ParseInt(a, 10, 64); err != nil || start < 0 {
		return 0, 0, 0, false
	}
	if end, err = strconv.ParseInt(b, 10, 64); err != nil || end < start {
		return 0, 0, 0, false
	}
	size = -1
	if total != "*" {
		if size, err = strconv.ParseInt(total, 10, 64); err != nil || size <= end {
			return 0, 0, 0, false
		}
	}
	return start, end, size, true
}

// fetchRanged runs src.Ranged. more counts one further request against the
// hourly ceiling (it fails with ErrCeiling when none is left).
func (c *Client) fetchRanged(ctx context.Context, src *Source, rawURL string, prev *Entry, version string, more func() error) (*Entry, error) {
	ctx, cancel := context.WithTimeout(ctx, src.Timeout)
	defer cancel()
	sameObject := prev != nil && (version == "" || prev.Version == version)
	r := &Ranger{c: c, ctx: ctx, src: src, rawURL: rawURL, more: more, size: -1}
	if sameObject {
		r.prev = prev
	}
	start := c.now()
	stored, err := src.Ranged(r)
	if errors.Is(err, errChanged) && r.whole != nil {
		// once more, on the whole new object only: no further request
		r = &Ranger{c: c, ctx: ctx, src: src, rawURL: rawURL, more: more, whole: r.whole, size: r.size, etag: r.etag, lastMod: r.lastMod, header: r.header, reqs: r.reqs, bytes: r.bytes}
		stored, err = src.Ranged(r)
	}
	now := c.now()
	fields := log.Fields{"source": src.Name, "requests": r.reqs, "bytes": r.bytes, "ms": now.Sub(start).Milliseconds(), "whole": r.whole != nil}
	switch {
	case err == nil:
		log.WithFields(fields).Info("upstream ranged")
	case errors.Is(err, ErrNotModified):
		log.WithFields(fields).Info("upstream ranged not modified")
	default:
		log.WithFields(fields).WithField("error", err.Error()).Warn("upstream ranged")
	}
	if errors.Is(err, ErrNotModified) && r.prev != nil {
		e := *prev
		e.Fetched = now
		e.FreshUntil = freshUntil(src, r.header, now)
		return &e, nil
	}
	if err != nil {
		if err != r.err {
			// not a transport error: the parts did not decode
			upstreamCalls.WithLabelValues(src.Name, "invalid").Inc()
		}
		return nil, err
	}
	e := &Entry{
		Body: stored, Version: version, Fetched: now, Changed: now,
		FreshUntil: freshUntil(src, r.header, now),
		ETag:       r.etag, LastModified: r.lastMod,
	}
	if prev != nil && string(prev.Body) == string(stored) {
		e.Changed = prev.Changed
	}
	return e, nil
}

// moreCalls returns the function a ranged fetch uses to count each request
// after the first against the hourly ceiling.
func (c *Client) moreCalls(src *Source, st *state) func() error {
	return func() error {
		c.mu.Lock()
		defer c.mu.Unlock()
		now := c.now()
		if len(pruneHour(st.calls, now)) >= src.HourlyCeiling {
			upstreamCalls.WithLabelValues(src.Name, "ceiling").Inc()
			return ErrCeiling
		}
		st.calls = append(pruneHour(st.calls, now), now)
		return nil
	}
}
