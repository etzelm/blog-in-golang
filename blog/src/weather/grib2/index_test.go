package grib2

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

const sampleIdx = `190:5982347:d=2026122820:TMP:1000 mb:anl:
191:6000000:d=2026122820:RH:1000 mb:1 hour fcst:

193.1:6067969:d=2026122820:UGRD:850 mb:1 hour fcst:
193.2:6067969:d=2026122820:VGRD:850 mb:1 hour fcst:
194:7000000:d=2026122820:var discipline=0 center=7 parm=201:entire atmosphere:1 hour fcst:
`

func TestParseIndex(t *testing.T) {
	x, err := ParseIndex(strings.NewReader(sampleIdx))
	if err != nil {
		t.Fatal(err)
	}
	if len(x.Records) != 5 {
		t.Fatalf("%d records", len(x.Records))
	}
	r, ok := x.Find("VGRD", "850 mb")
	want := IndexRecord{193, 2, 6067969, 932031, time.Date(2026, 12, 28, 20, 0, 0, 0, time.UTC), "VGRD", "850 mb", "1 hour fcst"}
	if !ok || r != want {
		t.Errorf("got %+v, want %+v", r, want)
	}
	if s := r.Range(); s != "bytes=6067969-6999999" {
		t.Errorf("range %q", s)
	}
	last := x.Records[4]
	if last.Length != 0 || last.Range() != "bytes=7000000-" {
		t.Errorf("last record %+v, range %q", last, last.Range())
	}
	if _, ok := x.Find("TMP", "850 mb"); ok {
		t.Error("found a field that is not there")
	}
	if _, ok := (*Index)(nil).Find("TMP", "850 mb"); ok {
		t.Error("found a field in no index")
	}
}

func TestParseIndexErrors(t *testing.T) {
	line := "1:0:d=2026122820:TMP:50 mb:anl:\n"
	for _, c := range []struct {
		name string
		r    io.Reader
		want error
	}{
		{"nil", nil, ErrCorrupt},
		{"empty", strings.NewReader("\n\n"), ErrCorrupt},
		{"html", strings.NewReader("<html>no such key</html>"), ErrCorrupt},
		{"number", strings.NewReader("x" + line), ErrCorrupt},
		{"sub", strings.NewReader("1.x:0:d=2026122820:TMP:50 mb:anl:"), ErrCorrupt},
		{"offset", strings.NewReader("1:-5:d=2026122820:TMP:50 mb:anl:"), ErrCorrupt},
		{"far offset", strings.NewReader("1:9999999999999999:d=2026122820:TMP:50 mb:anl:"), ErrCorrupt},
		{"date", strings.NewReader("1:0:d=20261328:TMP:50 mb:anl:"), ErrCorrupt},
		{"date tag", strings.NewReader("1:0:2026122820:TMP:50 mb:anl:"), ErrCorrupt},
		{"name", strings.NewReader("1:0:d=2026122820::50 mb:anl:"), ErrCorrupt},
		{"long line", strings.NewReader(line + strings.Repeat("a", 5000)), ErrTooLarge},
		{"many lines", strings.NewReader(strings.Repeat(line, maxIndexLines+1)), ErrTooLarge},
		{"reader", iotest.ErrReader(io.ErrUnexpectedEOF), io.ErrUnexpectedEOF},
	} {
		if _, err := ParseIndex(c.r); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
}

// TestRealIndex checks that the listed ranges are the messages' own lengths.
func TestRealIndex(t *testing.T) {
	dir := gribDir(t)
	for file, prefix := range map[string]string{"hrrr.t20z.wrfprsf01.grib2.idx": "hrrr_", "gfs.t12z.pgrb2.1p00.f009.idx": "gfs_"} {
		f, err := os.Open(filepath.Join(dir, file))
		if err != nil {
			t.Fatal(err)
		}
		x, err := ParseIndex(f)
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
		var total int64
		for _, v := range []string{"TMP", "RH", "UGRD", "VGRD"} {
			for _, l := range []string{"850", "800", "750", "700", "650", "600", "500", "400", "300", "250"} {
				r, ok := x.Find(v, l+" mb")
				if !ok || r.Length == 0 {
					t.Fatalf("%s: no %s at %s mb", file, v, l)
				}
				total += r.Length
				if st, err := os.Stat(filepath.Join(dir, prefix+v+"_"+l+".grib2")); err == nil && st.Size() != r.Length {
					t.Errorf("%s %s mb: %d bytes listed, %d in the message", v, l, r.Length, st.Size())
				}
			}
		}
		t.Logf("%s: %d records, 40 fields take %d bytes", file, len(x.Records), total)
	}
}

func FuzzParseIndex(f *testing.F) {
	f.Add(sampleIdx)
	f.Add("1:0:d=2026122820:TMP:50 mb:anl:")
	f.Fuzz(func(t *testing.T, s string) {
		x, err := ParseIndex(strings.NewReader(s))
		if err != nil {
			return
		}
		for _, r := range x.Records {
			if r.Offset < 0 || r.Length < 0 {
				t.Fatalf("bad record %+v", r)
			}
		}
	})
}
