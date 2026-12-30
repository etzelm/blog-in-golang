// Mercury to Saturn for a moment. Pure: milliseconds since the epoch (UTC)
// in, J2000 equatorial unit vectors and magnitudes out, the frame of the star
// catalogue, so stars.js starFrame() turns them into the sky over Bend.
//
// Positions: JPL Solar System Dynamics, E. M. Standish and J. G. Williams,
// "Keplerian Elements for Approximate Positions of the Major Planets",
// https://ssd.jpl.nasa.gov/planets/approx_pos.html (read 2026-12-27), Table 1
// (mean ecliptic and equinox of J2000, valid 1800 to 2050) and the method on
// that page. The Earth is the Earth-Moon barycentre. No light time,
// aberration or nutation: within 0.15 degrees of JPL Horizons from 2020 to
// 2040 (see the test fixtures), well under a sprite.
//
// Magnitudes: the phase formulas of the Astronomical Almanac (1992), as in
// Meeus, Astronomical Algorithms, 2nd ed., ch. 41. The B-V colour indices are
// approximate published values; they only give the light tint stars get.

import { extraMag } from "./extinction.js";

const RAD = Math.PI / 180;
const OBLIQUITY = 23.43928 * RAD;

// a (au), e, I, L, long. peri., long. node (degrees), then their rates per
// Julian century, from Table 1
const EARTH = [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0, 0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0];
export const PLANETS = [
  { name: "Mercury", bv: 0.93, el: [0.38709927, 0.20563593, 7.00497902, 252.2503235, 77.45779628, 48.33076593, 0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081] },
  { name: "Venus", bv: 0.82, el: [0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255, 0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329, -0.27769418] },
  { name: "Mars", bv: 1.36, el: [1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891, 0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343] },
  { name: "Jupiter", bv: 0.83, el: [5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909, -0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106] },
  { name: "Saturn", bv: 1.04, el: [9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448, -0.0012506, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794] },
];

// Saturn's north pole (J2000 RA 40.589, Dec 83.537) for the ring tilt
const POLE = [Math.cos(83.537 * RAD) * Math.cos(40.589 * RAD), Math.cos(83.537 * RAD) * Math.sin(40.589 * RAD), Math.sin(83.537 * RAD)];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.sqrt(dot(a, a));

// heliocentric J2000 equatorial position (au) at T Julian centuries from J2000
export function helio(el, T) {
  const [a, e, I, L, peri, node] = [0, 1, 2, 3, 4, 5].map((i) => el[i] + el[i + 6] * T);
  const M = ((((L - peri) % 360) + 540) % 360 - 180) * RAD;
  // Kepler's equation, Newton steps (e is at most 0.21 here)
  let E = M + e * Math.sin(M);
  for (let i = 0; i < 6; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  const xp = a * (Math.cos(E) - e);
  const yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const [w, N, i] = [(peri - node) * RAD, node * RAD, I * RAD];
  const [cw, sw, cN, sN, ci, si] = [Math.cos(w), Math.sin(w), Math.cos(N), Math.sin(N), Math.cos(i), Math.sin(i)];
  const x = (cw * cN - sw * sN * ci) * xp + (-sw * cN - cw * sN * ci) * yp;
  const y = (cw * sN + sw * cN * ci) * xp + (-sw * sN + cw * cN * ci) * yp;
  const z = sw * si * xp + cw * si * yp;
  const [ce, se] = [Math.cos(OBLIQUITY), Math.sin(OBLIQUITY)];
  return [x, ce * y - se * z, se * y + ce * z];
}

// apparent magnitude from the distances to the Sun (r) and the Earth (d), au,
// the phase angle i (degrees) and, for Saturn, the ring tilt as |sin B|
export function magnitude(name, r, d, i, sinB = 0) {
  const k = 5 * Math.log10(r * d);
  if (name === "Mercury") return -0.42 + k + 0.038 * i - 0.000273 * i * i + 0.000002 * i * i * i;
  if (name === "Venus") return -4.4 + k + 0.0009 * i + 0.000239 * i * i - 0.00000065 * i * i * i;
  if (name === "Mars") return -1.52 + k + 0.016 * i;
  if (name === "Jupiter") return -9.4 + k + 0.005 * i;
  return -8.88 + k - 2.6 * sinB + 1.25 * sinB * sinB;
}

// every planet at a moment: dir (J2000 equatorial unit vector from the
// Earth), d and r (au), phase angle (degrees), magnitude and B-V
export function planetsAt(ms) {
  const T = (ms / 86400000 + 2440587.5 - 2451545) / 36525;
  const earth = helio(EARTH, T);
  return PLANETS.map(({ name, bv, el }) => {
    const p = helio(el, T);
    const g = [p[0] - earth[0], p[1] - earth[1], p[2] - earth[2]];
    const d = len(g);
    const r = len(p);
    const dir = g.map((c) => c / d);
    const phase = Math.acos(Math.max(-1, Math.min(1, dot(p, g) / (r * d)))) / RAD;
    return { name, dir, d, r, phase, mag: magnitude(name, r, d, phase, Math.abs(dot(dir, POLE))), bv };
  });
}

// the star program's layout (stars.js decodeStars): x, y, z, magnitude, B-V
export function planetData(list) {
  const out = new Float32Array(5 * list.length);
  list.forEach((p, i) => out.set([...p.dir, p.mag, p.bv], 5 * i));
  return out;
}

// altitude and azimuth (degrees) of a world direction (x east, y up, z south)
export const altAz = (w) => ({ alt: Math.asin(Math.max(-1, Math.min(1, w[1]))) / RAD, az: ((Math.atan2(w[0], -w[2]) / RAD) + 360) % 360 });

// the planets above the horizon and bright enough for the sky's limit
// (stars.js skyLimits) after extinction, by name: the rule visibleCount uses
export function planetsUp(list, M, lim) {
  return list
    .filter((p) => {
      const up = M[1] * p.dir[0] + M[4] * p.dir[1] + M[7] * p.dir[2];
      return up > 0 && p.mag + extraMag(up) <= lim;
    })
    .map((p) => p.name);
}
