package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"strings"
	"testing"
	"testing/fstest"
)

// The made up answers in testdata/synthetic exist to test the tool. The site
// says "recorded" of what it shows, so none of them may reach the files it
// serves (public/terrain/moments), which are built from raw/ alone
// (TestCommittedFilesAreABuild).

// dataLines are the lines of a file that would be a record if they were true;
// none for a file that holds no record, such as a day without smoke.
func dataLines(t *testing.T, name string, b []byte) []string {
	t.Helper()
	var out []string
	lines := strings.Split(strings.TrimSpace(strings.ReplaceAll(string(b), "\r", "")), "\n")
	switch path.Ext(name) {
	case ".csv", ".tsv": // without the header
		out = lines[1:]
	case ".kml":
		for _, l := range lines {
			if strings.Contains(l, "<Placemark>") {
				out = append(out, l)
			}
		}
	case ".json":
		// one line for all stations; a station's row of air temperatures is a
		// record of its own (snow lies at one depth for days, so that is not)
		out = lines
		var sts []awdbStation
		if err := json.Unmarshal(b, &sts); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		for _, st := range sts {
			for _, d := range st.Data {
				if d.Element.Code == "TOBS" {
					v, _ := json.Marshal(d.Values)
					out = append(out, st.Triplet+" "+string(v))
				}
			}
		}
	}
	for i := range out {
		out[i] = strings.TrimSpace(out[i])
	}
	return out
}

func readAll(t *testing.T, f fs.FS) map[string][]byte {
	t.Helper()
	out := map[string][]byte{}
	err := fs.WalkDir(f, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		out[name], err = fs.ReadFile(f, name)
		return err
	})
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		t.Fatal(err)
	}
	return out
}

// synthetic are the made up files, and what -fetch would save from them.
func synthetic(t *testing.T) map[string][]byte {
	t.Helper()
	srv := httptest.NewServer(&archives{t: t, tar: snodasTar(t, "20240510")})
	defer srv.Close()
	dir := t.TempDir()
	pull(&http.Client{Transport: rewrite{srv.URL}}, dir, 0, io.Discard, io.Discard)
	out := readAll(t, os.DirFS(dir))
	for name, b := range readAll(t, os.DirFS("testdata/synthetic")) {
		if name != "README.md" {
			out[name] = b
		}
	}
	return out
}

// leaks names every made up record among the raw files.
func leaks(t *testing.T, raw fs.FS, made map[string][]byte) []string {
	t.Helper()
	from := map[string]string{}
	for name, b := range made {
		for _, l := range dataLines(t, name, b) {
			from[l] = name
		}
	}
	var out []string
	for name, b := range readAll(t, raw) {
		for m, x := range made {
			// a file without a record is the same whoever wrote it
			if bytes.Equal(b, x) && (path.Ext(m) == ".gz" || len(dataLines(t, m, x)) > 0) {
				out = append(out, fmt.Sprintf("%s is %s", name, m))
			}
		}
		for _, l := range dataLines(t, name, b) {
			if m, ok := from[l]; ok {
				out = append(out, fmt.Sprintf("%s holds a line of %s: %.80s", name, m, l))
			}
		}
	}
	return out
}

func TestNothingSyntheticAmongTheRawFiles(t *testing.T) {
	made := synthetic(t)
	for _, l := range leaks(t, os.DirFS("raw"), made) {
		t.Error(l)
	}

	// the check itself: each kind of made up record is found, alone or among
	// true ones, and what only looks alike is let through
	head, rows, _ := strings.Cut(string(made["asos-BDN.csv"]), "\n")
	row, _, _ := strings.Cut(rows, "\n")
	alike := "BDN,2024-05-10 00:55,61.00,30.20,340.00,9.00,M,10.00,CLR,M,M,M,M,M,M,M,M"
	var sts []awdbStation
	if err := json.Unmarshal(made["snotel-2026.json"], &sts); err != nil {
		t.Fatal(err)
	}
	one, _ := json.Marshal(sts[:1])
	for name, c := range map[string]struct {
		body []byte
		want bool
	}{
		"2024-05-10/asos-BDN.csv":            {[]byte(head + "\r\n" + alike + "\r\n" + row + "\r\n"), true},
		"2024-05-10/asos-RDM.csv":            {[]byte(head + "\n" + alike + "\n"), false},
		"2024-05-10/snodas-20240510.bin.gz":  {made["2024-05-10/snodas-20240510.bin.gz"], true},
		"2024-05-10/snodas-20240511.bin.gz":  {[]byte("another grid"), false},
		"2024-09-10/hms-smoke-20240910.kml":  {made["2024-09-10/hms-smoke-20240910.kml"], true},
		"2024-09-10/hms-smoke-20240909.kml":  {[]byte("<kml><Document>\n</Document></kml>\n"), false},
		"2024-09-10/owrd-14064500.tsv":       {made["2024-09-10/owrd-14064500.tsv"], true},
		"2026-12-20/snotel.json":             {one, true},
		"2024-05-10/snotel.json":             {made["2024-05-10/snotel.json"], true},
		"somewhere/else/under/a/new/name.gz": {made["hms-20240910.kml"], true},
	} {
		if len(c.body) == 0 {
			t.Fatalf("%s: nothing to test with", name)
		}
		got := leaks(t, fstest.MapFS{name: {Data: c.body}}, made)
		if (len(got) > 0) != c.want {
			t.Errorf("%s: found %q", name, got)
		}
	}
}

// No default of the tool points there either; the usage text names them all.
// (opens_linux_test.go watches what the default run really opens.)
func TestDefaultsAreNotTestdata(t *testing.T) {
	var usage bytes.Buffer
	run([]string{"-h"}, io.Discard, &usage, nil, 0)
	for _, want := range []string{`"dev/cmd/moments/raw"`, `"src/weather/fixtures"`, `"public/terrain/moments"`} {
		if !strings.Contains(usage.String(), "(default "+want+")") {
			t.Errorf("no default %s in\n%s", want, usage.String())
		}
	}
	if strings.Contains(usage.String(), "testdata") {
		t.Error(usage.String())
	}
}
