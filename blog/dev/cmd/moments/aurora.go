package main

import (
	"math"
	"time"

	"github.com/etzelm/blog-in-golang/src/weather/aurora"
)

// No aurora grid of an old night is kept anywhere we know of, so the oval is
// computed from the recorded Kp. NOAA SWPC's rule of thumb: its edge toward
// the equator is on average at 66 degrees magnetic latitude at Kp 0 and moves
// about 2 degrees per Kp, to 48 at Kp 9
// (https://www.spaceweather.gov/content/tips-viewing-aurora).
func edgeMag(kp float64) float64 { return 66 - 2*kp }

// Bend's longitude and the geomagnetic pole (IGRF-14, 2025), as in
// public/js/terrain/aurora.js.
const (
	bendLon          = -121.3153
	poleLat, poleLon = 80.8, -72.8
)

// magLat is the magnetic latitude of a place in a dipole field with that pole.
func magLat(lat, lon float64) float64 {
	const k = math.Pi / 180
	return math.Asin(math.Sin(lat*k)*math.Sin(poleLat*k)+math.Cos(lat*k)*math.Cos(poleLat*k)*math.Cos((lon-poleLon)*k)) / k
}

// edgeLat is the edge's latitude at Bend's longitude, held inside the view
// from Bend (44 to 53 N); ovalEdge is the same without the hold: on this night
// the oval reached past Bend, which the browser draws as lights overhead.
func edgeLat(kp float64) float64 {
	return min(aurora.MaxLat, max(aurora.MinLat, ovalEdge(kp)))
}

func ovalEdge(kp float64) float64 {
	lo, hi := 0.0, poleLat
	for range 40 {
		if mid := (lo + hi) / 2; magLat(mid, bendLon) < edgeMag(kp) {
			lo = mid
		} else {
			hi = mid
		}
	}
	return lo
}

// share is the probability used everywhere north of the edge: from the site's
// floor for showing anything (10 percent) at its Kp threshold (6.67) in a
// straight line to full brightness in the scene (60 percent) at Kp 9. Ours, a
// look; nobody recorded a probability.
func share(kp float64) int {
	const full, top = 60, 9
	return int(math.Round(aurora.MinProb + (full-aurora.MinProb)*max(0, kp-aurora.MinKp)/(top-aurora.MinKp)))
}

func ovalFromKp(kp float64, t time.Time) *aurora.Oval {
	o := &aurora.Oval{Observed: t, Forecast: t, Prob: make([]int, aurora.MaxLat-aurora.MinLat+1)}
	for i := range o.Prob {
		if float64(aurora.MinLat+i) >= edgeLat(kp) {
			o.Prob[i] = share(kp)
		}
	}
	return o
}
