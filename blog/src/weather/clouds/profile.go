package clouds

import (
	"math"
	"sort"
	"time"
)

// Level is one height of the forecast profile.
type Level struct {
	M    float64 // height above sea level
	K    float64 // temperature
	RH   float64 // relative humidity, percent (over ice where it is cold)
	U, V float64 // wind toward the east and the north, m/s
}

// Profile is the air over one place, lowest level first.
type Profile struct {
	Valid  time.Time
	Levels []Level
}

// At interpolates; outside the levels it keeps the end values.
func (p *Profile) At(m float64) Level {
	l := p.Levels
	i := sort.Search(len(l), func(i int) bool { return l[i].M >= m })
	if i == 0 {
		return l[0]
	}
	if i == len(l) {
		return l[len(l)-1]
	}
	a, b := l[i-1], l[i]
	k := (m - a.M) / (b.M - a.M)
	mix := func(x, y float64) float64 { return x + (y-x)*k }
	return Level{M: m, K: mix(a.K, b.K), RH: mix(a.RH, b.RH), U: mix(a.U, b.U), V: mix(a.V, b.V)}
}

// Ok reports whether the profile can be used: rising heights that cover the
// layer clouds live in, and values the air can have.
func (p *Profile) Ok() bool {
	if p == nil || len(p.Levels) < 4 {
		return false
	}
	for i, l := range p.Levels {
		if !(l.K > 170 && l.K < 330 && l.RH >= 0 && l.RH <= 150 && math.Hypot(l.U, l.V) < 130 && l.M > -500 && l.M < 25000) {
			return false
		}
		if i > 0 && l.M <= p.Levels[i-1].M {
			return false
		}
	}
	return p.Levels[0].M < 3000 && p.Levels[len(p.Levels)-1].M > 7000
}

// MoistBase is the lowest height above from (m) where the air is close to
// saturated: the forecast's cloud base where no airport reports one.
func (p *Profile) MoistBase(from, rh float64) (float64, bool) {
	for m := from; m < 9000; m += 50 {
		if p.At(m).RH >= rh {
			return m, true
		}
	}
	return 0, false
}

// cap is the cloud the range makes by itself: the height from which the air
// that comes to it is moist (over the foothills), and how sure that is, 0 to 1,
// by the humidity at the height of the summits.
func (p *Profile) cap() (base, sure float64) {
	base, ok := p.MoistBase(1700, 90)
	if !ok || base > 2800 {
		return 0, 0
	}
	return base, ramp(84, 93, (p.At(2400).RH+p.At(2700).RH+p.At(3000).RH)/3)
}

const gravity = 9.81

// Waves describes how well the wind and the layering of the air over the
// crest support standing waves in the lee of the Cascades.
type Waves struct {
	Speed   float64 // wind at the crest, m/s
	Across  float64 // its part across the range (from the west), m/s
	N       float64 // Brunt-Vaisala frequency from 2.5 to 5.5 km, 1/s
	LengthM float64 // the wavelength U/N gives, m
	K       float64 // 0 none .. 1 well supported
}

func ramp(a, b, x float64) float64 { return math.Max(0, math.Min(1, (x-a)/(b-a))) }

// LeeWaves judges the profile upstream of the crest. The rules of thumb for
// lens clouds: a strong wind at the summits that does not weaken above them,
// and stable air. The Sisters are single cones, so a wind along the range makes
// waves too, but weaker ones.
func LeeWaves(p *Profile) Waves {
	lo, hi := p.At(2500), p.At(5500)
	// potential temperature by the dry lapse rate
	theta := func(l Level) float64 { return l.K + gravity/1004*l.M }
	n2 := gravity / ((theta(lo) + theta(hi)) / 2) * (theta(hi) - theta(lo)) / (hi.M - lo.M)
	w := Waves{N: math.Sqrt(math.Max(0, n2))}
	c := p.At(3100)
	w.Speed, w.Across = math.Hypot(c.U, c.V), c.U
	up := math.Hypot(hi.U, hi.V)
	if w.N > 0.002 {
		w.LengthM = 2 * math.Pi * w.Speed / w.N
	}
	eff := math.Hypot(math.Max(0, w.Across), 0.6*c.V)
	w.K = ramp(9, 16, eff) * ramp(0.006, 0.010, w.N) * ramp(0.7, 1.0, up/math.Max(w.Speed, 1))
	return w
}

// SunAlt is the sun's height in degrees at a place, to a few hundredths.
func SunAlt(t time.Time, lat, lon float64) float64 {
	const r = rad
	d := float64(t.Unix())/86400 + 2440587.5 - 2451545
	g, q := (357.529+0.98560028*d)*r, 280.459+0.98564736*d
	l := (q + 1.915*math.Sin(g) + 0.02*math.Sin(2*g)) * r
	e := 23.439 * r
	ra, dec := math.Atan2(math.Cos(e)*math.Sin(l), math.Cos(l)), math.Asin(math.Sin(e)*math.Sin(l))
	ha := (280.46061837+360.98564736629*d+lon)*r - ra
	return math.Asin(math.Sin(lat*r)*math.Sin(dec)+math.Cos(lat*r)*math.Cos(dec)*math.Cos(ha)) / r
}
