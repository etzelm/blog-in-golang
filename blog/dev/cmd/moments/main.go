// Command moments writes the recorded days of the terrain scene's time
// control: what was really measured over Bend, hour by hour, as the snapshots
// the browser already reads (public/terrain/moments/). Rules and sources: the
// section "Recorded days" of src/weather/DATA-SOURCES.md. From the blog
// directory:
//
//	go run ./dev/cmd/moments -fetch dev/cmd/moments/raw && go run ./dev/cmd/moments
//
// -fetch reads the public archives once (a file already there is not asked
// for again) and keeps only the hours and stations needed. Without it nothing
// is read from the network, and what has no raw file is listed as unknown.
package main

import (
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr, client(), 2*time.Second))
}

// client gives up early on a host that does not answer, not on a long file.
func client() *http.Client {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.DialContext = (&net.Dialer{Timeout: 20 * time.Second}).DialContext
	return &http.Client{Timeout: 5 * time.Minute, Transport: t}
}

func run(args []string, stdout, stderr io.Writer, c *http.Client, pause time.Duration) int {
	fl := flag.NewFlagSet("moments", flag.ContinueOnError)
	fl.SetOutput(stderr)
	to := fl.String("fetch", "", "read the archives once into this directory")
	raw := fl.String("raw", "dev/cmd/moments/raw", "directory with the saved archive files")
	rec := fl.String("fixtures", "src/weather/fixtures", "directory with the recorded files the site already has")
	out := fl.String("out", "public/terrain/moments", "output directory")
	if err := fl.Parse(args); err != nil {
		return 2
	}
	if *to != "" {
		// a missing file only leaves its hours unknown, so this never fails
		pull(c, *to, pause, stdout, stderr)
		return 0
	}
	files, err := build(os.DirFS(*rec), os.DirFS(*raw))
	if err == nil {
		err = write(*out, files, stdout)
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}

// outFile is one file of the output.
type outFile struct {
	name string
	body []byte
}

// build makes every output file. Pure: the same inputs give the same bytes.
func build(rec, raw fs.FS) ([]outFile, error) {
	type entry struct {
		ID    string    `json:"id"`
		Title string    `json:"title"`
		Label string    `json:"label"`
		From  time.Time `json:"from"`
		To    time.Time `json:"to"`
		At    time.Time `json:"at"`
		// with a hash of its content: static files are cached for a year
		File string `json:"file"`
	}
	index := struct {
		V    int     `json:"v"`
		Days []entry `json:"days"`
	}{V: 1}
	var files []outFile
	for _, d := range days {
		m, err := buildDay(d, rec, raw)
		if err != nil {
			return nil, fmt.Errorf("moments: %s: %w", d.ID, err)
		}
		b, err := json.Marshal(m)
		if err != nil {
			return nil, err
		}
		files = append(files, outFile{d.ID + ".json", append(b, '\n')})
		index.Days = append(index.Days, entry{m.ID, m.Title, m.Label, m.From, m.To, m.At, fmt.Sprintf("%s.json?v=%x", d.ID, sha256.Sum256(b))[:len(d.ID)+len(".json?v=")+10]})
	}
	b, err := json.Marshal(index)
	if err != nil {
		return nil, err
	}
	return append(files, outFile{"index.json", append(b, '\n')}), nil
}

func write(dir string, files []outFile, log io.Writer) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for _, f := range files {
		if err := os.WriteFile(filepath.Join(dir, f.name), f.body, 0o644); err != nil {
			return err
		}
		fmt.Fprintf(log, "%s: %d bytes\n", f.name, len(f.body))
	}
	return nil
}
