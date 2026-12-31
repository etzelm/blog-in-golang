package clouds

import (
	"bytes"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/grib2"
)

// The forecast profile: NOAA's GFS on the 1 degree grid, two points: over Bend
// and west of the crest. The files step by 3 hours; the two steps around a
// moment are blended.
var (
	placeBend   = grib2.Point{Lat: 44.05, Lon: -121.3}
	placeUpwind = grib2.Point{Lat: 43.9, Lon: -122.3}
	levelsMb    = []string{"925 mb", "850 mb", "800 mb", "750 mb", "700 mb", "650 mb", "600 mb", "550 mb", "500 mb", "450 mb", "400 mb", "350 mb", "300 mb", "250 mb", "200 mb"}
	gfsVars     = []struct {
		name string
		p    grib2.Product
	}{
		{"HGT", grib2.Product{Discipline: 0, Category: 3, Number: 5}},
		{"TMP", grib2.Product{Discipline: 0, Category: 0, Number: 0}},
		{"RH", grib2.Product{Discipline: 0, Category: 1, Number: 1}},
		{"UGRD", grib2.Product{Discipline: 0, Category: 2, Number: 2}},
		{"VGRD", grib2.Product{Discipline: 0, Category: 2, Number: 3}},
	}
)

var errProfile = errors.New("clouds: unusable forecast profile")

// ReadProfiles reads both profiles from one GFS file: idx is its index, get
// reads a byte range. Neighbouring fields are fetched together.
func ReadProfiles(idx []byte, get func(off, n int64) ([]byte, error)) (bend, upwind *Profile, err error) {
	x, err := grib2.ParseIndex(bytes.NewReader(idx))
	if err != nil {
		return nil, nil, err
	}
	pts := []grib2.Point{placeBend, placeUpwind}
	out := []*Profile{{}, {}}
	for _, level := range levelsMb {
		var rec [5]grib2.IndexRecord
		for i, v := range gfsVars {
			r, ok := x.Find(v.name, level)
			if !ok || r.Length <= 0 || r.Length > 1<<20 {
				return nil, nil, fmt.Errorf("clouds: %s at %s: %w", v.name, level, errProfile)
			}
			rec[i] = r
		}
		var val [5][]float64
		for _, g := range [][2]int{{0, 3}, {3, 5}} {
			from := rec[g[0]].Offset
			last := rec[g[1]-1]
			n := last.Offset + last.Length - from
			if n <= 0 || n > 4<<20 {
				return nil, nil, errProfile
			}
			b, err := get(from, n)
			if err != nil {
				return nil, nil, err
			}
			for i := g[0]; i < g[1]; i++ {
				o := rec[i].Offset - from
				if o < 0 || o+rec[i].Length > int64(len(b)) {
					return nil, nil, errProfile
				}
				pv, err := grib2.DecodePoints(b[o:o+rec[i].Length], gfsVars[i].p, pts)
				if err != nil {
					return nil, nil, err
				}
				val[i] = pv.Values
				for _, p := range out {
					p.Valid = pv.RefTime.Add(pv.Forecast)
				}
			}
		}
		for k, p := range out {
			p.Levels = append(p.Levels, Level{M: val[0][k], K: val[1][k], RH: math.Max(0, val[2][k]), U: val[3][k], V: val[4][k]})
		}
	}
	if !out[0].Ok() || !out[1].Ok() {
		return nil, nil, errProfile
	}
	return out[0], out[1], nil
}

// GFSAt names the two files around a moment: the newest cycle that is surely
// complete (they take up to five hours to appear) and the steps before and after.
func GFSAt(t time.Time) (cycle time.Time, before, after int) {
	cycle = t.UTC().Add(-5*time.Hour - 30*time.Minute).Truncate(6 * time.Hour)
	h := int(t.Sub(cycle).Hours()) / 3 * 3
	return cycle, h, h + 3
}

// GFSKey is a file's key in the noaa-gfs-bdp-pds bucket.
func GFSKey(cycle time.Time, step int) string {
	return fmt.Sprintf("gfs.%s/%02d/atmos/gfs.t%02dz.pgrb2.1p00.f%03d", cycle.Format("20060102"), cycle.Hour(), cycle.Hour(), step)
}

// Blend is the profile at t between two steps of the forecast.
func Blend(a, b *Profile, t time.Time) *Profile {
	if a == nil || b == nil || len(a.Levels) != len(b.Levels) || !b.Valid.After(a.Valid) {
		return a
	}
	k := math.Max(0, math.Min(1, t.Sub(a.Valid).Seconds()/b.Valid.Sub(a.Valid).Seconds()))
	out := &Profile{Valid: t}
	mix := func(x, y float64) float64 { return x + (y-x)*k }
	for i, p := range a.Levels {
		q := b.Levels[i]
		out.Levels = append(out.Levels, Level{M: mix(p.M, q.M), K: mix(p.K, q.K), RH: mix(p.RH, q.RH), U: mix(p.U, q.U), V: mix(p.V, q.V)})
	}
	return out
}
