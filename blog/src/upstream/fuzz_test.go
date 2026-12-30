package upstream

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// FuzzStoreLoad writes arbitrary bytes as the two cache files of one entry
// and loads them. It must never panic; an entry it accepts must be whole:
// right format, body of the declared length and checksum.
func FuzzStoreLoad(f *testing.F) {
	dir := f.TempDir()
	st := OpenStore(dir)
	good := &Entry{Body: []byte(`{"station":"KBDN"}`), Version: "v1", Fetched: time.Unix(1766800000, 0).UTC(), Changed: time.Unix(1766800000, 0).UTC(), FreshUntil: time.Unix(1766800300, 0).UTC(), ETag: `"e1"`}
	if err := st.Save("s", "k", good); err != nil {
		f.Fatal(err)
	}
	meta, _ := os.ReadFile(filepath.Join(dir, "s--k.json"))
	body, _ := os.ReadFile(filepath.Join(dir, "s--k.body"))
	f.Add(meta, body)
	f.Add(meta, body[:len(body)/2])
	f.Add(meta[:len(meta)/2], body)
	f.Add([]byte(`{"format":1,"body_len":2,"body_sha256":"x"}`), []byte("ab"))
	f.Add([]byte(`{"format":99}`), []byte{})
	f.Add([]byte(`{}`), []byte{})
	f.Add([]byte(`null`), []byte(`null`))
	f.Add([]byte{}, []byte{})
	f.Add([]byte(`{"format":1,"fetched":"not a time"}`), []byte("x"))
	f.Fuzz(func(t *testing.T, m, b []byte) {
		if err := os.WriteFile(filepath.Join(dir, "s--k.json"), m, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "s--k.body"), b, 0o600); err != nil {
			t.Fatal(err)
		}
		s := OpenStore(dir)
		e, err := s.Load("s", "k")
		if err != nil {
			if e != nil {
				t.Fatal("entry and error together")
			}
			return
		}
		if string(e.Body) != string(b) {
			t.Fatal("body differs from the file")
		}
		// accepted means it is exactly what Save writes: saving it again
		// must produce a meta that loads to the same entry
		if err := s.Save("s", "k2", e); err != nil {
			t.Fatalf("save of an accepted entry: %v", err)
		}
		e2, err := s.Load("s", "k2")
		if err != nil || string(e2.Body) != string(e.Body) || !e2.Fetched.Equal(e.Fetched) {
			t.Fatalf("accepted entry does not round trip: %v", err)
		}
		s.Newer("s", "k", nil)
	})
}

// FuzzHeaderParsers: Cache-Control, Expires and Retry-After from upstream
// are untrusted text. Results stay inside the documented bounds.
func FuzzHeaderParsers(f *testing.F) {
	f.Add("public, max-age=206, s-maxage=300", "Sun, 27 Dec 2026 01:11:04 GMT", "120")
	f.Add("no-store", "", "")
	f.Add("max-age=-1, s-maxage=1e999", "0", "-1")
	f.Add("max-age=99999999999999999999", "Thu, 01 Jan 1970 00:00:00 GMT", "99999999999999999999")
	f.Add("s-maxage=NaN, max-age=Inf", "x", "Sun, 27 Dec 2026 02:11:04 GMT")
	f.Add(",,,=,=", "\x00", "\xff")
	src := &Source{MinInterval: 5 * time.Minute}
	now := time.Date(2026, 12, 27, 1, 0, 0, 0, time.UTC)
	f.Fuzz(func(t *testing.T, cc, expires, ra string) {
		h := http.Header{"Cache-Control": {cc}, "Expires": {expires}, "Retry-After": {ra}}
		if d := retryAfter(h, now); d < 0 || d > retryAfterMax {
			t.Fatalf("Retry-After %q -> %s", ra, d)
		}
		fu := freshUntil(src, h, now)
		if fu.Before(now.Add(src.MinInterval)) || fu.After(now.Add(providerTTLMax)) {
			t.Fatalf("freshUntil %s for Cache-Control %q Expires %q", fu.Sub(now), cc, expires)
		}
	})
}
