package upstream

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// Tests of ranged fetches (ranged.go and the hook in GetVersion). The stub
// serves a fixed object with http.ServeContent, so Range, If-Range and
// If-None-Match are answered the way a real file server does.

var rangedObjMod = time.Date(2026, 12, 26, 14, 0, 0, 0, time.UTC)

// patternObj is an object whose bytes tell where they come from.
func patternObj(n int, salt int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte(i*7 + i/256 + salt)
	}
	return b
}

// objServer serves obj with ServeContent and logs the headers of every request.
type objServer struct {
	mu   sync.Mutex
	obj  []byte
	etag string
	mod  time.Time
	log  []http.Header
}

func newObjServer(etag string) *objServer {
	return &objServer{obj: patternObj(10000, 0), etag: etag, mod: rangedObjMod}
}

func (o *objServer) set(obj []byte, etag string) {
	o.mu.Lock()
	o.obj, o.etag = obj, etag
	o.mu.Unlock()
}

func (o *objServer) requests() []http.Header {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]http.Header{}, o.log...)
}

func (o *objServer) handler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		o.mu.Lock()
		obj, etag, mod := o.obj, o.etag, o.mod
		o.log = append(o.log, r.Header.Clone())
		o.mu.Unlock()
		if etag != "" {
			w.Header().Set("ETag", etag)
		}
		http.ServeContent(w, r, "", mod, bytes.NewReader(obj))
	}
}

// readParts is a Ranged function: it reads the parts and joins them.
func readParts(parts ...[2]int64) func(*Ranger) ([]byte, error) {
	return func(r *Ranger) ([]byte, error) {
		var out []byte
		for _, p := range parts {
			b, err := r.ReadAt(p[0], p[1])
			if err != nil {
				return nil, err
			}
			out = append(out, b...)
		}
		return out, nil
	}
}

func joinParts(obj []byte, parts ...[2]int64) []byte {
	var out []byte
	for _, p := range parts {
		out = append(out, obj[p[0]:min(p[0]+p[1], int64(len(obj)))]...)
	}
	return out
}

// rangedRun keeps the ranger of the last fetch and the error of its last
// ReadAt for the test.
type rangedRun struct {
	mu   sync.Mutex
	r    *Ranger
	last error
}

func (rr *rangedRun) get() (*Ranger, error) {
	rr.mu.Lock()
	defer rr.mu.Unlock()
	return rr.r, rr.last
}

func rangedSource(host, name string, fn func(*Ranger) ([]byte, error)) (*Source, *rangedRun) {
	rr := &rangedRun{}
	src := uniqueSource(host, name)
	src.MaxBytes = 1 << 14
	src.Ranged = func(r *Ranger) ([]byte, error) {
		b, err := fn(r)
		rr.mu.Lock()
		rr.r, rr.last = r, err
		rr.mu.Unlock()
		return b, err
	}
	return src, rr
}

// clientAt is a test client on a given clock (a restart shares the clock).
func clientAt(dir string, ck *clock) *Client {
	c := NewClient("(test.example, contact@test.example)", dir)
	c.now = ck.now
	c.jitter = func() float64 { return 0.5 }
	c.allowHTTP = true
	return c
}

func callsMetric(t *testing.T, source, result string) float64 {
	t.Helper()
	return counter(t, "blog_upstream_calls_total", map[string]string{"source": source, "result": result})
}

func TestRangedWalkCostsOneRequestPerPart(t *testing.T) {
	o := newObjServer(`"v1"`)
	s := newStub(t, o.handler())
	c, _ := testClient(t, "")
	parts := [][2]int64{{0, 100}, {4000, 200}, {9000, 500}}
	src, rr := rangedSource(s.host(), "rg-walk", readParts(parts...))
	res, err := c.Get(ctx, src, "k", s.srv.URL+"/obj")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(res.Body, joinParts(o.obj, parts...)) {
		t.Fatal("stored body is not the three parts")
	}
	if n := s.calls.Load(); n != 3 {
		t.Fatalf("calls = %d, want 3", n)
	}
	reqs := o.requests()
	for i, want := range []string{"bytes=0-99", "bytes=4000-4199", "bytes=9000-9499"} {
		if got := reqs[i].Get("Range"); got != want {
			t.Errorf("request %d Range = %q, want %q", i, got, want)
		}
	}
	r, _ := rr.get()
	if r.Requests() != 3 || r.bytes != 800 || r.Size() != 10000 {
		t.Fatalf("requests %d bytes %d size %d", r.Requests(), r.bytes, r.Size())
	}
	if res.ETag != `"v1"` || res.LastModified == "" {
		t.Fatalf("validators not stored: %q %q", res.ETag, res.LastModified)
	}
	if got := callsMetric(t, "rg-walk", "ok"); got != 3 {
		t.Fatalf("ok metric = %v, want 3", got)
	}
}

func TestRangedFirstRequestConditionalAnd304ReusesEntry(t *testing.T) {
	o := newObjServer(`"v1"`)
	s := newStub(t, o.handler())
	c, ck := testClient(t, "")
	src, _ := rangedSource(s.host(), "rg-cond", readParts([2]int64{0, 100}, [2]int64{500, 100}))
	r1, err := c.Get(ctx, src, "k", s.srv.URL+"/obj")
	if err != nil {
		t.Fatal(err)
	}
	ck.add(10 * time.Minute)
	r2, err := c.Get(ctx, src, "k", s.srv.URL+"/obj")
	if err != nil {
		t.Fatal(err)
	}
	reqs := o.requests()
	if len(reqs) != 3 {
		t.Fatalf("requests = %d, want 2 + 1 conditional", len(reqs))
	}
	if reqs[0].Get("If-None-Match") != "" || reqs[0].Get("If-Range") != "" {
		t.Errorf("very first request carries validators: %v", reqs[0])
	}
	if reqs[1].Get("If-Range") != `"v1"` || reqs[1].Get("If-None-Match") != "" {
		t.Errorf("second request: If-Range %q If-None-Match %q", reqs[1].Get("If-Range"), reqs[1].Get("If-None-Match"))
	}
	if reqs[2].Get("If-None-Match") != `"v1"` || reqs[2].Get("If-Modified-Since") != rangedObjMod.Format(http.TimeFormat) || reqs[2].Get("If-Range") != "" {
		t.Errorf("conditional request headers: %v", reqs[2])
	}
	if !bytes.Equal(r1.Body, r2.Body) {
		t.Fatal("304 did not reuse the stored body")
	}
	if !r2.Fetched.Equal(ck.now()) || !r2.Changed.Equal(r1.Changed) || r2.Stale {
		t.Fatalf("fetched %v changed %v stale %v", r2.Fetched, r2.Changed, r2.Stale)
	}
	if !r2.FreshUntil.After(ck.now()) {
		t.Fatalf("FreshUntil %v not after now", r2.FreshUntil)
	}
	if got := callsMetric(t, "rg-cond", "not_modified"); got != 1 {
		t.Fatalf("not_modified metric = %v", got)
	}
}

func TestRangedIfRangeValidator(t *testing.T) {
	lm := rangedObjMod.Format(http.TimeFormat)
	for _, tc := range []struct{ name, etag, want string }{
		{"strong", `"v1"`, `"v1"`},
		{"weak", `W/"v1"`, lm},
	} {
		t.Run(tc.name, func(t *testing.T) {
			o := newObjServer(tc.etag)
			s := newStub(t, o.handler())
			c, _ := testClient(t, "")
			src, _ := rangedSource(s.host(), "rg-ifrange-"+tc.name, readParts([2]int64{0, 10}, [2]int64{100, 10}, [2]int64{200, 10}))
			if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); err != nil {
				t.Fatal(err)
			}
			reqs := o.requests()
			if len(reqs) != 3 {
				t.Fatalf("requests = %d, want 3 (a 200 would mean the validator did not match)", len(reqs))
			}
			if reqs[0].Get("If-Range") != "" {
				t.Errorf("first request has If-Range")
			}
			for i := 1; i < 3; i++ {
				if got := reqs[i].Get("If-Range"); got != tc.want {
					t.Errorf("request %d If-Range = %q, want %q", i, got, tc.want)
				}
			}
		})
	}
	t.Run("no validators at all", func(t *testing.T) {
		o := newObjServer("")
		o.mod = time.Time{}
		s := newStub(t, o.handler())
		c, _ := testClient(t, "")
		src, _ := rangedSource(s.host(), "rg-ifrange-no", readParts([2]int64{0, 10}, [2]int64{100, 10}))
		if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); err != nil {
			t.Fatal(err)
		}
		if got := o.requests()[1].Get("If-Range"); got != "" {
			t.Fatalf("If-Range = %q without a validator", got)
		}
	})
	t.Run("last modified only", func(t *testing.T) {
		o := newObjServer("")
		s := newStub(t, o.handler())
		c, _ := testClient(t, "")
		src, _ := rangedSource(s.host(), "rg-ifrange-lm", readParts([2]int64{0, 10}, [2]int64{100, 10}))
		if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); err != nil {
			t.Fatal(err)
		}
		if got := o.requests()[1].Get("If-Range"); got != lm {
			t.Fatalf("If-Range = %q, want %q", got, lm)
		}
	})
}

func TestRangedNewVersionIsNotConditional(t *testing.T) {
	o := newObjServer(`"v1"`)
	s := newStub(t, o.handler())
	c, ck := testClient(t, "")
	src, _ := rangedSource(s.host(), "rg-version", readParts([2]int64{0, 10}))
	if _, err := c.GetVersion(ctx, src, "k", s.srv.URL+"/a", "20261226"); err != nil {
		t.Fatal(err)
	}
	ck.add(10 * time.Minute)
	if _, err := c.GetVersion(ctx, src, "k", s.srv.URL+"/b", "20261227"); err != nil {
		t.Fatal(err)
	}
	reqs := o.requests()
	if len(reqs) != 2 {
		t.Fatalf("requests = %d", len(reqs))
	}
	if reqs[1].Get("If-None-Match") != "" || reqs[1].Get("If-Modified-Since") != "" {
		t.Fatalf("a new day must not be conditional on the old day: %v", reqs[1])
	}
}

func TestRangedIgnoredRangeCostsOneRequest(t *testing.T) {
	obj := patternObj(10000, 3)
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", `"whole"`)
		w.Write(obj) // Range ignored
	})
	c, _ := testClient(t, "")
	parts := [][2]int64{{0, 100}, {4000, 200}, {9000, 500}, {9900, 400}}
	src, rr := rangedSource(s.host(), "rg-ignored", readParts(parts...))
	src.MaxBytes = 20000
	res, err := c.Get(ctx, src, "k", s.srv.URL+"/obj")
	if err != nil {
		t.Fatal(err)
	}
	if n := s.calls.Load(); n != 1 {
		t.Fatalf("calls = %d, want exactly 1", n)
	}
	if !bytes.Equal(res.Body, joinParts(obj, parts...)) {
		t.Fatal("parts were not cut from the whole object")
	}
	r, _ := rr.get()
	if r.Requests() != 1 || r.Size() != 10000 {
		t.Fatalf("requests %d size %d", r.Requests(), r.Size())
	}
	if res.ETag != `"whole"` {
		t.Fatalf("etag %q", res.ETag)
	}
	// a part wholly past the end is an error, not an empty answer
	if _, err := r.ReadAt(10000, 10); err == nil {
		t.Fatal("read past the end of the whole object succeeded")
	}
}

func TestRangedIgnoredRangeOverMaxBytes(t *testing.T) {
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) { w.Write(patternObj(10000, 0)) })
	c, _ := testClient(t, "")
	src, _ := rangedSource(s.host(), "rg-ignored-big", readParts([2]int64{0, 100}))
	src.MaxBytes = 5000
	if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if n := s.calls.Load(); n != 1 {
		t.Fatalf("calls = %d", n)
	}
}

// The object changes between the first and the second request. The server
// answers the If-Range request with the new object whole. Whatever the
// outcome, the stored result must come from one object only.
func TestRangedObjectChangesMidFetch(t *testing.T) {
	v1, v2 := patternObj(10000, 0), patternObj(10000, 91)
	o := newObjServer(`"v1"`)
	o.obj = v1
	var n int
	var mu sync.Mutex
	inner := o.handler()
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		inner(w, r)
		mu.Lock()
		n++
		if n == 1 {
			o.set(v2, `"v2"`)
		}
		mu.Unlock()
	})
	c, _ := testClient(t, "")
	parts := [][2]int64{{0, 100}, {4000, 100}, {9000, 100}}
	src, rr := rangedSource(s.host(), "rg-change", readParts(parts...))
	res, err := c.Get(ctx, src, "k", s.srv.URL+"/obj")
	if err != nil {
		// refusing the fetch is consistent too
		if !errors.Is(err, ErrUnavailable) {
			t.Fatalf("err = %v", err)
		}
		return
	}
	r, _ := rr.get()
	if r.Requests() != 2 {
		t.Fatalf("requests = %d, want 2 (a 200 on the second ends the requests)", r.Requests())
	}
	all1, all2 := joinParts(v1, parts...), joinParts(v2, parts...)
	switch {
	case bytes.Equal(res.Body, all2) && res.ETag == `"v2"`:
	case bytes.Equal(res.Body, all1) && res.ETag == `"v1"`:
	default:
		t.Fatalf("stored body mixes two objects (etag %q)", res.ETag)
	}
}

func TestRangedContentRangeMismatchIsInvalid(t *testing.T) {
	for _, tc := range []struct {
		name, header string
		bodyLen      int
	}{
		{"wrong start", "bytes 1-100/10000", 100},
		{"answer longer than asked", "bytes 0-199/10000", 200},
		{"no header", "", 100},
		{"size not above end", "bytes 0-99/50", 100},
		{"star start", "bytes */10000", 100},
		{"other unit", "items 0-99/10000", 100},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
				if tc.header != "" {
					w.Header().Set("Content-Range", tc.header)
				}
				w.WriteHeader(http.StatusPartialContent)
				w.Write(patternObj(tc.bodyLen, 0))
			})
			c, ck := testClient(t, t.TempDir())
			name := "rg-cr-" + strings.ReplaceAll(tc.name, " ", "-")
			src, rr := rangedSource(s.host(), name, readParts([2]int64{0, 100}))
			if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); !errors.Is(err, ErrUnavailable) {
				t.Fatalf("err = %v", err)
			}
			if got := callsMetric(t, name, "invalid"); got != 1 {
				t.Fatalf("invalid metric = %v, want 1", got)
			}
			if got := callsMetric(t, name, "ok"); got != 0 {
				t.Fatalf("ok metric = %v, want 0", got)
			}
			if _, last := rr.get(); last == nil || !strings.Contains(last.Error(), "Content-Range") {
				t.Fatalf("error = %v", last)
			}
			c2 := clientAt(c.store.dir, ck)
			if _, err := c2.Get(CacheOnly(ctx), src, "k", s.srv.URL+"/obj"); !errors.Is(err, ErrUnavailable) {
				t.Fatalf("a rejected answer was stored: %v", err)
			}
		})
	}
}

func TestRangedObjectSizeChangeIsInvalid(t *testing.T) {
	a, b := patternObj(10000, 0), patternObj(9000, 0)
	var n int
	var mu sync.Mutex
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		n++
		obj := a
		if n > 1 {
			obj = b // same validator, other size
		}
		mu.Unlock()
		w.Header().Set("ETag", `"same"`)
		http.ServeContent(w, r, "", rangedObjMod, bytes.NewReader(obj))
	})
	c, _ := testClient(t, "")
	src, _ := rangedSource(s.host(), "rg-size", readParts([2]int64{0, 100}, [2]int64{500, 100}))
	if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if got := callsMetric(t, "rg-size", "invalid"); got != 1 {
		t.Fatalf("invalid metric = %v", got)
	}
}

func TestRangedShortBodyIsErrShort(t *testing.T) {
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Range", "bytes 0-99/10000")
		w.WriteHeader(http.StatusPartialContent)
		w.Write(patternObj(50, 0)) // a clean HTTP answer that holds half the bytes
	})
	c, _ := testClient(t, "")
	src, rr := rangedSource(s.host(), "rg-short", readParts([2]int64{0, 100}))
	if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if _, last := rr.get(); !errors.Is(last, ErrShort) {
		t.Fatalf("ReadAt error = %v, want ErrShort", last)
	}
	if got := callsMetric(t, "rg-short", "error"); got != 1 {
		t.Fatalf("error metric = %v", got)
	}
	if got := callsMetric(t, "rg-short", "invalid"); got != 0 {
		t.Fatalf("a transport style failure was counted invalid: %v", got)
	}
}

func TestRangedCeilingRefusesLaterRequests(t *testing.T) {
	o := newObjServer(`"v1"`)
	s := newStub(t, o.handler())
	dir := t.TempDir()
	c, ck := testClient(t, dir)
	five := readParts([2]int64{0, 10}, [2]int64{100, 10}, [2]int64{200, 10}, [2]int64{300, 10}, [2]int64{400, 10})
	src, rr := rangedSource(s.host(), "rg-ceiling", five)
	src.HourlyCeiling = 3
	if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if n := s.calls.Load(); n != 3 {
		t.Fatalf("calls = %d, want 3 (the ceiling)", n)
	}
	if _, last := rr.get(); !errors.Is(last, ErrCeiling) {
		t.Fatalf("error = %v, want ErrCeiling", last)
	}
	if got := callsMetric(t, "rg-ceiling", "ceiling"); got != 1 {
		t.Fatalf("ceiling metric = %v", got)
	}
	c2 := clientAt(dir, ck)
	if _, err := c2.Get(CacheOnly(ctx), src, "k", s.srv.URL+"/obj"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("a refused fetch stored something: %v", err)
	}
}

func TestRangedCeilingKeepsPreviousEntry(t *testing.T) {
	o := newObjServer(`"v1"`)
	s := newStub(t, o.handler())
	dir := t.TempDir()
	c, ck := testClient(t, dir)
	var mu sync.Mutex
	reads := 2
	src, _ := rangedSource(s.host(), "rg-ceiling-keep", func(r *Ranger) ([]byte, error) {
		mu.Lock()
		n := reads
		mu.Unlock()
		var parts [][2]int64
		for i := 0; i < n; i++ {
			parts = append(parts, [2]int64{int64(i * 100), 10})
		}
		return readParts(parts...)(r)
	})
	src.HourlyCeiling = 3
	first, err := c.Get(ctx, src, "k", s.srv.URL+"/obj")
	if err != nil {
		t.Fatal(err)
	}
	// 2 of the 3 calls of the hour are used. A new fetch of 5 reads needs more.
	mu.Lock()
	reads = 5
	mu.Unlock()
	o.set(patternObj(10000, 5), `"v2"`)
	ck.add(10 * time.Minute)
	before := s.calls.Load()
	res, err := c.Get(ctx, src, "k", s.srv.URL+"/obj")
	if err != nil {
		t.Fatalf("previous entry must still be served: %v", err)
	}
	if !bytes.Equal(res.Body, first.Body) || !res.Stale {
		t.Fatalf("served %d bytes stale=%v, want the previous entry marked stale", len(res.Body), res.Stale)
	}
	// the first request fills the ceiling, the second is refused before it is made
	if got := s.calls.Load() - before; got != 1 {
		t.Fatalf("requests in the refused fetch = %d, want 1", got)
	}
	c2 := clientAt(dir, ck)
	r2, err := c2.Get(CacheOnly(ctx), src, "k", s.srv.URL+"/obj")
	if err != nil || !bytes.Equal(r2.Body, first.Body) {
		t.Fatalf("disk entry changed: %v", err)
	}
}

func TestRangedMaxBytesAcrossRanges(t *testing.T) {
	three := [][2]int64{{0, 100}, {1000, 100}, {2000, 100}}
	for _, tc := range []struct {
		name  string
		max   int64
		parts [][2]int64
		fail  bool
		calls int32
	}{
		{"exactly at the limit", 300, three, false, 3},
		{"third range goes over", 250, three, true, 3},
		{"one range over", 50, three[:1], true, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			o := newObjServer(`"v1"`)
			s := newStub(t, o.handler())
			c, _ := testClient(t, "")
			src, rr := rangedSource(s.host(), "rg-max-"+strings.ReplaceAll(tc.name, " ", "-"), readParts(tc.parts...))
			src.MaxBytes = tc.max
			res, err := c.Get(ctx, src, "k", s.srv.URL+"/obj")
			if tc.fail {
				if !errors.Is(err, ErrUnavailable) {
					t.Fatalf("err = %v", err)
				}
				if _, last := rr.get(); last == nil || !strings.Contains(last.Error(), "byte limit") {
					t.Fatalf("error = %v", last)
				}
			} else if err != nil || int64(len(res.Body)) != 300 {
				t.Fatalf("err %v body %d", err, len(res.Body))
			}
			if n := s.calls.Load(); n != tc.calls {
				t.Fatalf("calls = %d, want %d", n, tc.calls)
			}
		})
	}
}

func TestRangedTimeoutEndsTheFetch(t *testing.T) {
	o := newObjServer(`"v1"`)
	stop := make(chan struct{})
	inner := o.handler()
	var mu sync.Mutex
	n := 0
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		n++
		k := n
		mu.Unlock()
		if k == 2 {
			select {
			case <-r.Context().Done():
			case <-stop:
			}
			return
		}
		inner(w, r)
	})
	t.Cleanup(func() { close(stop) })
	c, _ := testClient(t, "")
	src, rr := rangedSource(s.host(), "rg-timeout", readParts([2]int64{0, 10}, [2]int64{100, 10}, [2]int64{200, 10}))
	src.Timeout = 200 * time.Millisecond
	start := time.Now()
	_, err := c.Get(ctx, src, "k", s.srv.URL+"/obj")
	if el := time.Since(start); el > 3*time.Second {
		t.Fatalf("fetch took %s with a 200 ms timeout", el)
	}
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if _, last := rr.get(); !errors.Is(last, context.DeadlineExceeded) {
		t.Fatalf("ReadAt error = %v, want a deadline", last)
	}
	if got := s.calls.Load(); got != 2 {
		t.Fatalf("calls = %d, want 2", got)
	}
}

func TestRangedNotFoundBacksOff(t *testing.T) {
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) })
	c, ck := testClient(t, "")
	src, _ := rangedSource(s.host(), "rg-404", readParts([2]int64{0, 10}, [2]int64{100, 10}))
	if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
	for i := 0; i < 15; i++ { // 225 s: past the first backoff, inside MinInterval (5 min)
		ck.add(15 * time.Second)
		c.Get(ctx, src, "k", s.srv.URL+"/obj")
	}
	if n := s.calls.Load(); n != 1 {
		t.Fatalf("calls inside MinInterval = %d, want 1", n)
	}
	ck.add(2 * time.Minute)
	c.Get(ctx, src, "k", s.srv.URL+"/obj")
	if n := s.calls.Load(); n != 2 {
		t.Fatalf("calls after MinInterval = %d, want 2", n)
	}
	if got := counter(t, "blog_upstream_errors_total", map[string]string{"source": "rg-404"}); got != 2 {
		t.Fatalf("errors metric = %v", got)
	}
}

func TestRangedDecodeErrorIsInvalid(t *testing.T) {
	o := newObjServer(`"v1"`)
	s := newStub(t, o.handler())
	dir := t.TempDir()
	c, ck := testClient(t, dir)
	src, _ := rangedSource(s.host(), "rg-decode", func(r *Ranger) ([]byte, error) {
		if _, err := r.ReadAt(0, 100); err != nil {
			return nil, err
		}
		return nil, errors.New("not the member we need")
	})
	if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if got := callsMetric(t, "rg-decode", "invalid"); got != 1 {
		t.Fatalf("invalid metric = %v", got)
	}
	c2 := clientAt(dir, ck)
	if _, err := c2.Get(CacheOnly(ctx), src, "k", s.srv.URL+"/obj"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("a result that did not decode was stored: %v", err)
	}
}

func TestRangedRestartFromDiskMakesNoCalls(t *testing.T) {
	o := newObjServer(`"v1"`)
	s := newStub(t, o.handler())
	dir := t.TempDir()
	c, ck := testClient(t, dir)
	src, _ := rangedSource(s.host(), "rg-restart", readParts([2]int64{0, 100}, [2]int64{500, 100}))
	first, err := c.GetVersion(ctx, src, "k", s.srv.URL+"/obj", "20261226")
	if err != nil {
		t.Fatal(err)
	}
	calls := s.calls.Load()
	c2 := clientAt(dir, ck) // a new process: fresh memory, same disk
	res, err := c2.GetVersion(ctx, src, "k", s.srv.URL+"/obj", "20261226")
	if err != nil || !bytes.Equal(res.Body, first.Body) {
		t.Fatalf("restart: %v", err)
	}
	// the same day is immutable: even a day later nothing is asked again
	ck.add(24 * time.Hour)
	c3 := clientAt(dir, ck)
	if _, err := c3.GetVersion(ctx, src, "k", s.srv.URL+"/obj", "20261226"); err != nil {
		t.Fatal(err)
	}
	if got := s.calls.Load(); got != calls {
		t.Fatalf("calls after restarts = %d, want %d", got, calls)
	}
}

func TestRangedNoDemandNoCalls(t *testing.T) {
	o := newObjServer(`"v1"`)
	s := newStub(t, o.handler())
	_, ck := testClient(t, t.TempDir())
	ck.add(48 * time.Hour)
	time.Sleep(50 * time.Millisecond)
	if n := s.calls.Load(); n != 0 {
		t.Fatalf("calls without demand = %d", n)
	}
}

func TestRangedParallelFirstGetsMakeOneFetch(t *testing.T) {
	o := newObjServer(`"v1"`)
	release := make(chan struct{})
	inner := o.handler()
	var once sync.Once
	s := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		once.Do(func() { <-release })
		inner(w, r)
	})
	c, _ := testClient(t, "")
	parts := [][2]int64{{0, 100}, {500, 100}, {900, 100}}
	src, _ := rangedSource(s.host(), "rg-parallel", readParts(parts...))
	var wg sync.WaitGroup
	errs := make(chan error, 64)
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := c.Get(ctx, src, "k", s.srv.URL+"/obj")
			if err == nil && !bytes.Equal(res.Body, joinParts(o.obj, parts...)) {
				err = errors.New("wrong body")
			}
			errs <- err
		}()
	}
	deadline := time.Now().Add(5 * time.Second)
	for s.calls.Load() < 1 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	time.Sleep(50 * time.Millisecond) // let the other 63 reach the wait
	close(release)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if n := s.calls.Load(); n != 3 {
		t.Fatalf("calls = %d, want one fetch of 3 requests", n)
	}
}

func TestRangerReadAtBounds(t *testing.T) {
	o := newObjServer(`"v1"`)
	s := newStub(t, o.handler())
	c, _ := testClient(t, "")
	var tail []byte
	var errTail, errPast, errZero, errNeg error
	var reqsAfterTail, reqsAfterBad int
	src, rr := rangedSource(s.host(), "rg-bounds", func(r *Ranger) ([]byte, error) {
		tail, errTail = r.ReadAt(9990, 100) // asks past the end: gets what exists
		reqsAfterTail = r.Requests()
		_, errPast = r.ReadAt(10000, 5)
		_, errZero = r.ReadAt(0, 0)
		_, errNeg = r.ReadAt(-1, 5)
		reqsAfterBad = r.Requests()
		return []byte{1}, nil
	})
	if _, err := c.Get(ctx, src, "k", s.srv.URL+"/obj"); err != nil {
		t.Fatal(err)
	}
	if errTail != nil || !bytes.Equal(tail, o.obj[9990:]) {
		t.Fatalf("tail read: %v %d bytes", errTail, len(tail))
	}
	if errPast == nil || errZero == nil || errNeg == nil {
		t.Fatalf("bad ranges accepted: %v %v %v", errPast, errZero, errNeg)
	}
	if reqsAfterBad != reqsAfterTail {
		t.Fatalf("bad ranges cost requests: %d -> %d", reqsAfterTail, reqsAfterBad)
	}
	if r, _ := rr.get(); r.Size() != 10000 {
		t.Fatalf("size = %d", r.Size())
	}
}

func TestContentRange(t *testing.T) {
	for _, tc := range []struct {
		in         string
		start, end int64
		size       int64
		ok         bool
	}{
		{"bytes 0-99/1000", 0, 99, 1000, true},
		{"bytes 5-5/6", 5, 5, 6, true},
		{"bytes 0-9/*", 0, 9, -1, true},
		{" bytes 10-19/20 ", 10, 19, 20, true},
		{"", 0, 0, 0, false},
		{"bytes", 0, 0, 0, false},
		{"items 0-9/10", 0, 0, 0, false},
		{"bytes 0-9", 0, 0, 0, false},
		{"bytes 0/10", 0, 0, 0, false},
		{"bytes a-9/10", 0, 0, 0, false},
		{"bytes -1-9/10", 0, 0, 0, false},
		{"bytes 9-0/10", 0, 0, 0, false},
		{"bytes 0-10/10", 0, 0, 0, false},
		{"bytes 0-9/9", 0, 0, 0, false},
		{"bytes 0-9/abc", 0, 0, 0, false},
		{"bytes */10", 0, 0, 0, false},
		{"bytes 0-99999999999999999999/*", 0, 0, 0, false},
	} {
		start, end, size, ok := contentRange(tc.in)
		if ok != tc.ok || (ok && (start != tc.start || end != tc.end || size != tc.size)) {
			t.Errorf("contentRange(%q) = %d %d %d %v, want %d %d %d %v", tc.in, start, end, size, ok, tc.start, tc.end, tc.size, tc.ok)
		}
	}
}
