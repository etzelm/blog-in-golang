package main

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

// opened tells how often anything in testdata was opened while f ran, by
// asking the kernel.
func opened(t *testing.T, f func()) int {
	t.Helper()
	fd, err := syscall.InotifyInit1(syscall.IN_NONBLOCK | syscall.IN_CLOEXEC)
	if err != nil {
		t.Skipf("no inotify: %v", err)
	}
	defer syscall.Close(fd)
	var dirs []string
	err = filepath.WalkDir("testdata", func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.IsDir() {
			dirs = append(dirs, p)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range dirs {
		if _, err := syscall.InotifyAddWatch(fd, d, syscall.IN_OPEN); err != nil {
			t.Skipf("no inotify: %v", err)
		}
	}
	f()
	n := 0
	buf := make([]byte, 64<<10)
	for {
		k, err := syscall.Read(fd, buf)
		if k <= 0 || err != nil {
			return n
		}
		n += k
	}
}

// The run that writes the site's files, from the directory and with the
// defaults it is documented with (but for the place it writes to), opens
// nothing in testdata.
func TestDefaultRunOpensNoTestdata(t *testing.T) {
	if opened(t, func() { _, _ = os.ReadFile("testdata/synthetic/README.md") }) == 0 {
		t.Fatal("an opened file is not seen")
	}
	out := t.TempDir()
	n := opened(t, func() {
		t.Chdir("../../..")
		var log, errs bytes.Buffer
		if run([]string{"-out", out}, &log, &errs, nil, 0) != 0 {
			t.Error(errs.String())
		}
	})
	if n != 0 {
		t.Error("the default run opened a file in testdata")
	}
	// and what it wrote is what the site serves
	for name, b := range readAll(t, os.DirFS("public/terrain/moments")) {
		if got, err := os.ReadFile(filepath.Join(out, name)); err != nil || !bytes.Equal(got, b) {
			t.Errorf("%s differs from the served file (%v)", name, err)
		}
	}
}
