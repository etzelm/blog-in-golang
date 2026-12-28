package main

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// noaa answers as the two NOAA archives do, with made up values.
func noaa(asked *[]string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		*asked = append(*asked, r.URL.String())
		switch {
		case strings.HasSuffix(r.URL.Path, "ghcnh-station-list.txt"):
			fmt.Fprint(w, "USC00350694  44.0567 -121.2850 1115.6 OR BEND\nUSX0000KBDN  44.0946 -121.2002 1055.0 OR BEND MUNI\nUSW00024230  44.2558 -121.1391  933.3 OR REDMOND KRDM\nshort line\n")
		case strings.Contains(r.URL.Path, "GHCNh_USX0000KBDN_2024"):
			fmt.Fprint(w, "Station_ID|Year|Month|Day|Hour|Minute|temperature|temperature_Report_Type|temperature_Source_Code|sky_cover_layer_1|visibility|REMARKS\n")
			for m := 0; m < 60; m += 5 {
				kind := ""
				if m == 55 {
					kind = "FM15"
				}
				fmt.Fprintf(w, "USX0000KBDN|2024|05|11|06|%02d|10.0|%s|343|OVC:08|16.093|made up\n", m, kind)
			}
			fmt.Fprint(w, "USX0000KBDN|2024|07|01|06|55|30.0|FM15|343|OVC:08|16.093|another day\nUSX0000KBDN|2024|cut\n")
		case strings.Contains(r.URL.Path, "GHCNh_USW00024230_2024"):
			fmt.Fprint(w, "STATION|DATE|temperature\nUSW00024230|2024-09-10T07:00:00|20.0\nUSW00024230|2024-09-10T07:05:00|20.0\nUSW00024230|2024-09-10T07:20:00|20.0\n")
		case strings.HasSuffix(r.URL.Path, "/api/data/metar"):
			fmt.Fprint(w, `[{"icaoId":"KBDN"}]`)
		default:
			http.Error(w, "no such file", http.StatusNotFound)
		}
	}
}

func TestNOAA(t *testing.T) {
	var asked []string
	srv := httptest.NewServer(noaa(&asked))
	defer srv.Close()
	dir := t.TempDir()
	var out, errb bytes.Buffer
	run([]string{"-fetch", dir}, &out, &errb, &http.Client{Transport: rewrite{srv.URL}}, 0)
	for name, want := range map[string]string{
		// the report, not the values of every five minutes; no source columns
		"2024-05-10/ghcnh-BDN.psv": "Station_ID|Year|Month|Day|Hour|Minute|temperature|temperature_Report_Type|sky_cover_layer_1|visibility|REMARKS\nUSX0000KBDN|2024|05|11|06|55|10.0|FM15|OVC:08|16.093|made up\n",
		// a file that does not say which rows are reports: one in 15 minutes
		"2024-09-10/ghcnh-RDM.psv":  "STATION|DATE|temperature\nUSW00024230|2024-09-10T07:00:00|20.0\nUSW00024230|2024-09-10T07:20:00|20.0\n",
		"2026-12-20/awc-metar.json": `[{"icaoId":"KBDN"}]`,
	} {
		if b, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(b) != want {
			t.Errorf("%s: %v\n%s", name, err, b)
		}
	}
	for _, want := range []string{"2024-09-10/ghcnh-BDN.psv: no records", "2024-05-10/ghcnh-S39.psv: not in the station list", "2026-12-20/ghcnh-RDM.psv: HTTP 404"} {
		if !strings.Contains(errb.String(), want) {
			t.Errorf("no line %q in\n%s", want, errb.String())
		}
	}
	// a year's file and the station list are read once
	seen := map[string]int{}
	for _, u := range asked {
		seen[u]++
	}
	for u, n := range seen {
		if n > 1 && !strings.Contains(u, "_2026") {
			t.Errorf("%s asked %d times", u, n)
		}
	}
	// a file saved without the sky's columns is asked for again, the others not
	asked = nil
	run([]string{"-fetch", dir}, &out, &errb, &http.Client{Transport: rewrite{srv.URL}}, 0)
	again := strings.Join(asked, " ")
	if !strings.Contains(again, "GHCNh_USW00024230_2024") || strings.Contains(again, "metar") {
		t.Errorf("asked again: %s", again)
	}
}

type deaf struct{ n map[string]int }

func (d deaf) RoundTrip(r *http.Request) (*http.Response, error) {
	d.n[r.URL.Host]++
	return nil, http.ErrHandlerTimeout
}

func TestAHostThatDoesNotAnswerIsLeftAlone(t *testing.T) {
	d := deaf{map[string]int{}}
	var out, errb bytes.Buffer
	run([]string{"-fetch", t.TempDir()}, &out, &errb, &http.Client{Transport: d}, 0)
	for h, n := range d.n {
		if n > 3 {
			t.Errorf("%s asked %d times", h, n)
		}
	}
	if len(d.n) < 6 || !strings.Contains(errb.String(), "not asked again") {
		t.Errorf("%v\n%s", d.n, errb.String())
	}
}
