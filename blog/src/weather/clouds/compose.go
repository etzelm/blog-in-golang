package clouds

import (
	"math"
	"slices"
	"time"
)

// The grid: N x N cells around a point between Bend and the crest, in the
// terrain's own flat frame (km east and north of Lon0, Lat0; the wide height
// grid's header). Cells are 1.1 km wide in the middle and grow to about 8 km at
// the edge, 224 km out: near clouds are seen from close by, far ones only show
// as a band over the horizon.
const (
	N      = 128
	HalfKm = 224.0
	MidX   = 6.0
	MidN   = 0.0
	Lon0   = -121.62
	Lat0   = 44.07
	warp   = 2.6
	kmRad  = 6371.0088 * rad
)

// LatLon turns grid km into degrees.
func LatLon(x, n float64) (lat, lon float64) {
	return Lat0 + n/kmRad, Lon0 + x/(kmRad*math.Cos(Lat0*rad))
}

// Km turns degrees into grid km.
func Km(lat, lon float64) (x, n float64) {
	return (lon - Lon0) * kmRad * math.Cos(Lat0*rad), (lat - Lat0) * kmRad
}

// Axis is the distance (km) from the middle of cell i along either axis.
func Axis(i int) float64 {
	u := (float64(i)+0.5)/N*2 - 1
	return HalfKm * math.Sinh(warp*u) / math.Sinh(warp)
}

// Station is what one airport says about the clouds above it.
type Station struct {
	ID        string
	Lat, Lon  float64
	Layers    []Reported
	ClearUpTo float64 // no cloud below this height (m above sea level); 0 = not known
}

// Reported is one cloud layer of an airport report.
type Reported struct {
	Cover float64 // 0..1
	BaseM float64 // above sea level
}

// Input is everything one grid is made from. Air (over Bend) and Upwind
// (west of the crest) are forecasts; Depth and Vis of the scan count by day.
type Input struct {
	Scan        *Scan
	Stations    []Station
	Air, Upwind *Profile
	SunAlt      float64 // degrees at Bend, at the time of the scan
}

// Cell is one column of one layer.
type Cell struct {
	TopM, BaseM float32
	Tau         float32 // optical depth, straight down; 0 = no cloud
}

// Layer is one of the two layers of the grid.
type Layer struct {
	Cells []Cell
	// Ice is the share of the cloud that is ice, Broken how far it is made of
	// separate cells (0 sheet .. 1 cumulus), Wave how far it is a standing wave.
	Ice, Broken, Wave float64
	// Split is how far its thin parts are small clouds with gaps, by the 0.5 km
	// picture, and not a veil.
	Split float64
	U, V  float64 // wind at its height, m/s
	From  string  // where its base comes from
}

// Field is the result: the layer the satellite sees and, where something says
// there is one, a lower layer beneath it.
type Field struct {
	Time   time.Time
	Upper  Layer
	Lower  Layer
	Cover  float64 // share of the inner area under any cloud
	Waves  Waves
	Night  bool
	Notes  []string
	Report string // the station whose base is used
}

const (
	cloudyProb = 0.5
	opaque     = 0.93  // infrared emissivity from which nothing below shows
	iceTopK    = 263   // no cloud top warmer than -10 C is all ice
	nightDepth = 16    // optical depth given to opaque cloud at night (assumed)
	maxDepth   = 90    // the product's upper values are noise at low sun
	lowTopM    = 4600  // a liquid top below this is the low layer itself
	lowSeenM   = 4500  // about where the top of a low layer under a high one is
	crestX     = -12.0 // km: west of the summits another air mass begins
	overheadKm = 12.0  // how far it is still as good as straight up
	crestKm    = 9.0   // how far from the crest line its own cloud reaches
	summitM    = 3100  // the Sisters
	hiddenKm   = 90.0  // the same in the dark under high cloud, where nothing says that it ends
	stationKm  = 32.0  // how far an airport's layer is taken to reach
)

// planck is the band 13 radiance (relative) for a temperature: 10.35 um.
func planck(k float64) float64 { return 1 / (math.Exp(1390.2/k) - 1) }

// Thickness is how deep a cloud with this optical depth and top temperature
// usually is, in metres: the fits of Minnis et al. (CERES Edition 2, IEEE TGRS
// 49, 4374, 2011), liquid above 275 K, ice below 245 K, mixed between.
func Thickness(tau, topK float64) float64 {
	if tau <= 0 {
		return 0
	}
	liquid := 0.085 * math.Sqrt(tau)
	if tau > 1 {
		liquid = math.Max(liquid, 0.39*math.Log(tau)-0.01)
	}
	ice := 7.2 - 0.024*topK + 0.95*math.Log(tau)
	k := ramp(245, 275, topK)
	return 1000 * math.Max(0.12, liquid*k+math.Max(0.02, ice)*(1-k))
}

type column struct {
	top, tau, upTau float64 // tau is the whole column's
	x, y            float64 // the scan angle it is seen at
	opaque          bool
	ice             float64
}

// see follows the satellite's line of sight down to the first cloud top over a
// point: the highest height at which the pixel seen there reports a top at or
// above it. This undoes the sideways shift of high clouds.
func (in *Input) see(lat, lon float64) (column, bool) {
	s := in.Scan
	for h := maxTopM; h >= 500; h -= 200 {
		x, y := scanAngle(lat, lon, h)
		if p := s.Prob.at(x, y); !(p >= cloudyProb) {
			continue
		}
		top := s.Top.at(x, y)
		if math.IsNaN(top) || top < 300 {
			// cloudy, but no height: where the air is as cold as the cloud
			top = in.heightOf(s.IR.at(x, y))
		}
		if !(top >= h) {
			continue
		}
		if s.Phase.at(x, y) == 4 && in.Air.At(top).K > iceTopK {
			top = in.cirrus(x, y, top)
		}
		// neighbours at about the same height smooth the steps between pixels
		t := s.Top.smooth(x, y, func(v float64) float64 {
			if math.Abs(v-top) > 1200 {
				return math.NaN()
			}
			return v
		})
		if !math.IsNaN(t) {
			top = t
		}
		c := column{top: top, x: x, y: y}
		in.depth(&c, lat, lon)
		return c, true
	}
	return column{}, false
}

// cirrus gives a height to ice cloud that the satellite puts where the air is
// too warm for it: thin cirrus lets the land's warmth through, and beside pixels
// placed right it would hang down in walls. It takes the mean height of the ice
// round it, else the moistest air high up.
func (in *Input) cirrus(x, y, top float64) float64 {
	s := in.Scan
	sum, w := 0.0, 0.0
	for r := 1.0; r <= 4 && w < 6; r++ {
		for i := -r; i <= r; i++ {
			for j := -r; j <= r; j++ {
				if math.Max(math.Abs(i), math.Abs(j)) < r {
					continue
				}
				px, py := x+j*2*s.Top.DX, y+i*2*s.Top.DY
				if t := s.Top.at(px, py); s.Phase.at(px, py) == 4 && t > 300 && in.Air.At(t).K <= iceTopK {
					sum += t
					w++
				}
			}
		}
	}
	if w > 0 {
		return sum / w
	}
	best := 0.0
	for m := 6000.0; m <= 11000; m += 250 {
		if rh := in.Air.At(m).RH; rh > best && in.Air.At(m).K <= iceTopK {
			best, top = rh, m
		}
	}
	return top
}

func (in *Input) heightOf(k float64) float64 {
	if math.IsNaN(k) {
		return math.NaN()
	}
	for m := 12000.0; m > 800; m -= 100 {
		if in.Air.At(m).K >= k {
			return m
		}
	}
	return 800
}

// depth works out how much light the column stops, and how much of that the
// cold top layer does by itself: thin cirrus lets the warm ground through in
// the infrared, thick cloud does not.
func (in *Input) depth(c *column, lat, lon float64) {
	s := in.Scan
	air := in.Air
	if x, _ := Km(lat, lon); x < crestX {
		air = in.Upwind
	}
	topK := air.At(c.top).K
	c.ice = ramp(258, 238, topK)
	if p := s.Phase.at(c.x, c.y); !math.IsNaN(p) {
		c.ice = []float64{0, 0, 0.1, 0.6, 1, 0.5}[int(math.Max(0, math.Min(5, p)))]
	}
	ground := planck(air.At(1300).K)
	bt := s.IR.smooth(c.x, c.y, func(v float64) float64 { return v })
	eps := math.NaN()
	if !math.IsNaN(bt) && ground > planck(topK)*1.05 {
		eps = (ground - planck(bt)) / (ground - planck(topK))
	}
	// visible optical depth is about twice the infrared absorption
	ir := math.NaN()
	if !math.IsNaN(eps) {
		ir = -2 * zenithCos(lat, lon) * math.Log(1-math.Max(0.01, math.Min(0.985, eps)))
	}
	c.opaque = eps >= opaque || math.IsNaN(eps)
	vis := math.NaN()
	if in.day() {
		// averaged as the light it stops, not as a number
		vis = s.Depth.smooth(c.x, c.y, func(v float64) float64 { return math.Log1p(math.Min(maxDepth, v)) })
		vis = math.Expm1(vis)
	}
	switch {
	case math.IsNaN(vis) && math.IsNaN(ir):
		c.tau = 1
	case math.IsNaN(vis):
		// no sharp line between what lets some warmth through and what lets none
		c.tau = ir * math.Pow(nightDepth/5, ramp(0.85, 0.985, eps))
	case math.IsNaN(ir):
		c.tau = vis
	default:
		c.tau = math.Max(vis, math.Min(ir, 3)*0.5)
	}
	// only ice is that faint at a real depth of 1: a sheet of stratus lit by a low
	// sun is hardly brighter than the land and still hides it
	c.tau += (in.dark(c.x, c.y, c.tau) - c.tau) * c.ice
	c.upTau = c.tau
	if !c.opaque && !math.IsNaN(ir) && !math.IsNaN(vis) {
		c.upTau = math.Min(c.tau, ir)
	}
}

// dark keeps the depth to what the picture itself allows. The product gives thin
// cirrus a depth near 1 even where the land shows as dark as with nothing over
// it. The air alone sends back 2 percent of the sunlight, bare land here about
// 12 percent of what falls on it (forest; sagebrush more), and ice cloud adds
// about 0.04 for each unit of depth (one scattering, seen at 53 degrees).
func (in *Input) dark(x, y, tau float64) float64 {
	if !in.day() || in.Scan.Vis == nil || in.SunAlt < 8 {
		return tau
	}
	r := in.Scan.Vis.smooth(x, y, func(v float64) float64 { return v })
	if math.IsNaN(r) {
		return tau
	}
	most := math.Max(0.03, (r-0.02-0.12*math.Sin(in.SunAlt*math.Pi/180))/0.04)
	return math.Min(tau, most+(tau-most)*ramp(0.8, 1.6, most))
}

// The optical depth from sunlight is not used with the sun under 5 degrees.
func (in *Input) day() bool { return in.SunAlt > 5 && in.Scan.Depth != nil }

// detail is how much brighter than its surroundings the cloud is at 0.5 km:
// the structure the 2 km products cannot show. 1 without daylight.
func (in *Input) detail(c column) float64 {
	v := in.Scan.Vis
	if v == nil || in.SunAlt < 8 {
		return 1
	}
	same := func(x float64) float64 { return x }
	here := v.smooth(c.x, c.y, same)
	sum, n := 0.0, 0.0
	for i := -2.0; i <= 2; i++ {
		for j := -2.0; j <= 2; j++ {
			if w := v.at(c.x+j*2.5*v.DX, c.y+i*2.5*v.DY); !math.IsNaN(w) {
				sum += w
				n++
			}
		}
	}
	if math.IsNaN(here) || n < 12 || sum <= 0 {
		return 1
	}
	return math.Max(0.45, math.Min(2.2, math.Pow(here/(sum/n), 1.6)))
}

// lowest is the station's lowest layer that covers three eighths or more, or
// its lowest one at all.
// uneven is how much the brightness of the 0.5 km picture varies over 2.5 km
// round a column, about its slope there and as a share of its mean: about 0.1 in
// a sheet of stratus, 0.3 and more where small clouds have gaps between them.
// NaN without daylight.
func (in *Input) uneven(c column) float64 {
	v := in.Scan.Vis
	if v == nil || in.SunAlt < 8 {
		return math.NaN()
	}
	sum, sq, ew, ns := 0.0, 0.0, 0.0, 0.0
	for i := -2.0; i <= 2; i++ {
		for j := -2.0; j <= 2; j++ {
			w := v.at(c.x+j*v.DX, c.y+i*v.DY)
			sum += w
			sq += w * w
			ew += j * w
			ns += i * w
		}
	}
	m := sum / 25
	return math.Sqrt(math.Max(0, (sq-(ew*ew+ns*ns)/50)/25-m*m)) / m
}

func (s Station) lowest() (Reported, bool) {
	l := slices.Clone(s.Layers)
	if len(l) == 0 {
		return Reported{}, false
	}
	slices.SortFunc(l, func(a, b Reported) int { return int(a.BaseM - b.BaseM) })
	for _, r := range l {
		if r.Cover >= 0.4 {
			return r, true
		}
	}
	return l[0], true
}

// Compose makes the grid. Pure: everything comes from Input.
func Compose(in Input) *Field {
	f := &Field{Time: in.Scan.Time, Night: !in.day(), Waves: LeeWaves(in.Upwind)}
	f.Upper.Cells, f.Lower.Cells = make([]Cell, N*N), make([]Cell, N*N)
	type low struct {
		x, n float64
		r    Reported
		hang float64
	}
	// nothing hangs below this height at a place, by its airport
	type under struct{ x, n, m, near, far float64 }
	var lows []low
	var floors []under
	for _, s := range in.Stations {
		x, n := Km(s.Lat, s.Lon)
		if r, ok := s.lowest(); ok {
			lows = append(lows, low{x: x, n: n, r: r})
			base := r.BaseM
			for _, l := range s.Layers {
				base = min(base, l.BaseM)
			}
			floors = append(floors, under{x, n, base - 50, 25, 45})
			if f.Report == "" {
				f.Report = s.ID
			}
		} else if s.ClearUpTo > 0 {
			floors = append(floors, under{x, n, s.ClearUpTo, 35, 55})
		}
	}
	westBase, westOk := in.Upwind.MoistBase(900, 90)
	crestBase, onCrest := in.Upwind.cap()
	var ices, covers, tops, lowTops, inner, rough []float64
	cols, seen, rests := make([]column, N*N), make([]bool, N*N), make([]float64, N*N)
	for i := range cols {
		lat, lon := LatLon(MidX+Axis(i%N), MidN-Axis(i/N))
		cols[i], seen[i] = in.see(lat, lon)
		if seen[i] && !(cols[i].top < lowTopM && cols[i].ice < 0.5) {
			// the low layer is seen in another pixel than the high one over it: the
			// line of sight to it leans less far
			low := column{top: cols[i].top}
			low.x, low.y = scanAngle(lat, lon, lowSeenM)
			in.depth(&low, lat, lon)
			rests[i] = low.tau - low.upTau
		}
	}
	// what is left under the cold layer is a small difference of two large
	// numbers: only its mean over some pixels says anything
	even(rests, 3)
	// how open the sky is round a place, over some 10 km: a deck thins toward its
	// edge, the low part of it first
	gaps := make([]float64, N*N)
	for i, c := range cols {
		if in.day() && (!seen[i] || c.tau < 3) {
			gaps[i] = 1
		}
	}
	even(gaps, 8)
	for k, l := range lows {
		i := cellAt(l.x, l.n)
		lows[k].hang = in.under(cols[i], math.Max(rests[i], 9*l.r.Cover))
	}
	for row := range N {
		for col := range N {
			x, n := MidX+Axis(col), MidN-Axis(row)
			i := row*N + col
			c, ok := cols[i], seen[i]
			// what the airports know here: the nearest reports weigh most
			sw, scover, sbase := 0.0, 0.0, 0.0
			for _, l := range lows {
				w := math.Exp(-((x-l.x)*(x-l.x) + (n-l.n)*(n-l.n)) / (stationKm * stationKm))
				sw += w
				scover += w * l.r.Cover
				sbase += w * l.r.BaseM
			}
			// how far straight up from an airport it still is
			near := 0.0
			for _, l := range lows {
				near = math.Max(near, math.Exp(-((x-l.x)*(x-l.x)+(n-l.n)*(n-l.n))/(overheadKm*overheadKm)))
			}
			reach := 0.0
			if sw > 0 {
				scover, sbase = scover/sw, sbase/sw
				holds := sw
				if ok && !in.day() && (c.top >= lowTopM || c.ice >= 0.5) {
					// no light to measure depth by, and a high layer over it: a low deck
					// goes on until something says otherwise. To end it where the report
					// ends would open a clear strip along the horizon
					for _, l := range lows {
						holds = math.Max(holds, math.Exp(-((x-l.x)*(x-l.x)+(n-l.n)*(n-l.n))/(hiddenKm*hiddenKm)))
					}
				}
				reach = math.Min(1, holds*1.5) * ramp(crestX-6, crestX+6, x)
			}
			// nothing below this height round an airport: its lowest cloud, or as high
			// as it sees none. Between two airports the nearer one counts more
			floor, fw := 0.0, 0.0
			for _, l := range floors {
				d := math.Hypot(x-l.x, n-l.n)
				w := math.Exp(-d * d / (stationKm * stationKm / 9))
				floor += w * l.m * ramp(l.far, l.near, d)
				fw += w
			}
			if fw > 0 {
				floor /= fw
			}
			up, dn := &f.Upper.Cells[i], &f.Lower.Cells[i]
			rest := 0.0
			if ok {
				k := in.detail(c)
				topK := in.Air.At(c.top).K
				if c.top < lowTopM && c.ice < 0.5 {
					// the satellite sees the low layer itself
					base := c.top - Thickness(c.tau, topK)
					if reach > 0.1 {
						base += (math.Min(sbase, c.top-150) - base) * reach
					}
					// a warm thin cloud top is easily taken for a low one: where an airport
					// sees no cloud up to above that top there is none
					if floor < c.top-150 {
						*dn = Cell{float32(c.top), float32(math.Max(base, floor)), float32(c.tau * k)}
					} else if reach > 0.1 {
						// thin cloud lets the warm land through and is taken for a lower one:
						// it hangs where the airport has it
						base = math.Max(floor, sbase)
						*dn = Cell{float32(base + Thickness(c.tau, topK)), float32(base), float32(c.tau * k)}
					}
				} else {
					rest = rests[i]
					base := c.top - Thickness(c.upTau, topK)
					base = math.Max(base, floor)
					if reach > 0 {
						// a deep cloud over an airport ends at the base it reports
						base += (math.Max(base, sbase) - base) * reach
					}
					if base > c.top-120 {
						base = c.top - 120
					}
					*up = Cell{float32(c.top), float32(base), float32(c.upTau * k)}
					ices = append(ices, c.ice)
				}
			}
			// a lower layer: light stopped below the cold one, or an airport's word
			if dn.Tau == 0 {
				tau := rest * ramp(1, 4, rest)
				if reach > 0 {
					want := 9 * scover
					if ok && in.day() {
						// away from the airport the satellite has the last word: where so much
						// light comes up from the land there is no deck below
						want *= near + (1-near)*ramp(2, 6, c.tau)
					}
					tau += (math.Max(tau, want) - tau) * reach
				}
				tau *= near + (1-near)*ramp(0.35, 0.05, gaps[i])
				base, has := westBase, westOk
				if reach > 0.05 {
					if has {
						base += (sbase - base) * math.Min(1, reach*1.6)
					} else {
						base, has = sbase, true
					}
				}
				// an airport measures straight up. Away from it a low layer that has
				// thinned out hangs from the cloud over it: its base rises toward its
				// edge, and does not stay at the height reported kilometres away
				if up.Tau > 0 && reach > 0.05 {
					off, w := 0.0, 0.0
					for _, l := range lows {
						d := (x-l.x)*(x-l.x) + (n-l.n)*(n-l.n)
						off += math.Exp(-d/(stationKm*stationKm)) * l.hang
						w += math.Exp(-d / (stationKm * stationKm))
					}
					// counted from what the same sum gives over the airport itself
					hang := sbase + in.under(c, tau) - off/w
					// over the crest cloud sits on the mountains instead
					base += math.Max(0, hang-base) * (1 - near) * ramp(crestX+4, crestX+14, x)
				}
				// the cold layer comes down to where the low one is: one cloud from there
				// to the top. Shared between the two, so that neither has a hole here
				if h := c.top - base; up.Tau > 0 && tau > 0.3 && has && floor < base && h > 0 && base >= float64(up.BaseM)-250 {
					share := 0.5 * ramp(900, 2500, h)
					tau = math.Max(tau, rest+float64(up.Tau)*(1-share))
					up.Tau *= float32(share)
					up.BaseM = float32(base + 350 + (h-350)*0.5)
					if share == 0 {
						*up = Cell{}
					}
				}
				if tau > 0.3 && has && floor < base && (up.Tau == 0 || base < float64(up.BaseM)-250) {
					deep := Thickness(tau, in.Air.At(base+700).K)
					if !ok {
						// the airport's few clouds that the satellite cannot make out are
						// small, but each as deep as it is dense
						deep = math.Max(deep, math.Min(500, Thickness(tau/math.Max(scover, 0.2), in.Air.At(base+700).K)))
					}
					top := base + deep
					if up.Tau > 0 && top > float64(up.BaseM)-100 {
						top = math.Max(base+150, float64(up.BaseM)-100)
					}
					*dn = Cell{float32(top), float32(base), float32(tau)}
					// the light the column stops was measured once: what the low layer
					// takes is not the high one's too. An opaque one keeps enough to be so
					up.Tau = float32(math.Min(float64(up.Tau), math.Max(c.tau-tau, 5)))
				} else if up.Tau > 0 {
					// too little, or nowhere to put it: part of the layer that is seen
					up.Tau += float32(rest)
				}
			}
			// moist air pushed over the range makes its cloud on the summits
			// themselves, whatever else the satellite sees over them
			if w := onCrest * math.Exp(-math.Pow((x-crestX)/crestKm, 2)); w > 0.15 && ok && floor < crestBase {
				tau := math.Max(float64(dn.Tau), w*math.Min(math.Max(c.tau, 1), 4))
				top := crestBase + math.Max(700, summitM+350-crestBase)
				if dn.Tau > 0 && up.Tau == 0 {
					// its top is in plain sight: summits over it stand clear
					top = math.Min(top, math.Max(crestBase+250, c.top))
				}
				*dn = Cell{float32(top), float32(crestBase), float32(tau)}
				if up.Tau > 0 {
					// what it takes of the light it takes from the cloud above, but no more
					// than the infrared allows, or that would end in a line along the range
					up.Tau = float32(math.Min(float64(up.Tau), math.Max(c.tau-tau, c.upTau)))
				}
			}
			if math.Hypot(x-MidX, n) < 60 {
				v := 0.0
				if up.Tau > 0.3 || dn.Tau > 0.3 {
					v = 1
				}
				inner = append(inner, v)
				if up.Tau > 0 {
					tops = append(tops, float64(up.TopM+up.BaseM)/2)
				}
				if dn.Tau > 0 {
					lowTops = append(lowTops, float64(dn.TopM+dn.BaseM)/2)
					covers = append(covers, 1)
					// over the basin only: snow and forest show through west of it
					if w := in.uneven(c); x > 5 && up.Tau == 0 && dn.Tau < 4 && !math.IsNaN(w) {
						rough = append(rough, w)
					}
				}
			}
		}
	}
	var over []int
	for _, s := range in.Stations {
		over = append(over, cellAt(Km(s.Lat, s.Lon)))
	}
	f.Upper.level(1.5, 5, math.Inf(1))
	f.Upper.settle()
	f.Upper.flat(nil)
	// a low deck is as level as the air it lies under; the retrieval gives it steps
	// of 250 m
	f.Lower.level(1e3, 1e4, 500)
	f.Lower.settle()
	f.Lower.flat(over)
	f.Cover = mean(inner, 0)
	f.Upper.Ice = mean(ices, 1)
	air := in.Upwind
	hu, hl := mean(tops, 8000), mean(lowTops, 2800)
	a, b := air.At(hu), air.At(hl)
	f.Upper.U, f.Upper.V, f.Lower.U, f.Lower.V = a.U, a.V, b.U, b.V
	f.Upper.Wave, f.Lower.Wave = f.Waves.K, f.Waves.K
	if len(lows) > 0 {
		// all its layers together: scattered cloud under a broken deck is no fair sky
		all := lows[0].r.Cover
		for _, s := range in.Stations {
			if s.ID == f.Report {
				for _, l := range s.Layers {
					all = max(all, l.Cover)
				}
			}
		}
		f.Lower.Broken = ramp(1, 0.3, all)
		f.Lower.From = f.Report
	} else if westOk {
		f.Lower.From = "forecast"
	}
	if slices.Sort(rough); len(rough) > 20 {
		f.Lower.Split = ramp(0.15, 0.35, rough[len(rough)/2])
	}
	f.Lower.Ice = ramp(262, 245, in.Air.At(hl).K)
	return f
}

// under is where a low layer of this depth would end that hangs from the cold
// one in the column.
func (in *Input) under(c column, tau float64) float64 {
	high := c.top - Thickness(c.upTau, in.Air.At(c.top).K)
	return high - Thickness(tau, in.Air.At(high-1500).K)
}

// even spreads each cell over its neighbours, n times.
func even(v []float64, n int) {
	for range n {
		old := slices.Clone(v)
		for i := range v {
			sum, w := 0.0, 0.0
			for dr := -1; dr <= 1; dr++ {
				for dc := -1; dc <= 1; dc++ {
					r, q := i/N+dr, i%N+dc
					if r < 0 || r >= N || q < 0 || q >= N {
						continue
					}
					k := float64((2 - dr*dr) * (2 - dc*dc))
					sum += k * old[r*N+q]
					w += k
				}
			}
			v[i] = sum / w
		}
	}
}

// level gives thin cloud one smooth sheet. Its height is only known to a
// kilometre or two, and jumps by that from one satellite pixel to the next: seen
// from the ground the steps would show as folds that no cloud has. Thick cloud
// keeps its own height.
func (l *Layer) level(from, to, within float64) {
	const reach, by = 10.0, 4.5 // km
	old := slices.Clone(l.Cells)
	for i, c := range old {
		own := ramp(from, to, float64(c.Tau))
		if c.Tau <= 0 || own == 1 {
			continue
		}
		x, n := Axis(i%N), Axis(i/N)
		var top, deep, w float64
		// outward from the cell in each direction, as far as it reaches
		for r := i / N; r >= 0 && n-Axis(r) < reach; r-- {
			top, deep, w = addRow(old, c, r, i%N, x, n, by, reach, within, top, deep, w)
		}
		for r := i/N + 1; r < N && Axis(r)-n < reach; r++ {
			top, deep, w = addRow(old, c, r, i%N, x, n, by, reach, within, top, deep, w)
		}
		t := float64(c.TopM)*own + top/w*(1-own)
		d := float64(c.TopM-c.BaseM)*own + deep/w*(1-own)
		l.Cells[i].TopM, l.Cells[i].BaseM = float32(t), float32(t-math.Max(100, d))
	}
}

// addRow adds one row of cells within reach to the means of level.
func addRow(old []Cell, c Cell, r, col int, x, n, by, reach, within, top, deep, w float64) (float64, float64, float64) {
	add := func(q int) bool {
		dx, dn := Axis(q)-x, Axis(r)-n
		if math.Abs(dx) >= reach {
			return false
		}
		if o := old[r*N+q]; o.Tau > 0 && math.Abs(float64(o.TopM-c.TopM)) <= within {
			k := math.Exp(-(dx*dx+dn*dn)/(2*by*by)) * (0.2 + math.Min(2, float64(o.Tau)))
			top += k * float64(o.TopM)
			deep += k * float64(o.TopM-o.BaseM)
			w += k
		}
		return true
	}
	for q := col; q >= 0 && add(q); q-- {
	}
	for q := col + 1; q < N && add(q); q++ {
	}
	return top, deep, w
}

// settle evens out the jumps between neighbouring cells that come from the
// retrieval and not from the cloud: the depth a little, the heights among
// neighbours at about the same height, the base (mostly worked out, not
// measured) more than the top.
func (l *Layer) settle() {
	for _, pass := range []struct {
		within float64
		base   bool
	}{{1200, false}, {4000, true}, {4000, true}} {
		old := slices.Clone(l.Cells)
		for i, c := range old {
			if c.Tau <= 0 {
				continue
			}
			var top, base, tau, w float64
			for dr := -1; dr <= 1; dr++ {
				for dc := -1; dc <= 1; dc++ {
					r, q := i/N+dr, i%N+dc
					if r < 0 || r >= N || q < 0 || q >= N {
						continue
					}
					o := old[r*N+q]
					if o.Tau <= 0 || math.Abs(float64(o.TopM-c.TopM)) > pass.within {
						continue
					}
					k := float64((2 - dr*dr) * (2 - dc*dc))
					top += k * float64(o.TopM)
					base += k * float64(o.BaseM)
					tau += k * math.Log1p(float64(o.Tau))
					w += k
				}
			}
			n := &l.Cells[i]
			if !pass.base {
				n.TopM = float32(top / w)
				n.Tau = float32(math.Expm1(tau / w))
			}
			n.BaseM = float32(math.Min(base/w, float64(n.TopM)-100))
		}
	}
}

// flat keeps the underside of a cloud from leaning: air makes cloud from one
// height up, so a base changes slowly along a sheet. A steep one comes from two
// heights that do not fit together, and is seen as a curtain that hangs from the
// sky or as folded cloth. Each base goes halfway between the lowest and the
// highest that its neighbours allow it at leanM metres a kilometre, which leaves
// every gentler slope as it is. Over an airport (at) it stays, and the others go
// by that. The top of thin cloud, no better known, goes along with its base
func (l *Layer) flat(at []int) {
	const leanM = 120.0
	lo, hi := l.allowed(leanM, func(int) bool { return true })
	// as steep as two airports with cloud ask for, if they do
	lean := leanM
	for _, i := range at {
		for _, j := range at {
			if a, b := l.Cells[i], l.Cells[j]; i != j && a.Tau > 0 && b.Tau > 0 {
				lean = math.Max(lean, math.Abs(float64(a.BaseM-b.BaseM))/math.Hypot(Axis(i/N)-Axis(j/N), Axis(i%N)-Axis(j%N)))
			}
		}
	}
	most, least := l.allowed(lean, func(i int) bool { return slices.Contains(at, i) })
	for i := range l.Cells {
		c := &l.Cells[i]
		if c.Tau <= 0 {
			continue
		}
		by := float32(math.Max(least[i], math.Min(most[i], (lo[i]+hi[i])/2))) - c.BaseM
		c.TopM += by * float32(1-ramp(1.5, 5, float64(c.Tau)))
		c.BaseM = min(c.BaseM+by, c.TopM-100)
	}
}

// allowed is how high and how low each base may be to lie no steeper than lean (m
// a km, along the cloud) from the bases of the cells that count.
func (l *Layer) allowed(lean float64, counts func(int) bool) (lo, hi []float64) {
	lo, hi = make([]float64, N*N), make([]float64, N*N)
	for i, c := range l.Cells {
		lo[i], hi[i] = math.Inf(1), math.Inf(-1)
		if counts(i) {
			lo[i], hi[i] = float64(c.BaseM), float64(c.BaseM)
		}
	}
	// there and back over the grid until nothing changes, or as good as nothing
	for pass, moved := 0, true; moved && pass < 24; pass++ {
		moved = false
		for k := range l.Cells {
			i := k
			if pass%2 == 1 {
				i = N*N - 1 - k
			}
			if l.Cells[i].Tau <= 0 {
				continue
			}
			for dr := -1; dr <= 1; dr++ {
				for dc := -1; dc <= 1; dc++ {
					r, q := i/N+dr, i%N+dc
					if r < 0 || r >= N || q < 0 || q >= N || l.Cells[r*N+q].Tau <= 0 {
						continue
					}
					d := lean * math.Hypot(Axis(r)-Axis(i/N), Axis(q)-Axis(i%N))
					a, b := math.Min(lo[i], lo[r*N+q]+d), math.Max(hi[i], hi[r*N+q]-d)
					moved = moved || lo[i]-a > 1 || b-hi[i] > 1
					lo[i], hi[i] = a, b
				}
			}
		}
	}
	return lo, hi
}

func mean(v []float64, none float64) float64 {
	if len(v) == 0 {
		return none
	}
	s := 0.0
	for _, x := range v {
		s += x
	}
	return s / float64(len(v))
}

// Above is the column of one layer over a place.
func (f *Field) Above(lat, lon float64, upper bool) Cell {
	i := cellAt(Km(lat, lon))
	if upper {
		return f.Upper.Cells[i]
	}
	return f.Lower.Cells[i]
}

// cellAt is the cell over a point (km), the nearest one at the edge.
func cellAt(x, n float64) int {
	at := func(d float64) int {
		u := math.Asinh(d/HalfKm*math.Sinh(warp)) / warp
		return max(0, min(N-1, int(math.Floor((u+1)/2*N))))
	}
	return at(MidN-n)*N + at(x-MidX)
}
