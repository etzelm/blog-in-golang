package upstream

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"
)

// Store persists the last good entry per source key so that a restart or a
// redeploy does not refetch everything, and so that several processes
// sharing the directory see each other's results. Writes are atomic
// (temp file + rename). An empty or unwritable directory degrades to
// memory only; that is logged once and never an error for callers.
type Store struct {
	dir string // "" = memory only
}

// lockTTL: a lock file older than this is from a crashed process.
const lockTTL = 2 * time.Minute

var safeName = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,80}$`)

// CacheDir is the directory of the shared disk store: WEATHER_CACHE_DIR, else
// /config/upstream-cache when /config exists, else "" (memory only).
func CacheDir() string {
	if dir := os.Getenv("WEATHER_CACHE_DIR"); dir != "" {
		return dir
	}
	if fi, err := os.Stat("/config"); err == nil && fi.IsDir() {
		return "/config/upstream-cache"
	}
	return ""
}

// OpenStore returns a store in dir, or a memory-only store when dir is empty
// or not writable by this process.
func OpenStore(dir string) *Store {
	if dir == "" {
		return &Store{}
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		log.WithField("error", err.Error()).Warn("upstream store: memory only")
		return &Store{}
	}
	probe, err := os.CreateTemp(dir, ".probe-*")
	if err != nil {
		log.WithField("error", err.Error()).Warn("upstream store: memory only")
		return &Store{}
	}
	probe.Close()
	os.Remove(probe.Name())
	return &Store{dir: dir}
}

// Persistent reports whether entries survive a restart.
func (s *Store) Persistent() bool { return s.dir != "" }

func (s *Store) paths(name, key string) (meta, body string, err error) {
	if !safeName.MatchString(name) || !safeName.MatchString(key) {
		return "", "", fmt.Errorf("upstream store: unsafe name %q/%q", name, key)
	}
	base := filepath.Join(s.dir, name+"--"+key)
	return base + ".json", base + ".body", nil
}

// storeFormat is the on-disk layout version. An entry with any other value
// (or none) is ignored as if absent: the process starts cold for that key
// and the next good fetch overwrites it.
const storeFormat = 1

var errFormat = errors.New("upstream store: unknown format")

type diskMeta struct {
	Format int `json:"format"`
	Entry
	BodyLen int    `json:"body_len"`
	BodySum string `json:"body_sha256"` // catches a corrupt body of the right length
}

// loggedFormat remembers which files already got the "unknown format" line.
var loggedFormat sync.Map

// Load reads a stored entry.
func (s *Store) Load(name, key string) (*Entry, error) {
	if s.dir == "" {
		return nil, os.ErrNotExist
	}
	mp, bp, err := s.paths(name, key)
	if err != nil {
		return nil, err
	}
	mb, err := os.ReadFile(mp)
	if err != nil {
		return nil, err
	}
	var m diskMeta
	if err := json.Unmarshal(mb, &m); err != nil {
		return nil, err
	}
	if m.Format != storeFormat {
		if _, seen := loggedFormat.LoadOrStore(mp, true); !seen {
			log.WithFields(log.Fields{"file": filepath.Base(mp), "format": m.Format, "want": storeFormat}).Warn("upstream store: unknown format, entry ignored")
		}
		return nil, errFormat
	}
	body, err := os.ReadFile(bp)
	if err != nil {
		return nil, err
	}
	if len(body) != m.BodyLen {
		// Body and meta from different writes: ignore both.
		return nil, errors.New("upstream store: torn entry")
	}
	if sum := sha256.Sum256(body); m.BodySum != hex.EncodeToString(sum[:]) {
		return nil, errors.New("upstream store: body checksum mismatch")
	}
	e := m.Entry
	e.Body = body
	return &e, nil
}

// Newer returns the stored entry if another process saved one that is newer
// than cur.
func (s *Store) Newer(name, key string, cur *Entry) (*Entry, bool) {
	if s.dir == "" {
		return nil, false
	}
	mp, _, err := s.paths(name, key)
	if err != nil {
		return nil, false
	}
	fi, err := os.Stat(mp)
	if err != nil || (cur != nil && !fi.ModTime().After(cur.Fetched)) {
		return nil, false
	}
	e, err := s.Load(name, key)
	if err != nil || (cur != nil && !e.Fetched.After(cur.Fetched)) {
		return nil, false
	}
	return e, true
}

// Save writes an entry atomically: body first, then meta (which carries the
// body length, so a reader never pairs a new meta with an old body).
func (s *Store) Save(name, key string, e *Entry) error {
	if s.dir == "" {
		return nil
	}
	mp, bp, err := s.paths(name, key)
	if err != nil {
		return err
	}
	if err := writeFile(bp, e.Body); err != nil {
		return err
	}
	sum := sha256.Sum256(e.Body)
	mb, err := json.Marshal(diskMeta{Format: storeFormat, Entry: *e, BodyLen: len(e.Body), BodySum: hex.EncodeToString(sum[:])})
	if err != nil {
		return err
	}
	if err := writeFile(mp, mb); err != nil {
		return err
	}
	// Meta mtime is what Newer compares against Fetched.
	return os.Chtimes(mp, e.Fetched, e.Fetched)
}

// writeFile is the seam tests use to inject a full disk.
var writeFile = writeAtomic

func writeAtomic(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		os.Remove(f.Name())
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(f.Name())
		return err
	}
	return os.Rename(f.Name(), path)
}

// Lock takes the cross-process fetch lock for a key. It returns false when
// another live process holds it. Memory-only stores always succeed.
func (s *Store) Lock(name, key string, now time.Time) (func(), bool) {
	if s.dir == "" {
		return func() {}, true
	}
	mp, _, err := s.paths(name, key)
	if err != nil {
		return func() {}, true
	}
	lp := mp + ".lock"
	for i := 0; i < 2; i++ {
		f, err := os.OpenFile(lp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
		if err == nil {
			f.Close()
			return func() { os.Remove(lp) }, true
		}
		if !errors.Is(err, fs.ErrExist) {
			// The lock file cannot be created (read-only or full disk):
			// that says nothing about another process. Fetch anyway; the
			// in-process single flight still holds.
			return func() {}, true
		}
		fi, serr := os.Stat(lp)
		if serr != nil || now.Sub(fi.ModTime()) < lockTTL {
			return nil, false
		}
		os.Remove(lp) // stale lock from a crashed process
	}
	return nil, false
}
