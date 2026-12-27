package terrain

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"os/exec"
	"runtime"
	"sync"
)

// DetailParams configures BuildDetail.
type DetailParams struct {
	Factor  int     // texels per core cell along each axis (6 gives 12.5 m for a 75 m grid)
	Vexag   float64 // vertical scale baked into slopes and horizons (the page uses 1.25)
	Dirs    int     // horizon directions for the sky view term
	RadiusM float64 // horizon search radius in metres
}

// DefaultDetailParams returns the settings of the committed detail maps.
func DefaultDetailParams() DetailParams {
	return DetailParams{Factor: 6, Vexag: 1.25, Dirs: 16, RadiusM: 1500}
}

// DetailMaps holds per-texel detail for the exact extent of a core grid.
//
// The extent is x in [X0M, X0M+(W-1)*cell] and y in [Y0M-(H-1)*cell, Y0M],
// the outer vertices of the mesh. Texel (i, j) covers [i*CellM, (i+1)*CellM]
// east of X0M and the same distance south of Y0M, so row 0 is the north edge.
// A fragment at (x, y) reads u = (x-X0M)/(W*CellM), v = (Y0M-y)/(H*CellM).
type DetailMaps struct {
	W, H       int
	CellM      float64
	Vexag      float64
	X0M, Y0M   float64
	Lon0, Lat0 float64
	// DE, DN: slope the fine surface has beyond the slope of the coarse mesh, as
	// the surface shader forms it (central difference over one core cell,
	// bilinear), east and north, heights scaled by Vexag. Rise over run.
	DE, DN []float32
	// SE, SN: that mesh slope sampled at the texel (kept for error metrics).
	SE, SN []float32
	// AO: cosine weighted sky view in 0..1 from horizons within RadiusM.
	AO []float32
}

func parallelRows(n int, fn func(r0, r1 int)) {
	w := runtime.NumCPU()
	if w > n {
		w = n
	}
	var wg sync.WaitGroup
	for k := 0; k < w; k++ {
		r0, r1 := n*k/w, n*(k+1)/w
		wg.Add(1)
		go func() { defer wg.Done(); fn(r0, r1) }()
	}
	wg.Wait()
}

// BuildDetail samples the fine DEM m on the texel lattice over the extent of
// core and derives the slope residual and sky view maps.
func BuildDetail(m *Mosaic, core *Grid, p DetailParams) (*DetailMaps, error) {
	if p.Factor < 1 || p.Dirs < 4 || p.Vexag <= 0 || p.RadiusM <= 0 {
		return nil, fmt.Errorf("terrain: bad detail parameters %+v", p)
	}
	if core.W < 2 || core.H < 2 {
		return nil, fmt.Errorf("terrain: core grid %dx%d too small", core.W, core.H)
	}
	t := core.CellM / float64(p.Factor)
	w, h := (core.W-1)*p.Factor, (core.H-1)*p.Factor
	pad := int(math.Ceil(p.RadiusM/t)) + 2
	pw, ph := w+2*pad, h+2*pad
	pr := core.Proj()
	z := make([]float32, pw*ph)
	var bad error
	var mu sync.Mutex
	parallelRows(ph, func(r0, r1 int) {
		for r := r0; r < r1; r++ {
			y := core.Y0M - (float64(r-pad)+0.5)*t
			for c := 0; c < pw; c++ {
				x := core.X0M + (float64(c-pad)+0.5)*t
				lat, lon := pr.LatLon(x, y)
				v, ok := m.Elev(lat, lon)
				if !ok {
					mu.Lock()
					bad = fmt.Errorf("terrain: no fine elevation at %.5f,%.5f (texel %d,%d)", lat, lon, c-pad, r-pad)
					mu.Unlock()
					return
				}
				z[r*pw+c] = float32(v)
			}
		}
	})
	if bad != nil {
		return nil, bad
	}

	// mesh slope lattice, the way the surface shader forms it
	meshE := make([]float32, core.W*core.H)
	meshN := make([]float32, core.W*core.H)
	at := func(c, r int) float64 {
		c, r = min(max(c, 0), core.W-1), min(max(r, 0), core.H-1)
		return core.At(c, r)
	}
	for r := 0; r < core.H; r++ {
		for c := 0; c < core.W; c++ {
			meshE[r*core.W+c] = float32(p.Vexag * (at(c+1, r) - at(c-1, r)) / (2 * core.CellM))
			meshN[r*core.W+c] = float32(p.Vexag * (at(c, r-1) - at(c, r+1)) / (2 * core.CellM))
		}
	}
	bil := func(f []float32, fx, fy float64) float64 {
		fx, fy = math.Min(math.Max(fx, 0), float64(core.W-1)), math.Min(math.Max(fy, 0), float64(core.H-1))
		i, j := min(int(fx), core.W-2), min(int(fy), core.H-2)
		tx, ty := fx-float64(i), fy-float64(j)
		a, b := float64(f[j*core.W+i]), float64(f[j*core.W+i+1])
		c, d := float64(f[(j+1)*core.W+i]), float64(f[(j+1)*core.W+i+1])
		return (a*(1-tx)+b*tx)*(1-ty) + (c*(1-tx)+d*tx)*ty
	}

	d := &DetailMaps{W: w, H: h, CellM: t, Vexag: p.Vexag, X0M: core.X0M, Y0M: core.Y0M, Lon0: core.Lon0, Lat0: core.Lat0}
	n := w * h
	d.DE, d.DN, d.SE, d.SN, d.AO = make([]float32, n), make([]float32, n), make([]float32, n), make([]float32, n), make([]float32, n)

	// horizon rays: geometric steps from 1.5 texels out to the radius
	var steps []float64
	for s := 1.5 * t; s < p.RadiusM; s *= 1.2 {
		steps = append(steps, s)
	}
	dx, dy := make([]float64, p.Dirs), make([]float64, p.Dirs)
	for k := range dx {
		a := 2 * math.Pi * float64(k) / float64(p.Dirs)
		dx[k], dy[k] = math.Cos(a)/t, math.Sin(a)/t // texels per metre (east, north)
	}
	zat := func(fx, fy float64) float64 { // bilinear at padded texel coordinates (centres at integers)
		i, j := int(fx), int(fy)
		tx, ty := fx-float64(i), fy-float64(j)
		o := j*pw + i
		a, b := float64(z[o]), float64(z[o+1])
		c, e := float64(z[o+pw]), float64(z[o+pw+1])
		return (a*(1-tx)+b*tx)*(1-ty) + (c*(1-tx)+e*tx)*ty
	}
	parallelRows(h, func(r0, r1 int) {
		for j := r0; j < r1; j++ {
			for i := 0; i < w; i++ {
				pc, prow := i+pad, j+pad
				o := prow*pw + pc
				i0 := j*w + i
				d.DE[i0] = float32(p.Vexag * float64(z[o+1]-z[o-1]) / (2 * t))
				d.DN[i0] = float32(p.Vexag * float64(z[o-pw]-z[o+pw]) / (2 * t))
				x := (float64(i) + 0.5) * t / core.CellM
				y := (float64(j) + 0.5) * t / core.CellM
				me, mn := bil(meshE, x, y), bil(meshN, x, y)
				d.SE[i0], d.SN[i0] = float32(me), float32(mn)
				d.DE[i0] -= float32(me)
				d.DN[i0] -= float32(mn)
				z0 := float64(z[o])
				sum := 0.0
				for k := 0; k < p.Dirs; k++ {
					best := 0.0 // tangent of the highest horizon, floor at the flat horizon
					for _, s := range steps {
						fx, fy := float64(pc)+dx[k]*s, float64(prow)-dy[k]*s
						if fx < 0 || fy < 0 || fx >= float64(pw-1) || fy >= float64(ph-1) {
							break
						}
						if tg := p.Vexag * (zat(fx, fy) - z0) / s; tg > best {
							best = tg
						}
					}
					sum += 1 / (1 + best*best) // cos^2 of the horizon elevation
				}
				d.AO[i0] = float32(sum / float64(p.Dirs))
			}
		}
	})
	return d, nil
}

// Half returns the maps at half the resolution by averaging 2x2 texels, which
// is what the first mip level of d holds. Odd edge rows and columns are
// dropped, so d should have even sides.
func (d *DetailMaps) Half() *DetailMaps {
	w, h := d.W/2, d.H/2
	o := *d
	o.W, o.H, o.CellM = w, h, d.CellM*2
	avg := func(f []float32) []float32 {
		out := make([]float32, w*h)
		for j := 0; j < h; j++ {
			for i := 0; i < w; i++ {
				a := j*2*d.W + i*2
				out[j*w+i] = (f[a] + f[a+1] + f[a+d.W] + f[a+d.W+1]) / 4
			}
		}
		return out
	}
	o.DE, o.DN, o.SE, o.SN, o.AO = avg(d.DE), avg(d.DN), avg(d.SE), avg(d.SN), avg(d.AO)
	return &o
}

// ResidualP995 returns the 99.5th percentile of |slope residual| over both axes.
func (d *DetailMaps) ResidualP995() float64 {
	const bins = 4096
	var hist [bins + 1]int
	cnt := 0
	for _, f := range [][]float32{d.DE, d.DN} {
		for _, v := range f {
			hist[int(math.Min(math.Abs(float64(v)), 8)/8*bins)]++
			cnt++
		}
	}
	acc := 0
	for b, c := range hist {
		acc += c
		if float64(acc) >= 0.995*float64(cnt) {
			return float64(b+1) / bins * 8
		}
	}
	return 8
}

// Pack8 packs the maps as opaque RGB, 8 bits per channel:
//
//	R = 128 + round(127 * clamp(DE/rangeS)), G the same for DN, B = round(255*AO)
//
// A residual of 0 is exactly 128. Rows run north to south.
func (d *DetailMaps) Pack8(rangeS float64) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, d.W, d.H))
	enc := func(v float32) uint8 {
		return uint8(128 + math.Round(127*math.Min(math.Max(float64(v)/rangeS, -1), 1)))
	}
	for i := range d.DE {
		img.Pix[4*i], img.Pix[4*i+1] = enc(d.DE[i]), enc(d.DN[i])
		img.Pix[4*i+2] = uint8(math.Round(255 * math.Min(math.Max(float64(d.AO[i]), 0), 1)))
		img.Pix[4*i+3] = 255
	}
	return img
}

// Unpack8 is the inverse of Pack8 for one texel: it returns the slope residual
// east and north and the sky view term.
func Unpack8(c color.NRGBA, rangeS float64) (de, dn, ao float64) {
	return (float64(c.R) - 128) / 127 * rangeS, (float64(c.G) - 128) / 127 * rangeS, float64(c.B) / 255
}

// AngleErrDeg is the angle between the surface normals formed from the mesh
// slope (se, sn) plus the residuals (de, dn) and (de2, dn2).
func AngleErrDeg(se, sn, de, dn, de2, dn2 float64) float64 {
	a := [3]float64{-(se + de), 1, sn + dn}
	b := [3]float64{-(se + de2), 1, sn + dn2}
	dot := a[0]*b[0] + a[1]*b[1] + a[2]*b[2]
	la := math.Sqrt(a[0]*a[0] + a[1]*a[1] + a[2]*a[2])
	lb := math.Sqrt(b[0]*b[0] + b[1]*b[1] + b[2]*b[2])
	return math.Acos(math.Min(1, dot/(la*lb))) * 180 / math.Pi
}

// DetailOptions configures the detail textures written by Run.
type DetailOptions struct {
	Grid    string // name of the extra grid whose extent the maps cover (the core grid)
	Params  DetailParams
	RangeS  float64 // slope residual that maps to the end of the 8 bit range
	Dir     string  // sub directory of the output directory
	FFmpeg  string  // path of ffmpeg; empty means the stdlib encoder (4:2:0 chroma)
	QScale3 int     // ffmpeg mjpeg quantiser for the fine level (lower is better)
	QScale2 int     // and for the half level
	Quality int     // stdlib jpeg quality when FFmpeg is empty
}

// DefaultDetailOptions returns the settings of the committed detail textures.
func DefaultDetailOptions() *DetailOptions {
	return &DetailOptions{Grid: "core", Params: DefaultDetailParams(), RangeS: 0.6, Dir: "detail", QScale3: 5, QScale2: 7, Quality: 85}
}

// DetailTier is one entry of detail.json.
type DetailTier struct {
	Name   string  `json:"name"`
	File   string  `json:"file"`
	W      int     `json:"w"`
	H      int     `json:"h"`
	CellM  float64 `json:"cellM"`
	Bytes  int     `json:"bytes"`
	Gzip   int     `json:"gzip"`
	GPUMiB float64 `json:"gpuMiBMipped"`
}

// DetailFile is the layout of detail.json.
type DetailFile struct {
	Format   string       `json:"format"`
	Channels string       `json:"channels"`
	RangeS   float64      `json:"rangeS"`
	Vexag    float64      `json:"vexag"`
	Lon0     float64      `json:"lon0"`
	Lat0     float64      `json:"lat0"`
	X0M      float64      `json:"x0M"`
	Y0M      float64      `json:"y0M"`
	ExtentX  float64      `json:"extentXM"`
	ExtentY  float64      `json:"extentYM"`
	RadiusM  float64      `json:"horizonRadiusM"`
	Tiers    []DetailTier `json:"tiers"`
}

// encodeJPEG compresses img. With ffmpeg it writes 4:4:4 chroma with optimal
// Huffman tables, which keeps the two slope channels at full resolution; the
// stdlib encoder always subsamples chroma 4:2:0.
func encodeJPEG(img *image.NRGBA, ffmpeg string, qscale, quality int) ([]byte, error) {
	if ffmpeg == "" {
		var b bytes.Buffer
		if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: quality}); err != nil {
			return nil, err
		}
		return b.Bytes(), nil
	}
	var in bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&in, img); err != nil {
		return nil, err
	}
	q := fmt.Sprint(qscale)
	cmd := exec.Command(ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "image2pipe", "-c:v", "png", "-i", "-",
		"-c:v", "mjpeg", "-pix_fmt", "yuvj444p", "-huffman", "optimal", "-qmin", q, "-qmax", q, "-f", "image2pipe", "-")
	var out, errb bytes.Buffer
	cmd.Stdin, cmd.Stdout, cmd.Stderr = &in, &out, &errb
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("terrain: ffmpeg: %w: %s", err, errb.String())
	}
	return out.Bytes(), nil
}

// WriteDetail builds the detail maps for the extent of the encoded core grid
// and writes terrain-detail-t3.jpg (12.5 m texels for a 75 m grid), the half
// resolution terrain-detail-t2.jpg and detail.json.
func WriteDetail(o Options, coreBin []byte, fine *Mosaic, logf func(string, ...any), write func(string, []byte) error) error {
	do := o.Detail
	core, err := Decode(coreBin)
	if err != nil {
		return err
	}
	d, err := BuildDetail(fine, core, do.Params)
	if err != nil {
		return err
	}
	if d.W%2 != 0 || d.H%2 != 0 {
		return fmt.Errorf("terrain: detail maps %dx%d need even sides for the half level", d.W, d.H)
	}
	logf("detail %dx%d at %g m, p99.5 slope residual %.3f (range %g)", d.W, d.H, d.CellM, d.ResidualP995(), do.RangeS)
	doc := DetailFile{
		Format:   "jpeg 4:4:4 (ffmpeg mjpeg) or stdlib jpeg when no ffmpeg is given",
		Channels: "R,G: slope residual east,north = (v-128)/127*rangeS; B: sky view = v/255",
		RangeS:   do.RangeS, Vexag: d.Vexag, Lon0: d.Lon0, Lat0: d.Lat0, X0M: d.X0M, Y0M: d.Y0M,
		ExtentX: float64(d.W) * d.CellM, ExtentY: float64(d.H) * d.CellM, RadiusM: do.Params.RadiusM,
	}
	for _, tr := range []struct {
		name string
		m    *DetailMaps
		q    int
	}{{"t3", d, do.QScale3}, {"t2", d.Half(), do.QScale2}} {
		b, err := encodeJPEG(tr.m.Pack8(do.RangeS), do.FFmpeg, tr.q, do.Quality)
		if err != nil {
			return err
		}
		name := do.Dir + "/terrain-detail-" + tr.name + ".jpg"
		if err := write(name, b); err != nil {
			return err
		}
		gpu := float64(tr.m.W*tr.m.H*4) * 4 / 3 / (1 << 20) // RGBA8 with a full mip chain
		doc.Tiers = append(doc.Tiers, DetailTier{Name: tr.name, File: name, W: tr.m.W, H: tr.m.H, CellM: tr.m.CellM, Bytes: len(b), Gzip: gzipSize(b), GPUMiB: math.Round(gpu*100) / 100})
	}
	b, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	return write(do.Dir+"/detail.json", append(b, '\n'))
}
