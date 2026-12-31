package clouds

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"testing"
	"time"
)

var when = time.Date(2026, 12, 28, 20, 0, 0, 0, time.UTC)

// winter air: 5 C at 1 km, cooling 6.5 C a km, a wind that grows with height
func air(u, v float64) *Profile {
	p := &Profile{Valid: when}
	for m := 700.0; m < 12500; m += 800 {
		p.Levels = append(p.Levels, Level{M: m, K: 278 - 0.0065*(m-1000), RH: 40, U: u * (0.6 + m/8000), V: v})
	}
	return p
}

// raster covers the whole area at about 2 km with one value a cell
func raster(f func(lat, lon float64) float64) *Raster {
	x0, x1, y0, y1 := span(false)
	const step = 5.6e-5
	r := &Raster{X0: x0 - step, Y0: y1 + step, DX: step, DY: -step}
	r.Cols, r.Rows = int((x1-x0)/step)+3, int((y1-y0)/step)+3
	r.V = make([]float32, r.Rows*r.Cols)
	for i := range r.V {
		r.V[i] = float32(f(r.Y0+float64(i/r.Cols)*r.DY, r.X0+float64(i%r.Cols)*r.DX))
	}
	return r
}

func all(v float64) *Raster { return raster(func(_, _ float64) float64 { return v }) }

// sky is an even cloud everywhere: top (m), optical depth, phase, infrared (K)
func sky(top, tau, phase, k float64) Input {
	return Input{Scan: &Scan{Time: when, Top: all(top), Depth: all(tau), Phase: all(phase), Prob: all(1), IR: all(k)}, Air: air(10, 3), Upwind: air(10, 3), SunAlt: 20}
}

const bendLat, bendLon = 44.09, -121.20

func near(t *testing.T, what string, got, want, by float64) {
	t.Helper()
	if math.Abs(got-want) > by {
		t.Errorf("%s = %.4g, want %.4g within %.3g", what, got, want, by)
	}
}

func TestGeometry(t *testing.T) {
	x, n := Km(LatLon(31, -12))
	near(t, "x", x, 31, 1e-9)
	near(t, "n", n, -12, 1e-9)
	near(t, "edge", Axis(N-1), HalfKm, 9)
	near(t, "symmetry", Axis(0)+Axis(N-1), 0, 1e-9)
	// PUG volume 3, worked example for GOES-East geometry, here at 137 W: the
	// point under the satellite is straight ahead
	x, y := scanAngle(0, -137, 0)
	near(t, "x under the satellite", x, 0, 1e-12)
	near(t, "y under the satellite", y, 0, 1e-12)
	near(t, "straight down", zenithCos(0, -137), 1, 1e-9)
	// a cloud 10 km up hides ground further from the satellite by its height
	// times the tangent of the viewing angle
	z := math.Acos(zenithCos(bendLat, bendLon))
	hx, hy := scanAngle(bendLat, bendLon, 10000)
	best, at := 1.0, 0.0
	for d := 0.0; d < 40; d += 0.1 {
		// away from the satellite: north-east of Bend
		b := math.Atan2(math.Sin((bendLon+137)*rad), math.Tan(bendLat*rad))
		lat, lon := bendLat+d*math.Cos(b)/kmRad, bendLon+d*math.Sin(b)/(kmRad*math.Cos(bendLat*rad))
		gx, gy := scanAngle(lat, lon, 0)
		if e := math.Hypot(gx-hx, gy-hy); e < best {
			best, at = e, d
		}
	}
	near(t, "shift of a 10 km cloud", at, 10*math.Tan(z), 1.2)
}

func TestRaster(t *testing.T) {
	var none *Raster
	if !math.IsNaN(none.at(0, 0)) || !math.IsNaN(none.smooth(0, 0, math.Abs)) {
		t.Error("a missing raster has no values")
	}
	r := &Raster{Rows: 2, Cols: 2, V: []float32{1, 3, 5, float32(math.NaN())}, DX: 1, DY: -1}
	near(t, "smooth", r.smooth(0.5, 0, math.Abs), 2, 1e-9)
	near(t, "a cell without data is left out", r.smooth(0.5, -0.5, math.Abs), 3, 1e-9)
	if !math.IsNaN(r.at(5, 0)) || !math.IsNaN(r.smooth(9, 9, math.Abs)) {
		t.Error("outside the window there are no values")
	}
	if v := all(7).On(bendLat, bendLon); v != 7 {
		t.Errorf("On = %v", v)
	}
}

func TestClearSky(t *testing.T) {
	in := sky(math.NaN(), math.NaN(), 0, 280)
	in.Scan.Prob = all(0)
	in.Stations = []Station{{ID: "KBDN", Lat: bendLat, Lon: bendLon, ClearUpTo: 4713}}
	f := Compose(in)
	if f.Cover != 0 || f.Upper.head().Any || f.Lower.head().Any {
		t.Errorf("clear sky drew cloud: cover %v", f.Cover)
	}
}

func TestThinCirrus(t *testing.T) {
	// as cold as the air at 9 km would be only if opaque: it lets warm ground through
	in := sky(9000, 0.8, 4, 262)
	f := Compose(in)
	c := f.Above(bendLat, bendLon, true)
	near(t, "top", float64(c.TopM), 9000, 30)
	near(t, "depth", float64(c.Tau), 0.8, 0.1)
	if c.BaseM < 6500 || c.BaseM > 8900 {
		t.Errorf("base %v", c.BaseM)
	}
	if l := f.Above(bendLat, bendLon, false); l.Tau != 0 {
		t.Errorf("nothing says there is a lower layer, got %+v", l)
	}
	if f.Upper.Ice < 0.99 || f.Cover != 1 {
		t.Errorf("ice %v cover %v", f.Upper.Ice, f.Cover)
	}
}

func TestLowDeckTakesTheAirportsBase(t *testing.T) {
	in := sky(3600, 20, 1, 261)
	in.Stations = []Station{{ID: "KBDN", Lat: bendLat, Lon: bendLon, Layers: []Reported{{Cover: 1, BaseM: 2600}, {Cover: 0.2, BaseM: 1500}}}}
	f := Compose(in)
	c := f.Above(bendLat, bendLon, false)
	near(t, "base", float64(c.BaseM), 2600, 60)
	near(t, "top", float64(c.TopM), 3600, 30)
	if f.Lower.From != "KBDN" || f.Lower.Broken != 0 || f.Upper.head().Any {
		t.Errorf("%+v", f.Lower.head())
	}
	// far from the airports the thickness gives it
	far := f.Above(45.5, -120, false)
	near(t, "base far away", float64(far.BaseM), 3600-Thickness(20, in.Air.At(3600).K), 60)
}

func TestLowCloudUnderHighCloud(t *testing.T) {
	// the satellite sees thin ice; sunlight says there is far more below it
	in := sky(8000, 30, 4, 262)
	in.Stations = []Station{{ID: "KRDM", Lat: 44.25, Lon: -121.15, Layers: []Reported{{Cover: 0.75, BaseM: 2800}}}}
	f := Compose(in)
	up, low := f.Above(bendLat, bendLon, true), f.Above(bendLat, bendLon, false)
	if up.Tau > 5 || low.Tau < 20 {
		t.Errorf("upper %+v lower %+v", up, low)
	}
	near(t, "lower base", float64(low.BaseM), 2800, 60)
	if low.TopM > up.BaseM {
		t.Errorf("the layers overlap: %+v %+v", up, low)
	}
	if f.Lower.Broken < 0.2 {
		t.Error("six eighths is a broken deck")
	}
}

func TestClearBelowBeatsAFalseLowTop(t *testing.T) {
	in := sky(2000, 1, 1, 270)
	in.Stations = []Station{{ID: "KBDN", Lat: bendLat, Lon: bendLon, ClearUpTo: 4713}}
	if c := Compose(in).Above(bendLat, bendLon, false); c.Tau != 0 {
		t.Errorf("the airport sees no cloud below 4.7 km, drew %+v", c)
	}
}

func TestNight(t *testing.T) {
	in := sky(5000, 0, 3, 252)
	in.Scan.Depth, in.SunAlt = nil, -30
	f := Compose(in)
	if c := f.Above(bendLat, bendLon, true); !f.Night || c.Tau < 10 {
		t.Errorf("opaque cloud at night: %+v night %v", c, f.Night)
	}
	// no infrared either: some cloud, not none
	in.Scan.IR = nil
	if c := Compose(in).Above(bendLat, bendLon, true); c.Tau != 1 {
		t.Errorf("%+v", c)
	}
}

func TestTopFromTemperature(t *testing.T) {
	in := sky(math.NaN(), 40, 3, 252)
	c := Compose(in).Above(bendLat, bendLon, true)
	near(t, "top", float64(c.TopM), 5000, 150)
}

func TestDetail(t *testing.T) {
	in := sky(9000, 10, 4, 240)
	in.Scan.Vis = raster(func(y, x float64) float64 {
		if int(math.Floor(x/1.1e-4))%2 == 0 {
			return 0.7
		}
		return 0.4
	})
	f := Compose(in)
	lo, hi := math.Inf(1), 0.0
	for i, c := range f.Upper.Cells {
		if r, q := i/N, i%N; r > 50 && r < 78 && q > 50 && q < 78 {
			lo, hi = math.Min(lo, float64(c.Tau)), math.Max(hi, float64(c.Tau))
		}
	}
	if hi/lo < 1.2 {
		t.Errorf("the 0.5 km band does not show: %v to %v", lo, hi)
	}
}

func TestLeeWaves(t *testing.T) {
	stable := func(u float64) *Profile {
		p := air(u, 0)
		for i := range p.Levels {
			p.Levels[i].K = 275 - 0.004*(p.Levels[i].M-1000)
		}
		return p
	}
	if w := LeeWaves(stable(20)); w.K < 0.9 || w.LengthM < 5000 || w.LengthM > 30000 {
		t.Errorf("strong wind over the crest in stable air: %+v", w)
	}
	if w := LeeWaves(stable(5)); w.K != 0 {
		t.Errorf("weak wind makes no waves: %+v", w)
	}
	mixed := air(20, 0)
	for i := range mixed.Levels {
		mixed.Levels[i].K = 285 - 0.0098*(mixed.Levels[i].M-1000)
	}
	if w := LeeWaves(mixed); w.K != 0 {
		t.Errorf("well mixed air makes no waves: %+v", w)
	}
}

func TestProfile(t *testing.T) {
	p := air(10, 0)
	near(t, "between levels", p.At(1900).K, 278-0.0065*900, 1e-9)
	if p.At(0) != p.Levels[0] || p.At(1e5) != p.Levels[len(p.Levels)-1] {
		t.Error("outside the levels the end values hold")
	}
	if !p.Ok() || (*Profile)(nil).Ok() {
		t.Error("Ok")
	}
	for name, f := range map[string]func(*Profile){
		"too few": func(p *Profile) { p.Levels = p.Levels[:3] },
		"order":   func(p *Profile) { p.Levels[2].M = p.Levels[1].M },
		"cold":    func(p *Profile) { p.Levels[2].K = 20 },
		"shallow": func(p *Profile) { p.Levels = p.Levels[:5] },
	} {
		q := air(10, 0)
		f(q)
		if q.Ok() {
			t.Error(name, "accepted")
		}
	}
	if _, ok := p.MoistBase(900, 90); ok {
		t.Error("dry air has no cloud base")
	}
	p.Levels[3].RH = 95
	if m, ok := p.MoistBase(900, 90); !ok || math.Abs(m-p.Levels[3].M) > 100 {
		t.Errorf("moist base %v", m)
	}
}

func TestThickness(t *testing.T) {
	// Minnis et al. 2011: 0.39 ln(tau) - 0.01 km for warm liquid cloud
	near(t, "stratus", Thickness(10, 280), 888, 2)
	near(t, "thin liquid", Thickness(0.01, 280), 120, 1e-9)
	near(t, "ice", Thickness(1, 230), 1680, 1)
	near(t, "none", Thickness(0, 280), 0, 0)
}

func TestGFS(t *testing.T) {
	c, a, b := GFSAt(time.Date(2026, 12, 28, 22, 46, 0, 0, time.UTC))
	if GFSKey(c, a) != "gfs.20261228/12/atmos/gfs.t12z.pgrb2.1p00.f009" || b != 12 {
		t.Errorf("%s %d", GFSKey(c, a), b)
	}
	p, q := air(10, 0), air(20, 0)
	q.Valid = when.Add(3 * time.Hour)
	near(t, "a third of the way", Blend(p, q, when.Add(time.Hour)).Levels[4].U, p.Levels[4].U*4/3, 1e-9)
	if Blend(p, nil, when) != p {
		t.Error("one profile stands alone")
	}
	get := func(int64, int64) ([]byte, error) { return nil, errors.New("down") }
	if _, _, err := ReadProfiles([]byte("1:0:d=2026122812:TMP:700 mb:9 hour fcst:\n"), get); err == nil {
		t.Error("an index without the levels was accepted")
	}
}

// decode is the browser's side (clouds.js decodeClouds) in Go
func decode(t *testing.T, b []byte) (h Head, planes [6][]byte) {
	t.Helper()
	if string(b[:4]) != Magic {
		t.Fatal("magic")
	}
	k := int(binary.LittleEndian.Uint32(b[4:]))
	if err := json.Unmarshal(b[8:8+k], &h); err != nil {
		t.Fatal(err)
	}
	b = b[8+k:]
	for i := range planes {
		n := N
		if i%3 != 2 {
			n = N / 2
		}
		p := make([]byte, n*n)
		at := func(r, c int) int {
			if r < 0 || c < 0 {
				return 0
			}
			return int(p[r*n+c])
		}
		for j := range p {
			r, c := j/n, j%n
			p[j] = b[j] + byte(expect(at(r, c-1), at(r-1, c), at(r-1, c-1)))
		}
		planes[i], b = p, b[n*n:]
	}
	if len(b) != 0 {
		t.Fatalf("%d bytes left", len(b))
	}
	return h, planes
}

func TestEncode(t *testing.T) {
	in := sky(8000, 30, 4, 262)
	in.Stations = []Station{{ID: "KRDM", Lat: 44.25, Lon: -121.15, Layers: []Reported{{Cover: 1, BaseM: 2800}}}}
	f := Compose(in)
	b, err := f.Encode(when)
	if err != nil {
		t.Fatal(err)
	}
	h, p := decode(t, b)
	if h.N != N || !h.Time.Equal(when) || h.Lower.From != "KRDM" || !h.Upper.Any || h.Cover != 1 {
		t.Errorf("%+v", h)
	}
	i := N/2*N + N/2 + 20
	near(t, "top", float64(p[0][(i/N/2)*(N/2)+i%N/2])*HeightStep, float64(f.Upper.Cells[i].TopM), HeightStep/2+1)
	near(t, "base", float64(p[4][(i/N/2)*(N/2)+i%N/2])*HeightStep, float64(f.Lower.Cells[i].BaseM), HeightStep)
	near(t, "depth", 0.1*(math.Exp2(float64(p[5][i])/DepthK)-1), float64(f.Lower.Cells[i].Tau), 0.08*float64(f.Lower.Cells[i].Tau))
	if (&Field{}).must() == nil {
		t.Error("an empty field was encoded")
	}
}

func (f *Field) must() error { _, err := f.Encode(when); return err }

func TestFillKeepsHeightsAtTheEdge(t *testing.T) {
	p, has := make([]byte, N*N), make([]byte, N*N)
	p[5*N+5], has[5*N+5] = 80, 1
	fill(p, has)
	if p[0] != 80 || p[N*N-1] != 80 {
		t.Errorf("empty cells: %d %d", p[0], p[N*N-1])
	}
	fill(make([]byte, N*N), make([]byte, N*N)) // no cloud at all ends too
}

func TestPack(t *testing.T) {
	r := &Raster{Rows: 2, Cols: 3, V: []float32{1, 2, 3, 4, 5, float32(math.NaN())}, X0: 0.1, Y0: 0.2, DX: 1e-5, DY: -1e-5}
	b := r.Pack(when)
	q, at, err := Unpack(b)
	if err != nil || !at.Equal(when) || q.Rows != 2 || q.V[4] != 5 || !math.IsNaN(float64(q.V[5])) || q.DY != r.DY {
		t.Fatalf("%+v %v %v", q, at, err)
	}
	for name, bad := range map[string][]byte{"empty": nil, "short": b[:len(b)-1], "magic": append([]byte{0}, b[1:]...), "size": bytes.Replace(b, []byte{2, 0, 0, 0}, []byte{0, 0, 0, 0}, 1)} {
		if _, _, err := Unpack(bad); err == nil {
			t.Error(name, "accepted")
		}
	}
}

func TestSunAlt(t *testing.T) {
	// 28 December 2026, 22:46 UTC at Bend: 13.5 degrees (the scene's own
	// astronomy, astro.js, gives 13.49)
	near(t, "afternoon", SunAlt(time.Date(2026, 12, 28, 22, 46, 0, 0, time.UTC), 44.06, -121.31), 13.49, 0.1)
}

func TestReadProductRefusesOtherFiles(t *testing.T) {
	if _, _, err := ReadProduct(notHDF{}, Products["top"]); err == nil {
		t.Error("accepted")
	}
	s := &Scan{}
	for k := range Products {
		s.Set(k, &Raster{})
	}
	if s.Top == nil || s.Depth == nil || s.Phase == nil || s.Prob == nil || s.IR == nil || s.Vis == nil {
		t.Errorf("%+v", s)
	}
}

type notHDF struct{}

func (notHDF) ReadAt(_, n int64) ([]byte, error) { return make([]byte, n), nil }

func TestThinCloud(t *testing.T) {
	// the product says depth 1, the picture shows land as dark as bare: next to none
	in := sky(9000, 1, 4, 268)
	in.SunAlt = 20
	vis := *in.Scan.Depth
	vis.V = make([]float32, len(vis.V))
	for i := range vis.V {
		vis.V[i] = 0.05
	}
	in.Scan.Vis = &vis
	if got := in.dark(vis.X0+3*vis.DX, vis.Y0+3*vis.DY, 1); got > 0.1 {
		t.Errorf("over dark land: %v", got)
	}
	for i := range vis.V {
		vis.V[i] = 0.4
	}
	if got := in.dark(vis.X0+3*vis.DX, vis.Y0+3*vis.DY, 7); got != 7 {
		t.Errorf("bright cloud: %v", got)
	}
	if got := in.dark(99, 99, 7); got != 7 {
		t.Errorf("outside the picture: %v", got)
	}
	in.SunAlt = 6
	if got := in.dark(vis.X0, vis.Y0, 7); got != 7 {
		t.Errorf("low sun: %v", got)
	}
}

func TestLevel(t *testing.T) {
	// thin cloud whose height jumps by 3 km from cell to cell becomes one sheet;
	// a thick one in it keeps its own
	l := Layer{Cells: make([]Cell, N*N)}
	for i := range l.Cells {
		top := float32(8000 + 3000*(i%2))
		l.Cells[i] = Cell{top, top - 1000, 0.5}
	}
	thick, none := N/2*N+N/2, N/2*N+N/2+9
	l.Cells[thick] = Cell{5000, 3000, 20}
	l.Cells[none] = Cell{}
	l.level(1.5, 5, math.Inf(1))
	if l.Cells[thick] != (Cell{5000, 3000, 20}) || l.Cells[none] != (Cell{}) {
		t.Errorf("thick %+v, none %+v", l.Cells[thick], l.Cells[none])
	}
	i := N/2*N + 40
	near(t, "thin top", float64(l.Cells[i].TopM), float64(l.Cells[i+1].TopM), 400)
	near(t, "thin depth", float64(l.Cells[i].TopM-l.Cells[i].BaseM), 1000, 60)
}

func TestCloudOnTheSummits(t *testing.T) {
	// Middle Sister
	const lat, lon = 44.148, -121.784
	in := sky(8000, 3, 4, 262)
	moist := *in.Upwind
	moist.Levels = slices.Clone(moist.Levels)
	for i := range moist.Levels {
		moist.Levels[i].RH = 60
		if moist.Levels[i].M > 2000 {
			moist.Levels[i].RH = 97
		}
	}
	dry := *in.Upwind
	dry.Levels = slices.Clone(moist.Levels)
	for i := range dry.Levels {
		dry.Levels[i].RH = 60
	}
	in.Upwind = &dry
	if c := Compose(in).Above(lat, lon, false); c.Tau > 0 && c.TopM > 3000 && c.BaseM < 3000 {
		t.Errorf("dry air, yet the summit is in cloud: %+v", c)
	}
	in.Upwind = &moist
	if c := Compose(in).Above(lat, lon, false); c.Tau < 1 || c.BaseM > 2600 || c.TopM < 3200 {
		t.Errorf("moist air over the range: %+v", c)
	}
}

func TestThinLowCloudIsAVeilUnlessThePictureShowsGaps(t *testing.T) {
	in := sky(3000, 1, 1, 270)
	if s := Compose(in).Lower.Split; s != 0 {
		t.Errorf("no picture says it is broken: %v", s)
	}
	picture := func(f func(row, col int) float64) *Raster {
		r := *in.Scan.Top
		r.V = make([]float32, len(r.V))
		for i := range r.V {
			r.V[i] = float32(f(i/r.Cols, i%r.Cols))
		}
		return &r
	}
	// brighter toward one side is still a sheet
	in.Scan.Vis = picture(func(_, col int) float64 { return 0.2 + 0.002*float64(col) })
	if s := Compose(in).Lower.Split; s != 0 {
		t.Errorf("a slope made it broken: %v", s)
	}
	in.Scan.Vis = picture(func(row, col int) float64 { return 0.15 + 0.3*float64((row/2+col/2)%2) })
	if s := Compose(in).Lower.head().Split; s != 1 {
		t.Errorf("small clouds with gaps between: %v", s)
	}
}

func TestADimLowDeckKeepsItsDepth(t *testing.T) {
	water, ice := sky(3000, 6, 1, 270), sky(9000, 6, 4, 240)
	water.Scan.Vis, ice.Scan.Vis = all(0.08), all(0.08)
	near(t, "stratus", float64(Compose(water).Above(bendLat, bendLon, false).Tau), 6, 0.3)
	if c := Compose(ice).Above(bendLat, bendLon, true); c.Tau > 2 {
		t.Errorf("ice no brighter than the land is thin: %v", c.Tau)
	}
}

func TestAnAirportsDeckEndsWhereTheSatelliteSeesTheLand(t *testing.T) {
	in := sky(8000, 1.2, 4, 262)
	in.Stations = []Station{{ID: "KBDN", Lat: bendLat, Lon: bendLon, Layers: []Reported{{Cover: 1, BaseM: 3000}}}}
	f := Compose(in)
	if over := f.Above(bendLat, bendLon, false); over.Tau < 4 {
		t.Errorf("straight over the airport its word counts: %+v", over)
	}
	if off := f.Above(bendLat+0.25, bendLon, false); off.Tau > 0.5 {
		t.Errorf("28 km off, under a sky this thin, there is no deck: %+v", off)
	}
	// at night the satellite can't tell
	in.Scan.Depth, in.SunAlt = nil, -30
	if off := Compose(in).Above(bendLat+0.25, bendLon, false); off.Tau < 1 {
		t.Errorf("at night the airport is all there is: %+v", off)
	}
	if off := Compose(in).Above(bendLat+0.63, bendLon, false); off.Tau < 1 {
		t.Errorf("70 km off, hidden in the dark, nothing says the deck has ended: %+v", off)
	}
}

// Nov 30 and Dec 22, 2026: where the base jumped from one height to another the
// cloud was drawn as a curtain that hung from the sky
func TestCloudDoesNotHangLikeACurtain(t *testing.T) {
	in := sky(7000, 9, 4, 245)
	in.Scan.Top = raster(func(_, x float64) float64 {
		if x0, _ := scanAngle(bendLat, bendLon, 6000); x > x0 {
			return 5200
		}
		return 9000
	})
	for name, stations := range map[string][]Station{"no airport": nil, "one": {{ID: "KBDN", Lat: bendLat, Lon: bendLon, Layers: []Reported{{Cover: 1, BaseM: 2400}}}}} {
		in.Stations = stations
		f := Compose(in)
		for _, l := range []Layer{f.Upper, f.Lower} {
			for i, c := range l.Cells {
				if j := i + 1; j%N > 0 && c.Tau > 0 && l.Cells[j].Tau > 0 {
					if d := math.Abs(float64(c.BaseM-l.Cells[j].BaseM)) / (Axis(j%N) - Axis(i%N)); d > 200 && math.Hypot(Axis(i%N), Axis(i/N)) < 60 {
						t.Fatalf("%s: the base climbs %.0f m in a km at %.0f, %.0f", name, d, Axis(i%N), -Axis(i/N))
					}
				}
			}
		}
		if c := f.Above(bendLat, bendLon, false); stations != nil {
			near(t, "the base the airport reports", float64(c.BaseM), 2400, 100)
		}
	}
}

func TestBasesOverTwoAirportsStay(t *testing.T) {
	l, n := Layer{Cells: make([]Cell, N*N)}, N/2*N
	for i := range l.Cells {
		l.Cells[i] = Cell{6000, 3000 + float32(i%N-N/2), 9}
	}
	a, b := n+N/2-8, n+N/2+8
	l.Cells[a].BaseM, l.Cells[b].BaseM = 1000, 5000
	l.flat([]int{a, b, b})
	near(t, "the low one", float64(l.Cells[a].BaseM), 1000, 30)
	near(t, "the high one", float64(l.Cells[b].BaseM), 5000, 30)
	near(t, "between", float64(l.Cells[n+N/2].BaseM), 3000, 300)
	near(t, "a gentle slope", float64(l.Cells[5].BaseM), 3005-N/2, 1)
}

func TestLowDeckIsLevel(t *testing.T) {
	// the product steps from one height to the next along a line
	in := sky(1600, 8, 1, 272)
	in.Scan.Top = raster(func(_, x float64) float64 {
		if x0, _ := scanAngle(bendLat, bendLon, 1500); x > x0 {
			return 1350
		}
		return 1600
	})
	f := Compose(in)
	last, worst := 0.0, 0.0
	for x := 10.0; x < 45; x += 1.2 {
		lat, lon := LatLon(x, 0)
		top := float64(f.Above(lat, lon, false).TopM)
		if last > 0 {
			worst = math.Max(worst, math.Abs(top-last))
		}
		last = top
	}
	if worst > 60 {
		t.Errorf("a step of %.0f m in the top of a low deck", worst)
	}
}

// Nov 30, 2026: thin cloud over warm land was taken for one lower than any that
// the airport under it had
func TestNoCloudUnderTheAirportsLowest(t *testing.T) {
	in := sky(1900, 1.4, 1, 275)
	in.Stations = []Station{{ID: "KBDN", Lat: bendLat, Lon: bendLon, Layers: []Reported{{Cover: 0.75, BaseM: 3800}, {Cover: 0.44, BaseM: 2365}}}}
	f := Compose(in)
	c := f.Above(bendLat, bendLon, false)
	near(t, "base", float64(c.BaseM), 2365, 40)
	near(t, "depth", float64(c.Tau), 1.4, 0.1)
	if far := f.Above(45.5, -120, false); far.TopM > 1950 || far.Tau == 0 {
		t.Errorf("far from it the satellite has the word: %+v", far)
	}
}

// fog at one airport under a clear sky at the other: the nearer one counts
func TestFogBesideAClearAirport(t *testing.T) {
	in := sky(1500, 8, 1, 272)
	in.Stations = []Station{{ID: "KBDN", Lat: bendLat, Lon: bendLon, Layers: []Reported{{Cover: 1, BaseM: 1146}}}, {ID: "KRDM", Lat: 44.25, Lon: -121.15, ClearUpTo: 4596}}
	f := Compose(in)
	if c := f.Above(bendLat, bendLon, false); c.Tau < 6 || c.BaseM > 1400 {
		t.Errorf("no fog over Bend: %+v", c)
	}
	if c := f.Above(44.27, -121.14, false); c.BaseM > 0 && c.BaseM < 3000 {
		t.Errorf("fog where the airport sees none up to 4.6 km: %+v", c)
	}
}

// Jan 23, 2026: the satellite saw the top of the low cloud at 2.9 km and the
// Sisters over it, which the range's own cloud then hid
func TestTheRangesCloudEndsWhereItsTopIsSeen(t *testing.T) {
	in := sky(2900, 12, 1, 268)
	for i := range in.Upwind.Levels {
		if m := in.Upwind.Levels[i].M; m > 1600 && m < 3400 {
			in.Upwind.Levels[i].RH = 96
		}
	}
	if base, sure := in.Upwind.cap(); sure < 0.9 || base < 1700 {
		t.Fatalf("no cloud on the range: %v %v", base, sure)
	}
	lat, lon := LatLon(-12, 4)
	near(t, "top", float64(Compose(in).Above(lat, lon, false).TopM), 2900, 40)
	// under high cloud nobody sees it: over the summits, as before
	in.Scan.Top, in.Scan.Phase, in.Scan.IR = all(9000), all(4), all(250)
	near(t, "top under high cloud", float64(Compose(in).Above(lat, lon, false).TopM), 3450, 40)
}

// May 25, 2026: thin cirrus over the Sisters came with a top at 3.8 km, where
// it was 0 C, beside the same cloud at 11 km, and hung down in a ribbed wall
func TestIceIsNotPutWhereItIsWarm(t *testing.T) {
	lat, lon := LatLon(-12, 4)
	in := sky(0, 0.5, 4, 270)
	// low in every pixel that shows the air over the place
	ax, ay := scanAngle(lat, lon, 1000)
	bx, by := scanAngle(lat, lon, 16000)
	in.Scan.Top = raster(func(y, x float64) float64 {
		k := math.Max(0, math.Min(1, ((x-ax)*(bx-ax)+(y-ay)*(by-ay))/((bx-ax)*(bx-ax)+(by-ay)*(by-ay))))
		if math.Hypot(x-ax-k*(bx-ax), y-ay-k*(by-ay)) < 9e-5 {
			return 3000
		}
		return 11000
	})
	near(t, "beside high ice", float64(Compose(in).Above(lat, lon, true).TopM), 11000, 60)
	// nothing beside it: where the forecast has the high air moist
	in.Scan.Top = all(3000)
	for i := range in.Air.Levels {
		if m := in.Air.Levels[i].M; m > 8500 && m < 9000 {
			in.Air.Levels[i].RH = 90
		}
	}
	near(t, "alone", float64(Compose(in).Above(lat, lon, true).TopM), 8700, 260)
	// and it stays where it was if that is no help either
	for i := range in.Air.Levels {
		in.Air.Levels[i].K = 275
	}
	if m := in.cirrus(0, 0, 3000); m != 3000 {
		t.Errorf("moved to %v", m)
	}
}

// a few small clouds the satellite cannot make out are not thin plates
func TestSmallCloudsAreAsDeepAsTheyAreDense(t *testing.T) {
	in := sky(math.NaN(), math.NaN(), 0, 290)
	in.Scan.Prob = all(0)
	for i := range in.Air.Levels {
		in.Air.Levels[i].K += 25
	}
	in.Stations = []Station{{ID: "KBDN", Lat: bendLat, Lon: bendLon, Layers: []Reported{{Cover: 1.5 / 8, BaseM: 3493}}}}
	c := Compose(in).Above(bendLat, bendLon, false)
	if deep := c.TopM - c.BaseM; c.Tau == 0 || deep < 400 || deep > 520 {
		t.Errorf("%+v", c)
	}
}
