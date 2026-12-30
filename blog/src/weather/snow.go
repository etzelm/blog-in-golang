package weather

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"time"

	"github.com/etzelm/blog-in-golang/src/upstream"
	"github.com/etzelm/blog-in-golang/src/weather/snow"
)

// Snow on the ground: NOAA SNODAS daily snow depth (model output) from the
// NSIDC archive, and NRCS SNOTEL hourly depth at the stations in the box as
// a fallback and a cross-check. Terms and limits: DATA-SOURCES.md.

const (
	hostNSIDC = "noaadata.apps.nsidc.org"
	hostAWDB  = "wcc.sc.egov.usda.gov"
	// One tar per day with 8 national products; we read only the depth
	// member with range requests (weather/snow.Find).
	urlSnodas = "https://" + hostNSIDC + "/NOAA/G02158/masked/%04d/%02d_%s/SNODAS_%04d%02d%02d.tar"
	// All stations in one call, hourly depth for the last 6 hours (station
	// local standard time).
	urlSnotel = "https://" + hostAWDB + "/awdbRestApi/services/v1/data?stationTriplets=%s&elements=SNWD&duration=HOURLY&beginDate=%s&endDate=%s"
)

var (
	// SNODAS: one file per day (posted about 14:00 UTC) that does not change
	// once posted, so a stored day is never asked for again. A new day costs
	// one header walk: 6 range requests, about 4 MB (snow.Find). A day that
	// is not there yet is tried again after 3 hours at the earliest, and a
	// retry of the same day is conditional. The ceiling of 6 an hour holds
	// exactly one walk; a normal day is 6 to 8 requests.
	srcSnodas = &upstream.Source{
		Name: "snodas", Hosts: []string{hostNSIDC},
		MinInterval:   3 * time.Hour,
		MaxStale:      72 * time.Hour, // three days: one missing file is bridged, then SNOTEL
		Timeout:       90 * time.Second,
		MaxBytes:      32 << 20, // the whole tar, if the server ignores Range (16 to 22 MB)
		HourlyCeiling: 6,
		Ranged:        rangedSnodas,
	}
	// SNOTEL hourly values arrive about an hour late; one call for all nine
	// stations, at most twice an hour.
	srcSnotel = &upstream.Source{
		Name: "snotel", Hosts: []string{hostAWDB},
		MinInterval: time.Hour,
		MaxStale:    6 * time.Hour,
		Timeout:     15 * time.Second, MaxBytes: 512 << 10,
		HourlyCeiling: 2,
		Accept:        "application/json",
		Decode:        decodeSnotel,
	}
)

// storedBox is the fetch layer's stored form of a SNODAS box.
type storedBox struct {
	Valid time.Time `json:"valid"`
	MM    []byte    `json:"mm"` // big-endian int16 per cell, -1 = no data
}

func rangedSnodas(r *upstream.Ranger) ([]byte, error) {
	h, data, err := snow.Find(r, snow.IsDepth)
	if err != nil {
		return nil, err
	}
	valid, err := snow.ValidTime(h.Name)
	if err != nil {
		return nil, err
	}
	box, err := snow.DecodeBox(data, valid)
	if err != nil {
		return nil, err
	}
	return encodeBox(box)
}

func encodeBox(b *snow.Box) ([]byte, error) {
	mm := make([]byte, len(b.MM)*2)
	for i, v := range b.MM {
		binary.BigEndian.PutUint16(mm[i*2:], uint16(v))
	}
	return json.Marshal(storedBox{Valid: b.Valid, MM: mm})
}

func decodeBox(body []byte) (*snow.Box, error) {
	var s storedBox
	if err := json.Unmarshal(body, &s); err != nil {
		return nil, err
	}
	if len(s.MM) != snow.BoxRows*snow.BoxCols*2 || s.Valid.IsZero() {
		return nil, errors.New("weather: stored snow box has the wrong size")
	}
	b := snow.NewBox(s.Valid)
	for i := range b.MM {
		b.MM[i] = int16(binary.BigEndian.Uint16(s.MM[i*2:]))
	}
	return b, nil
}

var monthAbbr = [...]string{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"}

// snodasPosted: the day's tar is posted about 14:00 UTC; before 15:00 UTC
// we ask for the day before.
const snodasPosted = 15 * time.Hour

// snodasDay is the newest day whose tar should exist at now: its URL and
// the version (YYYYMMDD) the fetch layer keys it by.
func snodasDay(now time.Time) (string, string) {
	d := now.UTC().Add(-snodasPosted)
	y, m, day := d.Date()
	return fmt.Sprintf(urlSnodas, y, int(m), monthAbbr[m-1], y, int(m), day), fmt.Sprintf("%04d%02d%02d", y, int(m), day)
}

func snotelURL(now time.Time) string {
	end := now.In(snotelZone).Truncate(time.Hour)
	f := func(t time.Time) string { return strings.ReplaceAll(t.Format("2006-01-02 15:04"), " ", "%20") }
	return fmt.Sprintf(urlSnotel, snow.Triplets(), f(end.Add(-snow.MaxReadingAge)), f(end))
}

// snotelZone: AWDB takes and gives station local standard time.
var snotelZone = time.FixedZone("PST", -8*3600)

// withTemps adds air temperature, and the high sites that report it, to the
// SNOTEL call: still one request, for inversion.go.
func withTemps(u string) string {
	u = strings.Replace(u, "stationTriplets="+snow.Triplets(), "stationTriplets="+snow.TempTriplets(), 1)
	return strings.Replace(u, "elements=SNWD&", "elements=SNWD,TOBS&", 1)
}

// storedSnotel is the fetch layer's stored form of one AWDB answer.
type storedSnotel struct {
	Depth []snow.Reading `json:"depth"`
	Temps []snow.Temp    `json:"temps,omitempty"`
}

// decodeSnotel keeps the latest valid reading per station (ages are
// checked when the snapshot is built).
func decodeSnotel(body []byte) ([]byte, error) {
	rs, err := snow.ParseSnotel(body, time.Time{})
	if err != nil {
		return nil, err
	}
	temps, err := snow.ParseSnotelTemps(body)
	if err != nil {
		return nil, err
	}
	return json.Marshal(storedSnotel{Depth: rs, Temps: temps})
}

// decodeStoredSnotel also reads the depth-only array an earlier release left
// in the disk cache.
func decodeStoredSnotel(body []byte) (storedSnotel, bool) {
	var s storedSnotel
	if json.Unmarshal(body, &s) == nil {
		return s, true
	}
	err := json.Unmarshal(body, &s.Depth)
	return s, err == nil
}

// snowFetch is the live snow input: SNODAS from the cache at once, with a
// detached refresh (a ranged fetch can outlast the snapshot build), and
// SNOTEL through the cache as usual.
type snowFetch struct {
	busy atomic.Bool
}

// gatherSnow does nothing when the provider's snow is off (p.snow nil:
// WEATHER_SNOW=off, or a test provider built without it).
func (p liveProvider) gatherSnow(ctx context.Context, now time.Time, in *Inputs) {
	if p.snow == nil {
		return
	}
	u, day := snodasDay(now)
	if p.snow.busy.CompareAndSwap(false, true) {
		go func() {
			defer p.snow.busy.Store(false)
			rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), srcSnodas.Timeout+5*time.Second)
			defer cancel()
			p.c.GetVersion(rctx, srcSnodas, "box", u, day)
		}()
	}
	if r, err := p.c.GetVersion(upstream.CacheOnly(ctx), srcSnodas, "box", u, day); err == nil {
		if b, err := decodeBox(r.Body); err == nil {
			in.Snodas, in.Stale["snodas"] = b, r.Stale
		}
	}
	su := snotelURL(now)
	if p.inversion {
		su = withTemps(su)
	}
	if r, err := p.c.Get(ctx, srcSnotel, "box", su); err == nil {
		if s, ok := decodeStoredSnotel(r.Body); ok {
			in.Snotel, in.Stale["snotel"] = s.Depth, r.Stale
			if p.inversion {
				in.SnotelTemps = s.Temps
			}
		}
	}
}

// maxSnodasAge: a model day older than this is not shown (normally the
// newest is about 35 hours old when the next one arrives).
const maxSnodasAge = 80 * time.Hour

// SnowOut is snow on the ground in the snapshot. Source "snodas": a depth
// grid; "snotel": a fit of depth against elevation from the stations.
type SnowOut struct {
	Source string      `json:"source"`
	Date   string      `json:"date,omitempty"` // SNODAS model day, YYYY-MM-DD (UTC)
	Time   time.Time   `json:"time"`           // model time, or the newest station reading
	Rows   int         `json:"rows,omitempty"`
	Cols   int         `json:"cols,omitempty"`
	North  float64     `json:"north,omitempty"`
	West   float64     `json:"west,omitempty"`
	Step   float64     `json:"step,omitempty"`
	Depth  []byte      `json:"depth,omitempty"` // base64; see SnowMMPerCode
	Fit    *snow.Fit   `json:"fit,omitempty"`
	Check  *snow.Check `json:"check,omitempty"` // SNODAS against the stations
	Stale  bool        `json:"stale"`
	Credit string      `json:"credit"`
}

// Depth codes: SnowMMPerCode mm per step up to 254 (2.54 m and deeper),
// SnowNoData where the model has no value.
const (
	SnowMMPerCode = 10
	SnowNoData    = 255
)

const (
	creditSnodas = "Snow depth: NOAA NWS NOHRSC SNODAS via NSIDC (doi:10.7265/N5TB14TC). Model output, not an observation."
	creditSnotel = "Snow depth: USDA NRCS SNOTEL stations, provisional data, fitted to elevation."
)

func snowFrom(in Inputs, now time.Time) *SnowOut {
	var rs []snow.Reading
	for _, r := range in.Snotel {
		if now.Sub(r.Time) <= snow.MaxReadingAge && !r.Time.After(now.Add(maxFuture)) {
			rs = append(rs, r)
		}
	}
	if b := in.Snodas; b != nil && now.Sub(b.Valid) <= maxSnodasAge && !b.Valid.After(now.Add(maxFuture)) {
		out := &SnowOut{Source: "snodas", Date: b.Valid.UTC().Format("2006-01-02"), Time: b.Valid.UTC(),
			Rows: b.Rows, Cols: b.Cols, North: b.North, West: b.West, Step: b.Step,
			Depth: make([]byte, len(b.MM)), Stale: in.Stale["snodas"], Credit: creditSnodas}
		for i, v := range b.MM {
			switch {
			case v < 0:
				out.Depth[i] = SnowNoData
			default:
				out.Depth[i] = byte(min(254, (int(v)+SnowMMPerCode/2)/SnowMMPerCode))
			}
		}
		if c, ok := snow.Compare(b, rs); ok {
			out.Check = &c
		}
		return out
	}
	if f, ok := snow.FitDepth(rs); ok {
		t := rs[0].Time
		for _, r := range rs {
			if r.Time.After(t) {
				t = r.Time
			}
		}
		return &SnowOut{Source: "snotel", Time: t, Fit: &f, Stale: in.Stale["snotel"], Credit: creditSnotel}
	}
	return nil
}
