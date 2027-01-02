// Town lights and the sky glow above them. Pure: the LGT1 asset (VIIRS
// night-light radiance, built once by blog/dev/cmd/lights) in, point lights,
// a sky-glow profile and GLSL out. No DOM, no GL, no imports.
//
// The radiance per 15 arc-second cell is measured. Where the lamps stand
// inside a cell is not known: the points are scattered by a fixed hash.
//
// Sky glow: how bright a town makes the sky follows Walker's law (M. F.
// Walker, PASP 89, 405, 1977): the sky 45 degrees up toward a town of P
// people d km away is brighter than natural by the fraction
// I = 0.01 P d^-2.5. People are taken from radiance, scaled so Bend's light
// stands for its 2020 Census population. How that brightness spreads over
// azimuth and height (glowProfile, elevationShape) is our own simple shape,
// not part of the law. Stars are lost by the visual limiting magnitude of the
// brighter sky (nelm).

import { FormatError, viewOf } from "./format.js";

const HEADER = 48;
const R_KM = 6371.0088;
const RAD = Math.PI / 180;

// decodeLamps reads LGT1 (blog/dev/terrain/lights.go EncodeLights), little endian
export function decodeLamps(buf) {
  const v = viewOf(buf);
  if (buf.byteLength < HEADER || v.getUint32(0, false) !== 0x4c475431) throw new FormatError("lights: bad magic");
  if (v.getUint16(4, true) !== 1) throw new FormatError("lights: unsupported version");
  const w = v.getUint16(6, true);
  const h = v.getUint16(8, true);
  const g = { w, h, west: v.getFloat64(12, true), north: v.getFloat64(20, true), cell: v.getFloat64(28, true), l0: v.getFloat32(36, true), top: v.getFloat32(40, true), perPerson: v.getFloat32(44, true) };
  if (!w || !h || !(g.cell > 0) || !(g.l0 > 0) || !(g.top > 0) || !(g.perPerson > 0)) throw new FormatError("lights: bad header");
  if (buf.byteLength !== HEADER + w * h) throw new FormatError("lights: wrong length");
  const k = Math.log1p(g.top / g.l0) / 255;
  const rad = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) rad[i] = g.l0 * Math.expm1(v.getUint8(HEADER + i) * k);
  return { ...g, rad };
}

// the local plane of the terrain grids: km east and north of (lon0, lat0)
const planeOf = (g, lon0, lat0) => ({
  x0: (g.west - lon0) * RAD * R_KM * Math.cos(lat0 * RAD),
  n0: (g.north - lat0) * RAD * R_KM,
  dx: g.cell * RAD * R_KM * Math.cos(lat0 * RAD),
  dn: g.cell * RAD * R_KM,
});

// a repeatable number in [0, 1) for a cell and a count
export function hash(a, b) {
  let h = Math.imul(a ^ 0x2545f491, 0x9e3779b1) ^ Math.imul(b + 0x632be5ab, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// cells dimmer than this (nW/cm2/sr) draw no lamp: scattered light and
// single farms, which would speckle the open country
export const LAMP_MIN = 1.5;
// one point for this much radiance in a cell
const RAD_PER_LAMP = 0.8;

// lampPoints: the ground lights as points [x, height km, z, brightness, warmth],
// z = -north. height(x, n) gives metres, or null outside the terrain (no
// point there). cap limits the points of one cell (the tier). place(x, n, a, b),
// with two random numbers 0 to 1, moves a light to its street (town.js
// streetLights).
export function lampPoints(...args) {
  const it = lampSteps(...args);
  let s = it.next();
  while (!s.done) s = it.next();
  return s.value;
}
// the same a few cells at a time, for a page that cannot wait
export function* lampSteps(g, height, lon0, lat0, cap = 40, place = (x, n) => [x, n]) {
  const p = planeOf(g, lon0, lat0);
  const out = [];
  for (let j = 0; j < g.h; j++) {
    for (let i = 0; i < g.w; i++) {
      const L = g.rad[j * g.w + i];
      if (L < LAMP_MIN) continue;
      const count = Math.min(cap, Math.ceil(L / RAD_PER_LAMP));
      for (let k = 0; k < count; k++) {
        const id = (j * g.w + i) * 64 + k;
        const [x, n] = place(p.x0 + (i + hash(id, 1)) * p.dx, p.n0 - (j + hash(id, 2)) * p.dn, hash(id, 5), hash(id, 6));
        const m = height(x, n);
        if (m == null) continue;
        const bright = Math.min(1, 0.22 + 0.17 * Math.log2(1 + L / count)) * (0.55 + 0.45 * hash(id, 3));
        out.push(x, m / 1000, -n, bright, hash(id, 4));
      }
      if (i % 24 === 0) yield;
    }
  }
  return new Float32Array(out);
}

// glowSources: the lit cells gathered into blocks of `block` cells, each a
// point of `pop` people at the block's light-weighted centre
export function glowSources(g, lon0, lat0, block = 12) {
  const p = planeOf(g, lon0, lat0);
  const out = [];
  for (let bj = 0; bj < g.h; bj += block) {
    for (let bi = 0; bi < g.w; bi += block) {
      let sum = 0;
      let x = 0;
      let n = 0;
      for (let j = bj; j < Math.min(g.h, bj + block); j++) {
        for (let i = bi; i < Math.min(g.w, bi + block); i++) {
          const L = g.rad[j * g.w + i];
          sum += L;
          x += L * (p.x0 + (i + 0.5) * p.dx);
          n += L * (p.n0 - (j + 0.5) * p.dn);
        }
      }
      if (sum > 0) out.push({ x: x / sum, n: n / sum, pop: sum * g.perPerson });
    }
  }
  return out;
}

// glowTowns: the two brightest towns as [x, n, radius km, light per area] for
// what they throw on the clouds over them, 1 at 1,500 people per square km (the
// middle of a small city)
const TOWN_KM = 10;
export function glowTowns(sources, count = 2) {
  let left = sources;
  const out = [];
  for (let t = 0; t < count; t++) {
    const s = { x: 0, n: 0, pop: 0 };
    let c = left.reduce((a, b) => (b.pop > a.pop ? b : a), s);
    // the block it starts from may lie at the edge of the town
    for (let i = 0; i < 3; i++) {
      const near = left.filter((b) => Math.hypot(b.x - c.x, b.n - c.n) < TOWN_KM);
      const pop = near.reduce((a, b) => a + b.pop, 0) || 1e-9;
      const mean = (f) => near.reduce((a, b) => a + f(b) * b.pop, 0) / pop;
      const x = mean((b) => b.x), n = mean((b) => b.n);
      c = { x, n, pop, r: 1 + Math.sqrt(mean((b) => (b.x - x) ** 2 + (b.n - n) ** 2)) };
    }
    out.push([c.x, c.n, c.r, c.pop / (Math.PI * c.r * c.r) / 1500]);
    left = left.filter((b) => Math.hypot(b.x - c.x, b.n - c.n) >= TOWN_KM);
  }
  return out;
}

// Walker's law: the fraction the sky 45 degrees up toward a town of pop
// people d km away is brighter than natural
export const walker = (pop, d) => 0.01 * pop * Math.pow(d, -2.5);

// Walker's law was measured outside towns and grows without limit inside one.
// Held level nearer than about this, it gives the zenith over the middle of
// Bend 19.6 mag/arcsec2 (the DarkSkySites report for Bend says SQM 19.40) and
// 20.8 to 21.1 at the edges of town (Bortle 4), while no direction 45 degrees
// up is brighter than 19; it leaves the law as it is from about 10 km out.
// Our choice
export const NEAR_KM = 4;
export const AZIMUTHS = 32;

// glowProfile: for an eye at (x, n) km, the brightness fraction at 45 degrees
// up in AZIMUTHS directions, clockwise from north. A town near by lights all
// sides, a far one mostly its own direction.
export function glowProfile(sources, x, n, out = new Float32Array(AZIMUTHS)) {
  out.fill(0);
  for (const s of sources) {
    const d = Math.hypot(s.x - x, s.n - n);
    const I = walker(s.pop, Math.hypot(d, NEAR_KM));
    const toward = Math.atan2(s.x - x, s.n - n);
    const round = 0.1 + 0.9 * Math.exp(-d / 4);
    for (let a = 0; a < AZIMUTHS; a++) {
      const c = 0.5 + 0.5 * Math.cos((a * 2 * Math.PI) / AZIMUTHS - toward);
      out[a] += I * (round + (1 - round) * c * c * c * c);
    }
  }
  return out;
}

// the glow against height (s = sine of the altitude), 1 at 45 degrees: it
// gathers toward the horizon
const SHAPE = { floor: 0.2, power: 1.5 };
export const elevationShape = (s) => Math.pow((Math.SQRT1_2 + SHAPE.floor) / (Math.max(0, s) + SHAPE.floor), SHAPE.power);

// naked-eye limiting magnitude for a sky of sqm mag/arcsec2 (B. E. Schaefer,
// PASP 102, 212, 1990, in the form used with Sky Quality Meters)
export const NATURAL_SQM = 21.9;
export const nelm = (sqm) => 7.93 - 5 * Math.log10(Math.pow(10, 4.316 - sqm / 5) + 1);
// magnitudes of stars lost under a sky brighter than natural by the fraction I
export const limitLoss = (I) => nelm(NATURAL_SQM) - nelm(NATURAL_SQM - 2.5 * Math.log10(1 + I));

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// lamps come on from sunset to the end of civil twilight and go off at dawn
export const lampsOn = (sunAlt) => smooth(0, -6, sunAlt);
// the glow shows once the sky is dark, and counts for less under a bright moon
export function glowOn(sunAlt, moon) {
  const up = moon && moon.alt > 0 ? moon.frac * smooth(0, 15, moon.alt) : 0;
  return smooth(-3, -12, sunAlt) * (1 - 0.6 * up);
}

const f = (x) => x.toFixed(4);

// The sky-glow term, kept apart from the sky's own colour: townGlow(dir) is
// added to whatever the sky shader computed; townLoss(dir) is what the stars
// lose there. uTownAz is glowProfile, uTownK is glowOn (0 = off).
export const TOWN_GLSL = `
uniform float uTownAz[${AZIMUTHS}];
uniform float uTownK;
float townI(vec3 d) {
  if (uTownK <= 0.0) return 0.0;
  float a = fract(atan(d.x, -d.z) / 6.28318531) * ${AZIMUTHS.toFixed(1)};
  int i = int(a);
  int j = i + 1;
  if (i >= ${AZIMUTHS}) i = 0;
  if (j >= ${AZIMUTHS}) j -= ${AZIMUTHS};
  float I = mix(uTownAz[i], uTownAz[j], fract(a));
  return uTownK * I * pow(${f(Math.SQRT1_2 + SHAPE.floor)} / (max(d.y, 0.0) + ${f(SHAPE.floor)}), ${f(SHAPE.power)});
}
vec3 townGlow(vec3 d) {
  float I = townI(d);
  // on screen as the eye grades brightness: about the square root, levelling
  // off well short of a twilight sky even inside Bend
  return vec3(0.17, 0.135, 0.1) * sqrt(I / (I + 150.0));
}
float townNelm(float sqm) { return 7.93 - 5.0 * log(pow(10.0, 4.316 - sqm / 5.0) + 1.0) / 2.30258509; }
float townLoss(vec3 d) {
  float I = townI(d);
  return townNelm(${f(NATURAL_SQM)}) - townNelm(${f(NATURAL_SQM)} - 2.5 * log(1.0 + I) / 2.30258509);
}`;

// the lamps: small warm points on the ground, added to the scene. Each is
// moved a little toward the eye (same pixel) so the slope it sits on does not
// cut it; the terrain still hides it behind ridges.
// Under a valley's fog (inversion.js) hardly any light comes straight through.
// Most of it scatters and leaves the fog spread about as wide as the fog is
// deep over the lamp: a town glows from below and shows no points. FOG_OUT is
// the part of a lamp's light that leaves the fog upward.
const FOG_OUT = 0.6;
// A lamp's light falls off as the square of its distance. Near to, a point
// of a few pixels stands for it; from LAMP_KNEE_KM on, where a far town's lamps
// share pixels and add up, their light falls off as it does, so that a town
// 30 km away is no brighter than one close by (our choice of knee)
export const LAMP_KNEE_KM = 8;
// Lamp colours, from CIE 1931 chromaticity to screen sRGB: high pressure
// sodium (x 0.519, y 0.418) and white LEDs from 2700 K (porches, windows) to
// 4000 K (car parks, highways). Bend changed about 2,300 public street lights
// from sodium to 3000 K LEDs in 2019, and Pacific Power swaps its own sodium
// lamps for LEDs as they fail, so SODIUM of the lamps are still sodium (our
// estimate) and the rest spread from 2700 to 4000 K, most near 3000 K
export const SODIUM = 0.25;
export const LAMP_VS = `
attribute vec3 aPos;
attribute vec2 aLamp;
uniform mat4 uMVP;
uniform float uExag;
uniform vec3 uEye;
uniform float uK;
uniform float uScale;
uniform vec2 uFogK;
// top (km), extinction per km (0: no fog), western limit, pixels per km at 1 km
uniform vec4 uMist;
varying vec3 vCol;
varying float vSoft;
varying vec2 vSeed;
void main() {
  vSeed = fract(aPos.xz * 7.31) * 61.0;
  vec3 p = vec3(aPos.x, aPos.y * uExag + 0.012, aPos.z);
  float d = distance(p, uEye);
  gl_Position = uMVP * vec4(mix(p, uEye, 0.006), 1.0);
  float spot = mix(3.2, 1.8, smoothstep(5.0, 60.0, d));
  float size = uScale * spot;
  float fall = min(1.0, ${f(LAMP_KNEE_KM * LAMP_KNEE_KM)} / (d * d)) * 10.24 / (spot * spot);
  float deep = max(uMist.x - aPos.y, 0.0) * smoothstep(uMist.z - 3.0, uMist.z + 3.0, aPos.x);
  float path = uEye.y > uMist.x * uExag ? min(d, deep * uExag / max((uEye.y - p.y) / d, 0.12)) : d * step(0.001, deep);
  float through = exp(-uMist.y * path);
  // in thin haze a lamp is still a point, only a dimmer one
  vSoft = smoothstep(0.8, 1.0, 1.0 - through);
  float wide = clamp(2.0 * deep * uMist.w / d, size, 48.0);
  gl_PointSize = mix(size, wide, vSoft);
  float spread = size / gl_PointSize;
  // haze takes less from a lamp than from the ground behind it
  float haze = exp(-max(d - uFogK.x, 0.0) * uFogK.y * 0.7);
  float led = max(aLamp.y - ${f(SODIUM)}, 0.0) / ${f(1 - SODIUM)};
  vec3 warm = aLamp.y < ${f(SODIUM)} ? vec3(1.0, 0.57, 0.12) : mix(vec3(1.0, 0.68, 0.35), vec3(1.0, 0.83, 0.65), led * led);
  vCol = warm * aLamp.x * uK * haze * min(fall, 1.0) * mix(through, ${f(FOG_OUT)}, vSoft) * spread * spread;
}`;

export const LAMP_FS = `
varying vec3 vCol;
varying float vSoft;
varying vec2 vSeed;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  vec3 col = vCol * (1.0 - smoothstep(0.25 * (1.0 - vSoft), 1.0, r));
  // thousands of spread lamps add up from less than one step of the screen's
  // 255 each: round at random, or the glow loses its blue and then its green
  if (vSoft > 0.01) col = floor(col * 255.0 + fract(sin(dot(gl_FragCoord.xy + vSeed, vec2(12.9898, 78.233))) * 43758.5453)) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;
