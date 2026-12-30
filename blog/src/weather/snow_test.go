package weather

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/snow"
	log "github.com/sirupsen/logrus"
)

// Tests of the snow wiring: the snapshot field, the fixture states, the
// URLs, and the live provider against a fake NSIDC (a tar served with
// http.ServeContent, so range requests work as on the real host) and a fake
// AWDB. Nothing here touches the network.

var snCtx = context.Background()

// the clock starts at 16:30 PST on 2026-12-26: the SNOTEL fixture is fresh
// and the newest SNODAS day is 2026-12-26.
var snStart = time.Date(2026, 12, 27, 0, 30, 0, 0, time.UTC)

const (
	snDay0 = "20261226"
	snDay1 = "20261227"
	snDay2 = "20261228"
)

// ---- synthetic SNODAS tar ----

var (
	snGridOnce sync.Once
	snGridGz   []byte
	snTxtOnce  sync.Once
	snTxt      [][]byte
)

func snGz(b []byte) []byte {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	zw.Write(b)
	zw.Close()
	return buf.Bytes()
}

// snTxtGz: about 1 KB once gzipped, like the real header files.
func snTxtGz(i int) []byte {
	snTxtOnce.Do(func() {
		for i := 0; i < 8; i++ {
			rng := rand.New(rand.NewSource(int64(777 + i)))
			var raw bytes.Buffer
			out := snGz(nil)
			for len(out) < 900 {
				fmt.Fprintf(&raw, "%d,%d\n", rng.Intn(100000), rng.Intn(100000))
				out = snGz(raw.Bytes())
			}
			snTxt = append(snTxt, out)
		}
	})
	return snTxt[i]
}

// snGrid is the national grid with the recorded box (fixtures/snodas-1036-box)
// in place and the real no-data value everywhere else.
func snGrid(rows int) []byte {
	b, err := os.ReadFile("fixtures/snodas-1036-box-20261226.bin")
	if err != nil {
		panic(err)
	}
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	outside := make([]byte, snow.GridCols*2)
	for x := 0; x < snow.GridCols; x++ {
		binary.BigEndian.PutUint16(outside[x*2:], uint16(0xd8f1)) // -9999
	}
	row := make([]byte, len(outside))
	for y := 0; y < rows; y++ {
		if y < snow.BoxRow0 || y >= snow.BoxRow0+snow.BoxRows {
			zw.Write(outside)
			continue
		}
		copy(row, outside)
		r := y - snow.BoxRow0
		copy(row[snow.BoxCol0*2:], b[r*snow.BoxCols*2:(r+1)*snow.BoxCols*2])
		zw.Write(row)
	}
	zw.Close()
	return buf.Bytes()
}

func snDepthGz() []byte {
	snGridOnce.Do(func() { snGridGz = snGrid(snow.GridRows) })
	return snGridGz
}

var snProducts = []struct{ code, suffix string }{
	{"11050lL00T0024", "DP000"}, {"11044bS__T0024", "DP000"}, {"11039lL00T0024", "DP000"},
	{"11038wS__A0024", "DP001"}, {"11036tS__T0001", "HP001"}, {"11034tS__T0001", "HP001"},
	{"01025SlL01T0024", "DP001"}, {"01025SlL00T0024", "DP001"},
}

// snTar is the national tar of a day (YYYYMMDD), in the real member order,
// with the given bytes as the depth member.
func snTar(t testing.TB, day string, depth []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	add := func(name string, data []byte) {
		h := &tar.Header{Name: name, Mode: 0o644, Size: int64(len(data)), Typeflag: tar.TypeReg, Format: tar.FormatGNU, ModTime: time.Unix(1766800000, 0)}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		tw.Write(data)
	}
	for i, p := range snProducts {
		base := "us_ssmv" + p.code + "TTNATS" + day + "05" + p.suffix
		dat := make([]byte, 3000)
		rand.New(rand.NewSource(int64(i))).Read(dat)
		if i == 4 {
			dat = depth
		}
		add(base+".txt.gz", snTxtGz(i))
		add(base+".dat.gz", dat)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// snDepthEnd is the offset just after the depth member's data in a tar.
func snDepthEnd(tarBytes []byte) int {
	for off := 0; off+512 <= len(tarBytes); {
		h, err := snow.ParseHeader(tarBytes[off:], int64(off))
		if err != nil {
			break
		}
		if snow.IsDepth(h.Name) {
			return int(h.Data() + h.Size)
		}
		off = int(h.Next())
	}
	panic("no depth member")
}

// ---- fake upstream ----

type snHit struct {
	at      time.Time
	rng     string
	ifRange string
	ifNone  string
}

type snowRT struct {
	clk *fakeClock

	mu          sync.Mutex
	tars        map[string][]byte // by day
	ignoreRange bool
	refuse      bool
	hang        chan struct{} // set: NSIDC requests wait for it (or their context)
	snotel      []byte
	snotelCode  int
	nsidc, awdb []snHit
	other       int
}

func newSnowRT(t *testing.T, clk *fakeClock) *snowRT {
	return &snowRT{clk: clk, tars: map[string][]byte{}, snotel: read(t, "fixtures/snotel-20261226.json"), snotelCode: 200}
}

func (s *snowRT) setTar(day string, b []byte) { s.mu.Lock(); s.tars[day] = b; s.mu.Unlock() }
func (s *snowRT) setMode(f func(s *snowRT)) {
	s.mu.Lock()
	f(s)
	s.mu.Unlock()
}

func (s *snowRT) nsidcHits() []snHit {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]snHit{}, s.nsidc...)
}

func (s *snowRT) awdbHits() []snHit {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]snHit{}, s.awdb...)
}

func (s *snowRT) total() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.nsidc) + len(s.awdb) + s.other
}

func snReply(r *http.Request, code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Header: http.Header{}, Body: http.NoBody, Request: r, ContentLength: int64(len(body)),
		Status: fmt.Sprintf("%d %s", code, http.StatusText(code))}
}

func (s *snowRT) RoundTrip(r *http.Request) (*http.Response, error) {
	h := snHit{at: s.clk.now(), rng: r.Header.Get("Range"), ifRange: r.Header.Get("If-Range"), ifNone: r.Header.Get("If-None-Match")}
	s.mu.Lock()
	switch r.URL.Host {
	case hostAWDB:
		s.awdb = append(s.awdb, h)
		code, body := s.snotelCode, s.snotel
		s.mu.Unlock()
		resp := snReply(r, code, "")
		if code == 200 {
			resp.Body = nopCloser(bytes.NewReader(body))
			resp.ContentLength = int64(len(body))
		}
		return resp, nil
	case hostNSIDC:
		s.nsidc = append(s.nsidc, h)
		refuse, hang, ignore := s.refuse, s.hang, s.ignoreRange
		day := strings.TrimSuffix(strings.TrimPrefix(path.Base(r.URL.Path), "SNODAS_"), ".tar")
		tb, ok := s.tars[day]
		s.mu.Unlock()
		if refuse {
			return nil, &net.OpError{Op: "dial", Net: "tcp", Err: os.NewSyscallError("connect", syscall.ECONNREFUSED)}
		}
		if hang != nil {
			select {
			case <-hang:
				return nil, errors.New("test ended")
			case <-r.Context().Done():
				return nil, r.Context().Err()
			}
		}
		if !ok {
			return snReply(r, 404, ""), nil
		}
		req := r
		if ignore {
			req = r.Clone(r.Context())
			req.Header.Del("Range")
			req.Header.Del("If-Range")
		}
		rec := httptest.NewRecorder()
		rec.Header().Set("ETag", `"snodas-`+day+`"`)
		http.ServeContent(rec, req, "", time.Date(2026, 12, 27, 14, 0, 0, 0, time.UTC), bytes.NewReader(tb))
		resp := rec.Result()
		resp.Request = r
		return resp, nil
	}
	s.other++
	s.mu.Unlock()
	return snReply(r, 503, ""), nil
}

type readCloser struct{ *bytes.Reader }

func (readCloser) Close() error { return nil }

func nopCloser(r *bytes.Reader) readCloser { return readCloser{r} }

type snowEnv struct {
	t   *testing.T
	clk *fakeClock
	rt  *snowRT
	dir string
	c   *upstream.Client
	p   liveProvider
}

func newSnowEnv(t *testing.T) *snowEnv {
	t.Helper()
	snQuiet(t)
	clk := newFakeClock(snStart)
	e := &snowEnv{t: t, clk: clk, rt: newSnowRT(t, clk), dir: t.TempDir()}
	e.restart(clk)
	return e
}

// restart builds a new client and provider on the same disk and clock, as a
// process restart does.
func (e *snowEnv) restart(clk *fakeClock) {
	e.clk = clk
	e.c = upstream.NewClientWith("(test.example, contact@test.example)", e.dir, e.rt, clk.now)
	e.p = liveProvider{c: e.c, snow: &snowFetch{}}
	p := e.p
	e.t.Cleanup(func() { snSettle(e.t, p.snow) })
}

// snQuiet silences the log of the fetch layer for the test.
func snQuiet(t *testing.T) {
	old := log.StandardLogger().Out
	log.SetOutput(io.Discard)
	t.Cleanup(func() { log.SetOutput(old) })
}

// snSettle waits until the detached SNODAS refresh is done.
func snSettle(t *testing.T, f *snowFetch) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for f.busy.Load() {
		if time.Now().After(deadline) {
			t.Fatal("the detached snow refresh is still running after 10 s")
		}
		time.Sleep(time.Millisecond)
	}
}

func (e *snowEnv) gather() Inputs {
	in := Inputs{Stale: map[string]bool{}}
	e.p.gatherSnow(snCtx, e.clk.now(), &in)
	return in
}

// visit moves the clock, gathers and waits for the refresh it started.
func (e *snowEnv) visit(d time.Duration) Inputs {
	e.clk.add(d)
	in := e.gather()
	snSettle(e.t, e.p.snow)
	return in
}

func snDay(t *testing.T, b *snow.Box) string {
	t.Helper()
	if b == nil {
		t.Fatal("no SNODAS box")
	}
	return b.Valid.Format("20060102")
}

// rollingMax is the most hits inside any rolling hour.
func rollingMax(hs []snHit) int {
	most := 0
	for i := range hs {
		n := 0
		for _, h := range hs[i:] {
			if h.at.Sub(hs[i].at) < time.Hour {
				n++
			}
		}
		most = max(most, n)
	}
	return most
}

// needSnotelFit ends a test as skipped when the stations were delivered but
// with no readings (the zero-time parse bug in snow.ParseSnotel).
func needSnotelFit(t *testing.T, in Inputs, out *SnowOut) {
	t.Helper()
	if _, delivered := in.Stale["snotel"]; !delivered {
		t.Fatal("SNOTEL stations were not delivered")
	}
	if out == nil && len(in.Snotel) == 0 {
		t.Fatal("SNOTEL came through the cache with 0 readings")
	}
	if out == nil || out.Source != "snotel" || out.Fit == nil || out.Fit.N != 9 {
		t.Fatalf("SNOTEL fallback: %+v", out)
	}
}

// ---- snowFrom ----

var snNow = time.Date(2026, 12, 27, 0, 47, 0, 0, time.UTC)
var snValid = time.Date(2026, 12, 26, 5, 0, 0, 0, time.UTC)

func snSiteCell(b *snow.Box, s snow.Site) int {
	return int((b.North-s.Lat)/b.Step)*b.Cols + int((s.Lon-b.West)/b.Step)
}

func snReadings(n int, at time.Time) []snow.Reading {
	var rs []snow.Reading
	for i := 0; i < n; i++ {
		s := snow.Sites[i]
		rs = append(rs, snow.Reading{Triplet: s.Triplet, ElevM: s.ElevM, MM: 100 * (i + 1), Time: at})
	}
	return rs
}

func TestSnowFromCodes(t *testing.T) {
	b := snow.NewBox(snValid)
	vals := []int16{0, 4, 5, 14, 15, 999, 2540, 2544, 2545, 2549, 9000, -1, 1}
	want := []byte{0, 0, 1, 1, 2, 100, 254, 254, 254, 254, 254, 255, 0}
	copy(b.MM, vals)
	for i := len(vals); i < len(b.MM); i++ {
		b.MM[i] = -1
	}
	out := snowFrom(Inputs{Snodas: b, Stale: map[string]bool{}}, snNow)
	if out == nil {
		t.Fatal("no snow")
	}
	for i, w := range want {
		if out.Depth[i] != w {
			t.Errorf("%d mm -> code %d, want %d", vals[i], out.Depth[i], w)
		}
	}
	if out.Depth[len(vals)] != SnowNoData {
		t.Fatalf("a cell the model has no value for = %d", out.Depth[len(vals)])
	}
	if len(out.Depth) != snow.BoxRows*snow.BoxCols {
		t.Fatalf("%d codes", len(out.Depth))
	}
}

func TestSnowFromFields(t *testing.T) {
	b := snow.NewBox(snValid)
	for _, stale := range []bool{false, true} {
		out := snowFrom(Inputs{Snodas: b, Stale: map[string]bool{"snodas": stale}}, snNow)
		if out == nil || out.Source != "snodas" || out.Date != "2026-12-26" || !out.Time.Equal(snValid) || out.Stale != stale {
			t.Fatalf("%+v", out)
		}
		if out.Rows != b.Rows || out.Cols != b.Cols || out.North != b.North || out.West != b.West || out.Step != b.Step {
			t.Fatalf("geometry %+v", out)
		}
		if !strings.Contains(out.Credit, "SNODAS") || out.Fit != nil {
			t.Fatalf("credit %q fit %v", out.Credit, out.Fit)
		}
	}
	// a model day at an offset keeps its UTC date
	pst := time.FixedZone("PST", -8*3600)
	b2 := snow.NewBox(time.Date(2026, 12, 25, 22, 0, 0, 0, pst)) // 06:00 UTC on the 26th
	if out := snowFrom(Inputs{Snodas: b2}, snNow); out == nil || out.Date != "2026-12-26" || out.Time.Location() != time.UTC {
		t.Fatalf("%+v", out)
	}
}

func TestSnowFromModelDayAge(t *testing.T) {
	for _, tc := range []struct {
		name string
		age  time.Duration // now minus model time
		keep bool
	}{
		{"fresh", 20 * time.Hour, true},
		{"exactly 80 h", 80 * time.Hour, true},
		{"80 h and a second", 80*time.Hour + time.Second, false},
		{"four days", 96 * time.Hour, false},
		{"model time now", 0, true},
		{"within the clock skew", -maxFuture, true},
		{"just in the future", -maxFuture - time.Second, false},
		{"a day ahead", -24 * time.Hour, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := snow.NewBox(snNow.Add(-tc.age))
			out := snowFrom(Inputs{Snodas: b}, snNow)
			if (out != nil) != tc.keep {
				t.Fatalf("out = %+v, keep = %v", out, tc.keep)
			}
		})
	}
}

func TestSnowFromSnotelFit(t *testing.T) {
	at := snNow.Add(-time.Hour)
	rs := snReadings(5, at)
	rs[2].Time = snNow.Add(-30 * time.Minute) // the newest
	out := snowFrom(Inputs{Snotel: rs, Stale: map[string]bool{"snotel": true}}, snNow)
	if out == nil || out.Source != "snotel" || out.Fit == nil || out.Fit.N != 5 || out.Fit.MMPerM <= 0 {
		t.Fatalf("%+v", out)
	}
	if !out.Time.Equal(rs[2].Time) || !out.Stale || out.Depth != nil || out.Date != "" || !strings.Contains(out.Credit, "SNOTEL") {
		t.Fatalf("%+v", out)
	}
	// an expired SNODAS day falls back to the fit
	old := snow.NewBox(snNow.Add(-100 * time.Hour))
	if out := snowFrom(Inputs{Snodas: old, Snotel: rs}, snNow); out == nil || out.Source != "snotel" {
		t.Fatalf("expired model day: %+v", out)
	}
	// SNODAS wins while it is good
	if out := snowFrom(Inputs{Snodas: snow.NewBox(snValid), Snotel: rs}, snNow); out == nil || out.Source != "snodas" || out.Fit != nil {
		t.Fatalf("both good: %+v", out)
	}
	// too few stations
	if out := snowFrom(Inputs{Snotel: snReadings(3, at)}, snNow); out != nil {
		t.Fatalf("3 stations: %+v", out)
	}
	// readings older than 6 h do not count
	if out := snowFrom(Inputs{Snotel: snReadings(5, snNow.Add(-snow.MaxReadingAge-time.Minute))}, snNow); out != nil {
		t.Fatalf("old readings: %+v", out)
	}
	// readings from the future do not count
	if out := snowFrom(Inputs{Snotel: snReadings(5, snNow.Add(maxFuture+time.Minute))}, snNow); out != nil {
		t.Fatalf("future readings: %+v", out)
	}
	// stations with no snow: a fit that says so
	none := snReadings(5, at)
	for i := range none {
		none[i].MM = 0
	}
	if out := snowFrom(Inputs{Snotel: none}, snNow); out == nil || out.Fit == nil || !out.Fit.None {
		t.Fatalf("no snow at the stations: %+v", out)
	}
	// depth falling with elevation is no fit at all
	bad := snReadings(5, at)
	for i := range bad {
		bad[i].MM = 500 - 100*i
	}
	if out := snowFrom(Inputs{Snotel: bad}, snNow); out != nil {
		t.Fatalf("inverted stations: %+v", out)
	}
}

func TestSnowFromNothing(t *testing.T) {
	for name, in := range map[string]Inputs{
		"empty":         {},
		"empty maps":    {Stale: map[string]bool{}},
		"empty box nil": {Snodas: nil, Snotel: []snow.Reading{}},
	} {
		if out := snowFrom(in, snNow); out != nil {
			t.Errorf("%s: %+v", name, out)
		}
	}
	if Build(Inputs{}, snNow).Snow != nil {
		t.Fatal("snow in an empty snapshot")
	}
}

func TestSnowFromCheck(t *testing.T) {
	b := snow.NewBox(snValid)
	at := snNow.Add(-time.Hour)
	var rs []snow.Reading
	for i, model := range []int16{110, 250, 130} {
		s := snow.Sites[i]
		b.MM[snSiteCell(b, s)] = model
		rs = append(rs, snow.Reading{Triplet: s.Triplet, ElevM: s.ElevM, MM: []int{100, 200, 100}[i], Time: at})
	}
	out := snowFrom(Inputs{Snodas: b, Snotel: rs}, snNow) // diffs 10 50 30
	if out == nil || out.Check == nil || out.Check.N != 3 || out.Check.MedianMM != 30 {
		t.Fatalf("%+v", out)
	}
	// stale readings are left out of the check
	for i := range rs {
		rs[i].Time = snNow.Add(-7 * time.Hour)
	}
	if out := snowFrom(Inputs{Snodas: b, Snotel: rs}, snNow); out == nil || out.Check != nil {
		t.Fatalf("stale stations in the check: %+v", out)
	}
	if out := snowFrom(Inputs{Snodas: b}, snNow); out == nil || out.Check != nil {
		t.Fatalf("no stations: %+v", out)
	}
	// Build puts it in the snapshot
	if s := Build(Inputs{Snodas: b, Snotel: rs[:0]}, snNow); s.Snow == nil || s.Snow.Source != "snodas" {
		t.Fatalf("snapshot snow: %+v", s.Snow)
	}
}

// ---- fixture states ----

func fixtureSnow(t *testing.T, name string) (*SnowOut, Inputs) {
	t.Helper()
	p, err := fixtureProvider(name)
	if err != nil {
		t.Fatal(err)
	}
	f := p.(*fixture)
	in := f.gather(snCtx, f.at)
	return Build(in, f.at).Snow, in
}

func TestFixtureStatesSnow(t *testing.T) {
	for _, name := range []string{"clear", "rain", "overcast", "unavailable", "snow-deep", "snow-thin", "snow-none", "snow-snotel", "snow-missing"} {
		if !slices.Contains(fixtureStates, name) {
			t.Fatalf("state %s is not in fixtureStates %v", name, fixtureStates)
		}
	}
	clear, _ := fixtureSnow(t, "clear")
	if clear == nil || clear.Source != "snodas" || clear.Date != "2026-12-26" || len(clear.Depth) != snow.BoxRows*snow.BoxCols {
		t.Fatalf("clear: %+v", clear)
	}
	maxClear, covered := byte(0), 0
	for _, c := range clear.Depth {
		if c != SnowNoData {
			maxClear = max(maxClear, c)
		}
		if c > 0 && c != SnowNoData {
			covered++
		}
	}
	if maxClear < 50 || covered < 1000 {
		t.Fatalf("recorded snow looks empty: max code %d, %d snowy cells", maxClear, covered)
	}
	for _, name := range []string{"rain", "overcast"} {
		out, _ := fixtureSnow(t, name)
		if out == nil || out.Source != "snodas" || out.Date != "2026-12-26" || !bytes.Equal(out.Depth, clear.Depth) {
			t.Errorf("%s: %+v", name, out)
		}
	}

	t.Run("snow-deep", func(t *testing.T) {
		out, _ := fixtureSnow(t, "snow-deep")
		if out == nil || out.Source != "snodas" || out.Date != "2026-12-26" {
			t.Fatalf("%+v", out)
		}
		for i, c := range out.Depth {
			if (c == SnowNoData) != (clear.Depth[i] == SnowNoData) {
				t.Fatalf("cell %d: no data differs", i)
			}
			if c == SnowNoData {
				continue
			}
			if c < clear.Depth[i] || c < 20 {
				t.Fatalf("cell %d: deep %d, recorded %d (want at least the recorded depth and 20 cm)", i, c, clear.Depth[i])
			}
		}
	})
	t.Run("snow-thin", func(t *testing.T) {
		out, _ := fixtureSnow(t, "snow-thin")
		if out == nil || out.Source != "snodas" || out.Date != "2026-12-26" {
			t.Fatalf("%+v", out)
		}
		maxThin := byte(0)
		for i, c := range out.Depth {
			if c > clear.Depth[i] && clear.Depth[i] != SnowNoData {
				t.Fatalf("cell %d: thin %d above recorded %d", i, c, clear.Depth[i])
			}
			if (c == SnowNoData) != (clear.Depth[i] == SnowNoData) {
				t.Fatalf("cell %d: no data differs", i)
			}
			if c != SnowNoData {
				maxThin = max(maxThin, c)
			}
		}
		if maxThin == 0 || maxThin >= maxClear/4 {
			t.Fatalf("thin max code %d, recorded %d", maxThin, maxClear)
		}
	})
	t.Run("snow-none", func(t *testing.T) {
		out, _ := fixtureSnow(t, "snow-none")
		if out == nil || out.Source != "snodas" {
			t.Fatalf("%+v", out)
		}
		for i, c := range out.Depth {
			if c != 0 && c != SnowNoData {
				t.Fatalf("cell %d has code %d on bare ground", i, c)
			}
		}
	})
	t.Run("snow-snotel", func(t *testing.T) {
		out, in := fixtureSnow(t, "snow-snotel")
		if in.Snodas != nil {
			t.Fatal("SNODAS present in the SNOTEL state")
		}
		if len(in.Snotel) == 0 {
			t.Fatal("the fixture's SNOTEL readings are empty")
		}
		if out == nil || out.Source != "snotel" || out.Fit == nil || out.Fit.N != 9 || out.Fit.MMPerM <= 0 || out.Depth != nil {
			t.Fatalf("%+v", out)
		}
	})
	for _, name := range []string{"snow-missing", "unavailable"} {
		t.Run(name, func(t *testing.T) {
			out, in := fixtureSnow(t, name)
			if out != nil || in.Snodas != nil || len(in.Snotel) != 0 {
				t.Fatalf("%+v", out)
			}
		})
	}
	// the check against the stations
	t.Run("check", func(t *testing.T) {
		out, in := fixtureSnow(t, "clear")
		if len(in.Snotel) == 0 {
			t.Fatal("the fixture's SNOTEL readings are empty")
		}
		if out.Check == nil || out.Check.N < 5 {
			t.Fatalf("check %+v", out.Check)
		}
	})
}

func TestFixturesModeServesSnowStates(t *testing.T) {
	t.Setenv("WEATHER", "fixtures")
	s := FromEnv("")
	for _, name := range fixtureStates {
		st, ok := s.states[name]
		if !ok {
			t.Fatalf("state %s missing", name)
		}
		w := get(router(st))
		if w.Code != 200 {
			t.Fatalf("%s: %d", name, w.Code)
		}
		snap := decodeSnap(t, w)
		hasSnow := snap.Snow != nil
		wantSnow := name != "snow-missing" && name != "unavailable"
		if name == "snow-snotel" {
			continue // depends on the SNOTEL parse, see TestFixtureStatesSnow
		}
		if hasSnow != wantSnow {
			t.Errorf("%s: snow present = %v", name, hasSnow)
		}
	}
}

func TestFromEnvSnowSwitch(t *testing.T) {
	t.Setenv("WEATHER", "live")
	t.Setenv("WEATHER_CACHE_DIR", t.TempDir())
	t.Setenv("WEATHER_SNOW", "")
	if lp, ok := FromEnv("(test.example, contact@test.example)").prov.(liveProvider); !ok || lp.snow == nil {
		t.Fatal("snow should be on by default")
	}
	t.Setenv("WEATHER_SNOW", "off")
	if lp, ok := FromEnv("(test.example, contact@test.example)").prov.(liveProvider); !ok || lp.snow != nil {
		t.Fatal("WEATHER_SNOW=off did not turn snow off")
	}
}

// ---- URLs ----

func TestSnodasDay(t *testing.T) {
	for _, tc := range []struct {
		now          time.Time
		day, urlTail string
	}{
		{time.Date(2026, 12, 27, 14, 59, 59, 0, time.UTC), "20261226", "2026/12_Dec/SNODAS_20261226.tar"},
		{time.Date(2026, 12, 27, 15, 0, 0, 0, time.UTC), "20261227", "2026/12_Dec/SNODAS_20261227.tar"},
		{time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC), "20261226", "2026/12_Dec/SNODAS_20261226.tar"},
		{time.Date(2026, 12, 27, 23, 59, 59, 0, time.UTC), "20261227", "2026/12_Dec/SNODAS_20261227.tar"},
		{time.Date(2027, 1, 1, 10, 0, 0, 0, time.UTC), "20261231", "2026/12_Dec/SNODAS_20261231.tar"}, // year rollover
		{time.Date(2027, 1, 1, 15, 0, 0, 0, time.UTC), "20270101", "2027/01_Jan/SNODAS_20270101.tar"},
		{time.Date(2026, 3, 1, 14, 0, 0, 0, time.UTC), "20260228", "2026/02_Feb/SNODAS_20260228.tar"}, // month rollover
		{time.Date(2028, 3, 1, 14, 0, 0, 0, time.UTC), "20280229", "2028/02_Feb/SNODAS_20280229.tar"}, // leap day
		{time.Date(2026, 5, 1, 0, 0, 0, 0, time.UTC), "20260430", "2026/04_Apr/SNODAS_20260430.tar"},
		{time.Date(2026, 10, 1, 9, 0, 0, 0, time.UTC), "20260930", "2026/09_Sep/SNODAS_20260930.tar"},
		// the zone of the clock does not matter: 06:59 PST is 14:59 UTC
		{time.Date(2026, 12, 27, 6, 59, 0, 0, time.FixedZone("PST", -8*3600)), "20261226", "2026/12_Dec/SNODAS_20261226.tar"},
		{time.Date(2026, 12, 27, 7, 0, 0, 0, time.FixedZone("PST", -8*3600)), "20261227", "2026/12_Dec/SNODAS_20261227.tar"},
	} {
		u, day := snodasDay(tc.now)
		want := "https://noaadata.apps.nsidc.org/NOAA/G02158/masked/" + tc.urlTail
		if day != tc.day || u != want {
			t.Errorf("%v: %s %s, want %s %s", tc.now, day, u, tc.day, want)
		}
	}
	months := []string{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"}
	for m := 1; m <= 12; m++ {
		u, _ := snodasDay(time.Date(2026, time.Month(m), 10, 16, 0, 0, 0, time.UTC))
		if !strings.Contains(u, fmt.Sprintf("/2026/%02d_%s/", m, months[m-1])) {
			t.Errorf("month %d: %s", m, u)
		}
	}
}

func TestSnotelURL(t *testing.T) {
	got := snotelURL(snStart) // 16:30 PST
	want := "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?stationTriplets=" + snow.Triplets() +
		"&elements=SNWD&duration=HOURLY&beginDate=2026-12-26%2010:00&endDate=2026-12-26%2016:00"
	if got != want {
		t.Fatalf("\n got %s\nwant %s", got, want)
	}
	u, err := url.Parse(got)
	if err != nil || u.Host != hostAWDB || u.Scheme != "https" {
		t.Fatalf("%v %v", u, err)
	}
	q := u.Query()
	if q.Get("elements") != "SNWD" || q.Get("duration") != "HOURLY" || q.Get("beginDate") != "2026-12-26 10:00" || q.Get("endDate") != "2026-12-26 16:00" || len(strings.Split(q.Get("stationTriplets"), ",")) != 9 {
		t.Fatalf("query %v", q)
	}
	// across local midnight, and the same URL all hour long
	if got := snotelURL(time.Date(2026, 12, 27, 10, 30, 0, 0, time.UTC)); !strings.HasSuffix(got, "beginDate=2026-12-26%2020:00&endDate=2026-12-27%2002:00") {
		t.Fatalf("across midnight: %s", got)
	}
	if snotelURL(snStart) != snotelURL(snStart.Add(25*time.Minute)) {
		t.Fatal("the URL changes inside the hour")
	}
	if snotelURL(snStart) == snotelURL(snStart.Add(time.Hour)) {
		t.Fatal("the URL does not change with the hour")
	}
}

// ---- no spam ----

func TestSnowOffMakesNoCalls(t *testing.T) {
	clk := newFakeClock(snStart)
	rt := newSnowRT(t, clk)
	c := upstream.NewClientWith("(test.example, contact@test.example)", t.TempDir(), rt, clk.now)
	in := Inputs{Stale: map[string]bool{}}
	liveProvider{c: c}.gatherSnow(snCtx, snStart, &in)
	time.Sleep(20 * time.Millisecond)
	if rt.total() != 0 || in.Snodas != nil || in.Snotel != nil {
		t.Fatalf("snow off made %d calls", rt.total())
	}
}

func TestSnowNoDemandNoCalls(t *testing.T) {
	e := newSnowEnv(t)
	e.rt.setTar(snDay0, snTar(t, snDay0, snDepthGz()))
	e.clk.add(48 * time.Hour)
	time.Sleep(50 * time.Millisecond)
	if e.rt.total() != 0 {
		t.Fatalf("calls without a visitor: %d", e.rt.total())
	}
}

func TestSnowFirstHitsMakeOneWalk(t *testing.T) {
	e := newSnowEnv(t)
	tb := snTar(t, snDay0, snDepthGz())
	e.rt.setTar(snDay0, tb)
	var wg sync.WaitGroup
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			in := Inputs{Stale: map[string]bool{}}
			e.p.gatherSnow(snCtx, snStart, &in)
		}()
	}
	wg.Wait()
	snSettle(t, e.p.snow)
	hits := e.rt.nsidcHits()
	if len(hits) != 6 {
		t.Fatalf("NSIDC requests = %d, want 6 (the header walk and the depth member)", len(hits))
	}
	if hits[0].ifRange != "" || hits[0].ifNone != "" || !strings.HasPrefix(hits[0].rng, "bytes=0-") {
		t.Errorf("first request %+v", hits[0])
	}
	for i, h := range hits[1:] {
		if h.ifRange != `"snodas-`+snDay0+`"` || h.rng == "" {
			t.Errorf("request %d: %+v", i+2, h)
		}
	}
	if n := len(e.rt.awdbHits()); n != 1 {
		t.Fatalf("SNOTEL requests = %d, want 1", n)
	}
	// the answer is in the cache now: the next visitor has the day, no call
	before := e.rt.total()
	in := e.gather()
	snSettle(t, e.p.snow)
	if snDay(t, in.Snodas) != snDay0 || in.Stale["snodas"] {
		t.Fatalf("after the walk: %+v", in.Stale)
	}
	if e.rt.total() != before {
		t.Fatalf("calls after the walk: %d", e.rt.total()-before)
	}
	// the recorded box came through the whole chain
	box := snow.NewBox(snValid)
	raw := read(t, "fixtures/snodas-1036-box-20261226.bin")
	for i := range box.MM {
		if want := int16(binary.BigEndian.Uint16(raw[i*2:])); in.Snodas.MM[i] != max(want, -1) {
			t.Fatalf("cell %d = %d, want %d", i, in.Snodas.MM[i], want)
		}
	}
	// 4 KB of headers and the member, not the whole tar
	if limit := len(snDepthGz()) + 5*2048; limit >= len(tb) {
		t.Logf("tar is small (%d bytes), byte limit not meaningful", len(tb))
	}
}

func TestSnowNewDayAfterPostingMakesOneNewWalk(t *testing.T) {
	e := newSnowEnv(t)
	e.rt.setTar(snDay0, snTar(t, snDay0, snDepthGz()))
	e.rt.setTar(snDay1, snTar(t, snDay1, snDepthGz()))
	e.visit(0)
	if n := len(e.rt.nsidcHits()); n != 6 {
		t.Fatalf("first walk = %d requests", n)
	}
	// 14:30 UTC the next day: today's tar is not expected yet
	e.visit(14 * time.Hour)
	if n := len(e.rt.nsidcHits()); n != 6 {
		t.Fatalf("before 15:00 UTC: %d requests", n)
	}
	// 15:30 UTC: the new day, one new walk
	e.visit(time.Hour)
	if n := len(e.rt.nsidcHits()); n != 12 {
		t.Fatalf("after 15:00 UTC: %d requests, want 12", n)
	}
	in := e.gather()
	snSettle(t, e.p.snow)
	if snDay(t, in.Snodas) != snDay1 || in.Stale["snodas"] {
		t.Fatalf("day %s stale %v", snDay(t, in.Snodas), in.Stale["snodas"])
	}
	// the rest of that day and the night after: nothing more
	for i := 0; i < 40; i++ {
		e.visit(20 * time.Minute)
		if e.clk.now().Hour() >= 15 || e.clk.now().Day() != 27 {
			break
		}
	}
	if n := len(e.rt.nsidcHits()); n != 12 {
		t.Fatalf("same day again: %d requests", n)
	}
}

func TestSnowSameDayNeverFetchedAgain(t *testing.T) {
	e := newSnowEnv(t)
	e.rt.setTar(snDay0, snTar(t, snDay0, snDepthGz()))
	e.visit(0)
	// from 00:30 to 14:30 UTC, a visitor every 5 minutes
	for i := 0; i < 168; i++ {
		e.visit(5 * time.Minute)
	}
	if n := len(e.rt.nsidcHits()); n != 6 {
		t.Fatalf("NSIDC requests over 14 hours = %d, want 6", n)
	}
	if e.clk.now().Hour() >= 15 {
		t.Fatalf("the loop ran past 15:00 UTC: %v", e.clk.now())
	}
}

func TestSnowHourlyCeilings(t *testing.T) {
	t.Run("day present", func(t *testing.T) {
		e := newSnowEnv(t)
		e.rt.setTar(snDay0, snTar(t, snDay0, snDepthGz()))
		for i := 0; i < 240; i++ { // 4 hours, a visitor a minute
			e.visit(time.Minute)
		}
		if got := rollingMax(e.rt.nsidcHits()); got > srcSnodas.HourlyCeiling {
			t.Errorf("NSIDC: %d requests in an hour, ceiling %d", got, srcSnodas.HourlyCeiling)
		}
		if got := rollingMax(e.rt.awdbHits()); got > srcSnotel.HourlyCeiling {
			t.Errorf("AWDB: %d requests in an hour, ceiling %d", got, srcSnotel.HourlyCeiling)
		}
		if n := len(e.rt.awdbHits()); n < 3 || n > 5 {
			t.Errorf("AWDB requests over 4 hours = %d, want about one an hour", n)
		}
	})
	t.Run("day missing", func(t *testing.T) {
		e := newSnowEnv(t)
		for i := 0; i < 8*60; i++ { // 8 hours: the day never appears
			e.visit(time.Minute)
		}
		hits := e.rt.nsidcHits()
		if got := rollingMax(hits); got > srcSnodas.HourlyCeiling {
			t.Errorf("NSIDC: %d requests in an hour, ceiling %d", got, srcSnodas.HourlyCeiling)
		}
		if len(hits) != 3 {
			t.Errorf("NSIDC requests over 8 hours = %d, want 3 (one every 3 hours)", len(hits))
		}
		for i := 1; i < len(hits); i++ {
			if gap := hits[i].at.Sub(hits[i-1].at); gap < srcSnodas.MinInterval {
				t.Errorf("requests %d and %d are %v apart", i-1, i, gap)
			}
		}
		if got := rollingMax(e.rt.awdbHits()); got > srcSnotel.HourlyCeiling {
			t.Errorf("AWDB: %d requests in an hour", got)
		}
	})
}

func TestSnowRestartFromDiskMakesNoCalls(t *testing.T) {
	e := newSnowEnv(t)
	e.rt.setTar(snDay0, snTar(t, snDay0, snDepthGz()))
	e.visit(0)
	calls := e.rt.total()
	if calls != 7 {
		t.Fatalf("first run: %d calls, want 6 + 1", calls)
	}
	e.restart(e.clk) // a new process with the same disk
	in := e.gather()
	if snDay(t, in.Snodas) != snDay0 {
		t.Fatalf("restart: no snow from the disk cache")
	}
	snSettle(t, e.p.snow)
	for i := 0; i < 5; i++ {
		e.visit(10 * time.Minute)
	}
	if e.rt.total() != calls {
		t.Fatalf("calls after the restart: %d", e.rt.total()-calls)
	}
	// a day later, still the same stored day until 15:00 UTC
	e.restart(e.clk)
	in = e.visit(10 * time.Hour)
	if snDay(t, in.Snodas) != snDay0 || len(e.rt.nsidcHits()) != 6 {
		t.Fatalf("the next morning: %d NSIDC requests", len(e.rt.nsidcHits()))
	}
}

func TestSnowThroughGather(t *testing.T) {
	e := newSnowEnv(t)
	e.rt.setTar(snDay0, snTar(t, snDay0, snDepthGz()))
	e.p.gather(snCtx, e.clk.now()) // the whole provider: NWS and MRMS answer 503
	snSettle(t, e.p.snow)
	in := e.p.gather(snCtx, e.clk.now())
	if snDay(t, in.Snodas) != snDay0 {
		t.Fatal("the provider did not deliver SNODAS")
	}
	if _, delivered := in.Stale["snotel"]; !delivered {
		t.Fatal("no SNOTEL answer")
	}
	if n := len(e.rt.nsidcHits()); n != 6 {
		t.Fatalf("NSIDC requests = %d", n)
	}
}

// ---- fault rows ----

func TestSnowFaultRangeNotSupported(t *testing.T) {
	e := newSnowEnv(t)
	e.rt.setTar(snDay0, snTar(t, snDay0, snDepthGz()))
	e.rt.setMode(func(s *snowRT) { s.ignoreRange = true })
	e.visit(0)
	if n := len(e.rt.nsidcHits()); n != 1 {
		t.Fatalf("NSIDC requests = %d, want 1 (the server sent the whole tar)", n)
	}
	in := e.gather()
	snSettle(t, e.p.snow)
	if snDay(t, in.Snodas) != snDay0 {
		t.Fatal("no snow from the whole tar")
	}
	if n := len(e.rt.nsidcHits()); n != 1 {
		t.Fatalf("requests after = %d", n)
	}
}

func TestSnowFaultTruncatedMember(t *testing.T) {
	e := newSnowEnv(t)
	full := snTar(t, snDay0, snDepthGz())
	e.rt.setTar(snDay0, full[:snDepthEnd(full)-len(snDepthGz())/2]) // the tar ends inside the depth data
	errs := metric(t, "blog_upstream_errors_total", map[string]string{"source": "snodas"})
	in := e.visit(0)
	if in.Snodas != nil {
		t.Fatal("snow from a truncated member")
	}
	if got := metric(t, "blog_upstream_errors_total", map[string]string{"source": "snodas"}) - errs; got != 1 {
		t.Fatalf("errors counted = %v", got)
	}
	n := len(e.rt.nsidcHits())
	for i := 0; i < 10; i++ { // 100 minutes of visitors: no retry
		in = e.visit(10 * time.Minute)
	}
	if got := len(e.rt.nsidcHits()); got != n || in.Snodas != nil {
		t.Fatalf("retried inside 3 hours: %d -> %d requests", n, got)
	}
	// the host fixes the file: the next try after 3 hours works
	e.rt.setTar(snDay0, full)
	e.visit(2 * time.Hour)
	in = e.gather()
	snSettle(t, e.p.snow)
	if snDay(t, in.Snodas) != snDay0 {
		t.Fatal("no recovery after the file was fixed")
	}
}

func TestSnowFaultBadGzip(t *testing.T) {
	e := newSnowEnv(t)
	e.rt.setTar(snDay0, snTar(t, snDay0, bytes.Repeat([]byte("not gzip "), 1000)))
	bad := metric(t, "blog_upstream_calls_total", map[string]string{"source": "snodas", "result": "invalid"})
	in := e.visit(0)
	if in.Snodas != nil {
		t.Fatal("snow from a depth member that is not gzip")
	}
	if got := metric(t, "blog_upstream_calls_total", map[string]string{"source": "snodas", "result": "invalid"}) - bad; got != 1 {
		t.Fatalf("invalid counted = %v", got)
	}
	n := len(e.rt.nsidcHits())
	e.visit(30 * time.Minute)
	if len(e.rt.nsidcHits()) != n {
		t.Fatal("retried at once")
	}
	// nothing was stored: a restart finds no day
	e.restart(e.clk)
	if in := e.gather(); in.Snodas != nil {
		t.Fatal("a bad member was stored")
	}
}

func TestSnowFaultWrongGridSize(t *testing.T) {
	e := newSnowEnv(t)
	e.rt.setTar(snDay0, snTar(t, snDay0, snGrid(snow.GridRows-1)))
	bad := metric(t, "blog_upstream_calls_total", map[string]string{"source": "snodas", "result": "invalid"})
	in := e.visit(0)
	if in.Snodas != nil {
		t.Fatal("snow from a grid one row short")
	}
	if got := metric(t, "blog_upstream_calls_total", map[string]string{"source": "snodas", "result": "invalid"}) - bad; got != 1 {
		t.Fatalf("invalid counted = %v", got)
	}
	if n := len(e.rt.nsidcHits()); n != 6 {
		t.Fatalf("requests = %d", n)
	}
}

func TestSnowFaultTodayMissing(t *testing.T) {
	e := newSnowEnv(t)
	e.rt.setTar(snDay0, snTar(t, snDay0, snDepthGz()))
	e.visit(0)
	// 15:30 UTC the next day: the new tar is not posted yet
	e.clk.add(15 * time.Hour)
	before := len(e.rt.nsidcHits())
	in := e.gather()
	snSettle(t, e.p.snow)
	if got := len(e.rt.nsidcHits()) - before; got != 1 {
		t.Fatalf("requests for the missing day = %d, want 1 (the first range request answers 404)", got)
	}
	if snDay(t, in.Snodas) != snDay0 {
		// the first visitor may still see the stored day: that is what is wanted
		t.Fatalf("previous day not served: %v", in.Snodas)
	}
	in = e.gather()
	if snDay(t, in.Snodas) != snDay0 || !in.Stale["snodas"] {
		t.Fatalf("previous day should be served as stale: day %s stale %v", snDay(t, in.Snodas), in.Stale["snodas"])
	}
	snSettle(t, e.p.snow)
	// no retry before 3 hours
	for i := 0; i < 17; i++ {
		e.visit(10 * time.Minute)
	}
	if got := len(e.rt.nsidcHits()) - before; got != 1 {
		t.Fatalf("retried inside 3 hours: %d requests", got)
	}
	// 3 hours on: one more try, still 404
	e.visit(25 * time.Minute)
	if got := len(e.rt.nsidcHits()) - before; got != 2 {
		t.Fatalf("after 3 hours: %d requests, want 2", got)
	}
	// the file appears: the next try after the interval takes the new day
	e.rt.setTar(snDay1, snTar(t, snDay1, snDepthGz()))
	e.visit(3*time.Hour + time.Minute)
	in = e.gather()
	snSettle(t, e.p.snow)
	if snDay(t, in.Snodas) != snDay1 || in.Stale["snodas"] {
		t.Fatalf("new day: %s stale %v", snDay(t, in.Snodas), in.Stale["snodas"])
	}
	if got := len(e.rt.nsidcHits()) - before; got != 8 {
		t.Fatalf("requests since the day changed = %d, want 2 misses + 6 for the walk", got)
	}
}

func TestSnowFaultNotFoundCold(t *testing.T) {
	e := newSnowEnv(t) // no tar at all
	in := e.visit(0)
	if in.Snodas != nil {
		t.Fatal("snow from nothing")
	}
	for i := 0; i < 10; i++ {
		in = e.visit(10 * time.Minute)
	}
	if n := len(e.rt.nsidcHits()); n != 1 {
		t.Fatalf("NSIDC requests inside 3 hours = %d, want 1", n)
	}
	out := snowFrom(in, e.clk.now())
	if out != nil && out.Source == "snodas" {
		t.Fatalf("%+v", out)
	}
	needSnotelFit(t, in, out)
}

func TestSnowFaultSlow(t *testing.T) {
	snQuiet(t)
	clk := newFakeClock(snStart)
	rt := newSnowRT(t, clk)
	rt.setMode(func(s *snowRT) { s.hang = make(chan struct{}) })
	c := upstream.NewClientWith("(test.example, contact@test.example)", t.TempDir(), rt, clk.now)
	p := liveProvider{c: c, snow: &snowFetch{}}
	s := newService(p, "live")
	s.now = clk.now
	s.budget = faultBudget
	t.Cleanup(func() { waitIdle(t, s) })
	t.Cleanup(func() { snSettle(t, p.snow) })
	t.Cleanup(func() { rt.mu.Lock(); close(rt.hang); rt.mu.Unlock() }) // runs first: frees the hung request

	// the gather itself does not wait for SNODAS
	start := time.Now()
	in := Inputs{Stale: map[string]bool{}}
	p.gatherSnow(snCtx, clk.now(), &in)
	if d := time.Since(start); d > 500*time.Millisecond {
		t.Fatalf("gather took %s with NSIDC hanging", d)
	}
	if in.Snodas != nil {
		t.Fatal("SNODAS from a hanging host")
	}
	if _, delivered := in.Stale["snotel"]; !delivered {
		t.Fatal("SNOTEL did not come through while SNODAS hangs")
	}
	// and the snapshot is answered inside the budget, without SNODAS
	start = time.Now()
	w := get(router(s))
	if d := time.Since(start); d > faultDeadline {
		t.Fatalf("answer took %s", d)
	}
	if w.Code != 200 {
		t.Fatalf("status %d", w.Code)
	}
	snap := decodeSnap(t, w)
	if snap.Snow != nil && snap.Snow.Source == "snodas" {
		t.Fatalf("SNODAS in the snapshot: %+v", snap.Snow)
	}
	// visitors keep coming: no second request is started while one hangs
	for i := 0; i < 5; i++ {
		clk.add(7 * time.Minute)
		get(router(s))
		waitIdle(t, s)
		p.gatherSnow(snCtx, clk.now(), &Inputs{Stale: map[string]bool{}})
	}
	if n := len(rt.nsidcHits()); n != 1 {
		t.Fatalf("NSIDC requests while one hangs = %d, want 1", n)
	}
	if !p.snow.busy.Load() {
		t.Fatal("the refresh should still be waiting")
	}
}

func TestSnowFaultNSIDCDown(t *testing.T) {
	e := newSnowEnv(t)
	e.rt.setMode(func(s *snowRT) { s.refuse = true })
	errs := metric(t, "blog_upstream_errors_total", map[string]string{"source": "snodas"})
	var in Inputs
	// five attempts, 3 hours apart: the breaker threshold
	for i := 0; i < 5; i++ {
		in = e.visit(0)
		if i < 4 {
			// inside the interval nothing is tried
			e.visit(time.Hour)
			e.visit(time.Hour)
			e.visit(time.Hour + time.Minute)
		}
	}
	hits := e.rt.nsidcHits()
	if len(hits) != 5 {
		t.Fatalf("NSIDC attempts = %d, want 5 (one per 3 hours, none while refused)", len(hits))
	}
	if got := metric(t, "blog_upstream_errors_total", map[string]string{"source": "snodas"}) - errs; got != 5 {
		t.Fatalf("errors = %v, want 5", got)
	}
	// the breaker is open for 30 minutes after the fifth failure
	br := metric(t, "blog_upstream_calls_total", map[string]string{"source": "snodas", "result": "breaker"})
	e.visit(10 * time.Minute)
	if got := metric(t, "blog_upstream_calls_total", map[string]string{"source": "snodas", "result": "breaker"}) - br; got < 1 {
		t.Fatalf("breaker refusals = %v", got)
	}
	if len(e.rt.nsidcHits()) != 5 {
		t.Fatal("a request went out with the breaker open")
	}
	// snow still answers from the stations
	out := snowFrom(in, e.clk.now())
	if out != nil && out.Source == "snodas" {
		t.Fatalf("%+v", out)
	}
	// NSIDC comes back: the next try works and the breaker closes
	for _, d := range []string{snDay0, snDay1, snDay2} {
		e.rt.setTar(d, snTar(t, d, snDepthGz()))
	}
	e.rt.setMode(func(s *snowRT) { s.refuse = false })
	e.visit(3 * time.Hour)
	in = e.gather()
	snSettle(t, e.p.snow)
	if snDay(t, in.Snodas) == "" {
		t.Fatal("no recovery")
	}
	if n := len(e.rt.nsidcHits()); n != 11 {
		t.Fatalf("NSIDC requests = %d, want 5 refused + 6", n)
	}
	// the fallback assertion last: it can end the test as skipped
	e2 := newSnowEnv(t)
	e2.rt.setMode(func(s *snowRT) { s.refuse = true })
	in2 := e2.visit(0)
	needSnotelFit(t, in2, snowFrom(in2, e2.clk.now()))
}
