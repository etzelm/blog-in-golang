package clouds

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"time"
)

// The wire form: "CLD1", u32 length of a JSON head, the head, then six planes
// of bytes, north row first: top, base and optical depth of the upper layer, the
// same of the lower one. Tops and bases are N/2 x N/2 (each the mean of four),
// the depth N x N. Heights in steps of HeightStep metres, depth as
// round(DepthK log2(1 + tau / 0.1)), 0 = no cloud. Each byte is stored as the
// difference from what its neighbours lead one to expect (expect), so that a
// plane packs well.
const (
	Magic      = "CLD1"
	HeightStep = 125.0
	DepthK     = 5.0
)

// Head describes a grid to the browser.
type Head struct {
	V     int       `json:"v"`
	Time  time.Time `json:"time"`  // of the satellite scan
	Air   time.Time `json:"air"`   // the forecast is valid at
	N     int       `json:"n"`     // cells each way
	Half  float64   `json:"half"`  // km from the middle to the edge
	Warp  float64   `json:"warp"`  // see Axis
	Mid   []float64 `json:"mid"`   // km, in the terrain's frame
	Cover float64   `json:"cover"` // share of the inner area under cloud
	Night bool      `json:"night"`
	Upper LayerHead `json:"upper"`
	Lower LayerHead `json:"lower"`
	Wave  float64   `json:"wave"`
	Crest []float64 `json:"crest"` // wind at 3.1 km, m/s east and north
	Notes []string  `json:"notes,omitempty"`
}

// LayerHead is what holds for a whole layer.
type LayerHead struct {
	Ice    float64   `json:"ice"`
	Broken float64   `json:"broken"`
	Wave   float64   `json:"wave"`
	Split  float64   `json:"split,omitempty"`
	Wind   []float64 `json:"wind"`
	From   string    `json:"from,omitempty"`
	Any    bool      `json:"any"`
}

func round(v float64, d int) float64 {
	k := math.Pow10(d)
	return math.Round(v*k) / k
}

func (l *Layer) head() LayerHead {
	any := false
	for _, c := range l.Cells {
		any = any || c.Tau > 0
	}
	return LayerHead{Ice: round(l.Ice, 2), Broken: round(l.Broken, 2), Wave: round(l.Wave, 2), Split: round(l.Split, 2), Wind: []float64{round(l.U, 1), round(l.V, 1)}, From: l.From, Any: any}
}

// TauCode is the byte for an optical depth.
func TauCode(tau float64) byte {
	if !(tau > 0) {
		return 0
	}
	return byte(math.Max(1, math.Min(255, math.Round(DepthK*math.Log2(1+tau/0.1)))))
}

func heightCode(m float32) byte {
	return byte(math.Max(1, math.Min(255, math.Round(float64(m)/HeightStep))))
}

func planes(l *Layer) [3][]byte {
	var p [3][]byte
	for i := range p {
		p[i] = make([]byte, len(l.Cells))
	}
	for i, c := range l.Cells {
		if t := TauCode(float64(c.Tau)); t > 0 {
			p[0][i], p[1][i], p[2][i] = heightCode(c.TopM), heightCode(c.BaseM), t
		}
	}
	// an empty cell carries its neighbour's heights, so the picture can blend
	// the edge of a cloud without its height falling to the ground
	fill(p[0], p[2])
	fill(p[1], p[2])
	return p
}

func fill(p, has []byte) {
	known := make([]bool, len(p))
	for i := range p {
		known[i] = has[i] > 0
	}
	for range 2 * N {
		next := append([]bool(nil), known...)
		left := false
		for i := range p {
			if known[i] {
				continue
			}
			s, n := 0, 0
			for _, d := range [4]int{-1, 1, -N, N} {
				j := i + d
				if j < 0 || j >= len(p) || (d*d == 1 && j/N != i/N) || !known[j] {
					continue
				}
				s += int(p[j])
				n++
			}
			if n > 0 {
				p[i], next[i] = byte((s+n/2)/n), true
			} else {
				left = true
			}
		}
		known = next
		if !left {
			return
		}
	}
}

// expect guesses a value from the ones left, above and above left: the
// predictor of lossless JPEG (LOCO-I).
func expect(left, above, corner int) int {
	switch {
	case corner >= max(left, above):
		return min(left, above)
	case corner <= min(left, above):
		return max(left, above)
	}
	return left + above - corner
}

func delta(p []byte, n int) []byte {
	out := make([]byte, len(p))
	at := func(r, c int) int {
		if r < 0 || c < 0 {
			return 0
		}
		return int(p[r*n+c])
	}
	for i := range p {
		r, c := i/n, i%n
		out[i] = p[i] - byte(expect(at(r, c-1), at(r-1, c), at(r-1, c-1)))
	}
	return out
}

// half is a plane at half the size
func half(p []byte) []byte {
	out := make([]byte, len(p)/4)
	for i := range out {
		j := i/(N/2)*2*N + i%(N/2)*2
		out[i] = byte((int(p[j]) + int(p[j+1]) + int(p[j+N]) + int(p[j+N+1]) + 2) / 4)
	}
	return out
}

// Encode is the body the browser gets.
func (f *Field) Encode(air time.Time) ([]byte, error) {
	if len(f.Upper.Cells) != N*N || len(f.Lower.Cells) != N*N {
		return nil, errors.New("clouds: wrong size")
	}
	h, err := json.Marshal(Head{V: 1, Time: f.Time, Air: air.UTC().Truncate(time.Second), N: N, Half: HalfKm, Warp: warp, Mid: []float64{MidX, MidN}, Cover: round(f.Cover, 3), Night: f.Night,
		Upper: f.Upper.head(), Lower: f.Lower.head(), Wave: round(f.Waves.K, 2), Crest: []float64{round(f.Waves.Across, 1), round(math.Sqrt(math.Max(0, f.Waves.Speed*f.Waves.Speed-f.Waves.Across*f.Waves.Across)), 1)}, Notes: f.Notes})
	if err != nil {
		return nil, err
	}
	out := append([]byte(Magic), 0, 0, 0, 0)
	binary.LittleEndian.PutUint32(out[4:], uint32(len(h)))
	out = append(out, h...)
	for _, l := range []*Layer{&f.Upper, &f.Lower} {
		p := planes(l)
		out = append(out, delta(half(p[0]), N/2)...)
		out = append(out, delta(half(p[1]), N/2)...)
		out = append(out, delta(p[2], N)...)
	}
	return out, nil
}
