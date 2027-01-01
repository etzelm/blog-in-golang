// Volumes of cloud from our /api/clouds grid (blog/src/weather/clouds: GOES-18
// cloud products, airport reports, NOAA's forecast). Two layers, each with a
// measured top, base and optical depth per cell. The shader marches rays
// through them (after A. Schneider, "The Real-Time Volumetric Cloudscapes of
// Horizon: Zero Dawn", SIGGRAPH 2015, and "Nubis", 2017 and 2023) in the light
// of the scene's own sky model. The noise only moves density about inside a
// measured layer: it never adds cloud where the grid has none. Pure, apart from
// the GLSL text.

import { HAZE, atmosGLSL } from "./shaders.js";
import { EXAG } from "./shots.js";
import { ATMOS, OBSERVER_KM, columns, transmit, toRgb, skyRadiance, RIM_DEG } from "./sky.js";

export const HEIGHT_KM = 0.125 * 255, DEPTH_K = 5;
export const MAX_CLOUD_MS = 40 * 60000;
const SKEW_MS = 5 * 60000;
// how far a scan is carried on by the wind before it is only a guess
const CARRY_S = 1200;

const fin = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;
const pair = (v, m) => Array.isArray(v) && v.length === 2 && fin(v[0], -m, m) && fin(v[1], -m, m);

function layer(raw) {
  if (!raw || !fin(raw.ice, 0, 1) || !fin(raw.broken, 0, 1) || !fin(raw.wave, 0, 1) || !pair(raw.wind, 150)) return null;
  return { ice: raw.ice, broken: raw.broken, wave: raw.wave, split: fin(raw.split, 0, 1) ? raw.split : 0, wind: raw.wind, any: raw.any === true, from: typeof raw.from === "string" ? raw.from.slice(0, 20) : "" };
}

// a plane back from its differences (encode.go expect)
function undo2(d, n) {
  const p = new Uint8Array(d.length);
  for (let i = 0; i < p.length; i++) {
    const l = i % n ? p[i - 1] : 0, a = i >= n ? p[i - n] : 0, c = i % n && i >= n ? p[i - n - 1] : 0;
    p[i] = d[i] + (c >= Math.max(l, a) ? Math.min(l, a) : c <= Math.min(l, a) ? Math.max(l, a) : l + a - c);
  }
  return p;
}

// the value at cell (x, y) of a plane that was sent at half the size (m cells)
function between4(p, m, x, y) {
  const a = x >> 1, b = y >> 1;
  const c = Math.max(0, Math.min(m - 1, a + (x % 2 ? 1 : -1))), d = Math.max(0, Math.min(m - 1, b + (y % 2 ? 1 : -1)));
  return Math.round((9 * p[b * m + a] + 3 * p[b * m + c] + 3 * p[d * m + a] + p[d * m + c]) / 16);
}

// a generator run to its end at once
const drain = (it) => {
  let s = it.next();
  while (!s.done) s = it.next();
  return s.value;
};
// the steps below pause every ROWS rows, so the page can run one in slices
// between its frames: a grid of 512 done at once was a long task
const ROWS = 8;

// decodeClouds checks the body and turns it into two RGBA textures: top, base,
// depth code; or null for anything it cannot use. ground: the land's height (m)
// at local km, null where it is not known
export const decodeClouds = (buf, ground) => drain(decodingClouds(buf, ground));
// the same in steps (cloudfeed.js)
export function* decodingClouds(buf, ground = () => null) {
  let head;
  const n0 = buf ? buf.byteLength : 0;
  if (!(n0 > 8)) return null;
  const v = new DataView(buf);
  const len = v.getUint32(4, true);
  if (v.getUint32(0, false) !== 0x434c4431 || !(len > 1 && len < 4096 && 8 + len < n0)) return null;
  try {
    head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len)));
  } catch (e) {
    return null;
  }
  const { n, half, warp, mid } = head;
  const upper = layer(head.upper), lower = layer(head.lower);
  const time = Date.parse(head.time);
  if (head.v !== 1 || !(n >= 8 && n <= 512 && n % 1 === 0) || !fin(half, 10, 1000) || !fin(warp, 0.1, 6) || !pair(mid, 500) || !fin(head.cover, 0, 1) || !(time > 0) || !upper || !lower) return null;
  const cells = n * n;
  if (n % 2 || n0 !== 8 + len + cells * 3) return null;
  const span = { upper: [99, 0], lower: [99, 0] };
  const tex = {};
  const km = (i) => half * Math.sinh((((i + 0.5) / n) * 2 - 1) * warp) / Math.sinh(warp);
  let from = 8 + len;
  const plane = (m) => {
    const p = undo2(new Uint8Array(buf, from, m * m), m);
    from += m * m;
    return p;
  };
  for (const name of ["upper", "lower"]) {
    const px = new Uint8Array(cells * 4);
    const tops = plane(n / 2), bases = plane(n / 2), depth = plane(n);
    const s = span[name];
    for (let i = 0; i < cells; i++) {
      const x = i % n, y = Math.floor(i / n);
      const top = between4(tops, n / 2, x, y);
      // no part of a cloud is under the land: all its depth is over it. A base
      // that comes within a step or two (125 m, all that is known of it) lies on
      // the land: a slit of clear air there would only be rounding
      const land = depth[i] ? ground(mid[0] + km(x), mid[1] - km(y)) : null;
      const floor = land === null ? -9 : Math.floor(land / 1000 / HEIGHT_KM * 255), low = between4(bases, n / 2, x, y);
      const b = Math.min(low <= floor + 1 ? floor : low, Math.max(0, top - 1));
      px[i * 4] = top;
      px[i * 4 + 1] = b;
      px[i * 4 + 2] = depth[i];
      px[i * 4 + 3] = 255;
      if (x === n - 1 && y % ROWS === ROWS - 1) yield;
      if (!depth[i]) continue;
      s[0] = Math.min(s[0], (b / 255) * HEIGHT_KM);
      s[1] = Math.max(s[1], (top / 255) * HEIGHT_KM);
    }
    tex[name] = px;
  }
  return { n, half, warp, mid, time, cover: head.cover, night: head.night === true, wave: head.wave, upper: { ...upper, span: span.upper, px: tex.upper }, lower: { ...lower, span: span.lower, px: tex.lower } };
}

// how far it is from each cell to the nearest cloud of a layer, in steps of
// 0.25 km: the march goes that far through clear air in one stride, and no
// further, or it would step over a thin cloud. A cloud's edge may lie a few km
// from where its cell is (smoothed, and frayed in cloud-detail)
const EDGE_KM = 3;
export const nearest = (d) => drain(nearing(d));
// the same in steps (cloudfeed.js)
export function* nearing(d) {
  const { n } = d, at = Float32Array.from({ length: n }, (_, i) => d.half * Math.sinh((((i + 0.5) / n) * 2 - 1) * d.warp) / Math.sinh(d.warp));
  const wide = at.map((_, i) => at[Math.min(n - 1, i + 1)] - at[Math.max(0, i - 1)]);
  const out = new Uint8Array(n * n * 4).fill(255);
  for (let k = 0; k < 2; k++) {
    const l = k ? d.lower : d.upper;
    // the cell of the nearest cloud, and how far it is (squared)
    const sx = new Int16Array(n * n), sy = new Int16Array(n * n), far = new Float32Array(n * n).fill(1e9);
    for (let i = 0; i < far.length; i++) if (l.px[i * 4 + 2]) far[i] = 0, sx[i] = i % n, sy[i] = Math.floor(i / n);
    // two sweeps, each cell asking the neighbours already seen for theirs
    for (const s of [-1, 1]) for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
      if (!b && a % ROWS === ROWS - 1) yield;
      const y = s < 0 ? a : n - 1 - a, x = s < 0 ? b : n - 1 - b, i = y * n + x;
      for (let q = 0; q < 4; q++) {
        const u = q === 0 ? x + s : x + q - 2, v = q === 0 ? y : y + s;
        if (u < 0 || u >= n || v < 0 || v >= n || far[v * n + u] === 1e9) continue;
        const o = v * n + u, dx = at[x] - at[sx[o]], dy = at[y] - at[sy[o]], f = dx * dx + dy * dy;
        if (f < far[i]) far[i] = f, sx[i] = sx[o], sy[i] = sy[o];
      }
    }
    for (let i = 0; i < far.length; i++) if (far[i] < 1e9) out[i * 4 + k] = Math.round(Math.min(255, Math.max(0, Math.sqrt(far[i]) - Math.max(wide[sx[i]], wide[sy[i]]) - EDGE_KM) * 4));
  }
  return out;
}

// what the clouds over the terrain leave of the light at height z (km): down = of
// all of it, beam = of the sun's own beam. From over the clouds it is all there
const LAND_KM = 55;
export function overLand(d, z = 0) {
  // every picture asks: worked out once for each 100 m, and between them
  const k = Math.max(0, z) * 10, i = Math.floor(k), f = k - i;
  const at = (j) => ((d.land ||= new Map()).has(j) || d.land.set(j, landAt(d, j / 10)), d.land.get(j));
  const a = at(i);
  if (!f) return a;
  const b = at(i + 1);
  return { down: a.down + (b.down - a.down) * f, beam: a.beam + (b.beam - a.beam) * f };
}
function landAt(d, z) {
  const { n, half, warp, mid } = d;
  let down = 0, beam = 0, k = 0;
  const at = (i) => (half * Math.sinh((((i + 0.5) / n) * 2 - 1) * warp)) / Math.sinh(warp);
  const part = (px, i) => {
    if (!px[i + 2]) return 0;
    const top = (px[i] / 255) * HEIGHT_KM, base = (px[i + 1] / 255) * HEIGHT_KM;
    return tauOf(px[i + 2]) * Math.max(0, Math.min(1, (top - z) / Math.max(0.05, top - base)));
  };
  for (let r = 0; r < n; r++) {
    if (Math.abs(mid[1] - at(r)) > LAND_KM) continue;
    for (let c = 0; c < n; c++) {
      if (Math.abs(mid[0] + at(c)) > LAND_KM) continue;
      const i = (r * n + c) * 4;
      const tau = part(d.upper.px, i) + part(d.lower.px, i);
      // cells lie closer together in the middle: count each by its size
      const size = Math.cosh((((r + 0.5) / n) * 2 - 1) * warp) * Math.cosh((((c + 0.5) / n) * 2 - 1) * warp);
      down += size / (1 + 0.105 * tau);
      beam += size * Math.exp(-0.35 * tau);
      k += size;
    }
  }
  return k ? { down: down / k, beam: beam / k } : { down: 1, beam: 1 };
}

// the number of the cell over a point (km east, north)
function cellOf(d) {
  const m = d.half / Math.sinh(d.warp);
  const cell = (v) => Math.min(d.n - 1, Math.max(0, Math.floor(((Math.asinh(v / m) / d.warp) * 0.5 + 0.5) * d.n)));
  return (x, n) => (cell(d.mid[1] - n) * d.n + cell(x - d.mid[0])) * 4;
}
// what lies between a shot's camera and what it looks at, as underClouds
// (shots.js) wants it: { baseKm, over(x, n) }, or null. baseKm is the highest one
// under which little is left in the way, so that a small patch far down does not
// pull the camera to the ground; to 100 m, so that it stays from scan to scan
const LEFT = 0.25;
export function skyFor(d) {
  return Object.assign(shotSky(d), { keep: (shot, low, ground, peaks) => keepSight(d, shot, low, ground, peaks) });
}
function shotSky(d) {
  const at = cellOf(d), layers = [d.lower.px, d.upper.px], base = (px, i) => (px[i + 1] / 255) * HEIGHT_KM;
  // the share of the ground that the veils with a base under z hide
  const hides = (z) => (x, n) => 1 - Math.exp(-0.7 * layers.reduce((s, px) => s + (base(px, at(x, n)) < z ? tauOf(px[at(x, n) + 2]) : 0), 0));
  return ({ eye, look, at: mark }) => {
    const to = mark || look, way = Array.from({ length: 9 }, (_, i) => [0, 1].map((k) => eye[k] + ((to[k] - eye[k]) * i) / 8));
    const share = (z) => way.reduce((s, p) => s + hides(z)(...p), 0) / way.length;
    const bases = way.flatMap((p) => layers.map((px) => (tauOf(px[at(...p) + 2]) > 1 ? Math.floor(base(px, at(...p)) * 10) / 10 : Infinity))).filter((b) => b < eye[2]).sort((a, b) => b - a);
    const baseKm = bases.find((b) => share(b) < LEFT);
    return baseKm === undefined ? null : { baseKm, over: hides(eye[2]) };
  };
}

// Every stop shows some of the land, or a summit over the clouds. Where a shot,
// after underClouds (low), shows only cloud, keepSight takes it somewhere else: over
// the clouds or under them, then closer, around or further off, then with the head
// turned. Where nothing helps it stays, and the day is as dull as that.
// ground(x, n) is the terrain in metres, peaks are [x, n, km]
const ENOUGH = 0.2, PLENTY = 0.45, MAX_EYE_KM = 6, AWAY_KM = 0.35, GROUND_KM = 0.2;
const RAYS = [-0.75, -0.25, 0.25, 0.75].flatMap((x) => [-0.8, -0.45, -0.1].map((y) => [x, y]));
const deg = Math.PI / 180;
// what is left of the view from a to b, straight through the layers
export function seen(d, a, b) {
  const cell = cellOf(d), px = [d.lower.px, d.upper.px];
  const far = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), n = 24;
  let tau = 0;
  for (let i = 0.5; i < n; i++) {
    const k = i / n;
    const z = a[2] + (b[2] - a[2]) * k, c = cell(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k);
    for (const p of px) {
      const lo = (p[c + 1] / 255) * HEIGHT_KM, hi = (p[c] / 255) * HEIGHT_KM;
      if (p[c + 2] && z > lo && z < hi) tau += (tauOf(p[c + 2]) / (hi - lo)) * (far / n);
    }
  }
  return Math.exp(-0.7 * tau);
}
// how much of the sky over Bend has cloud in it (0..1), looked at all round and up
export function skyCover(d) {
  const eye = [24.3, -1.3, 1.1];
  let sum = 0, all = 0;
  for (const el of [6, 12, 25, 40, 65]) {
    const k = Math.cos(el * deg), r = 12 / Math.tan(el * deg);
    for (let az = 0; az < 360; az += 30) {
      all += k;
      if (seen(d, eye, [eye[0] + r * Math.sin(az * deg), eye[1] + r * Math.cos(az * deg), eye[2] + 12]) < 0.7) sum += k;
    }
  }
  return sum / all;
}
// how much of the land a shot shows (0..1, a summit in sight counts for more)
export function landIn(d, { eye, look, fov, at }, ground, peaks) {
  const up = Math.tan((fov / 2) * deg), wide = up * 1.6;
  const v = [look[0] - eye[0], look[1] - eye[1], (look[2] - eye[2]) * EXAG], l = Math.hypot(...v), h = Math.hypot(v[0], v[1]);
  const f = v.map((c) => c / l), r = [v[1] / h, -v[0] / h, 0], u = [r[1] * f[2], -r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  let sum = 0;
  for (const [x, y] of RAYS) {
    const w = f.map((c, i) => c + r[i] * x * wide + u[i] * y * up), k = Math.hypot(...w);
    for (let s = 0.4; s < 90; s *= 1.2) {
      const z = eye[2] + (w[2] / k / EXAG) * s;
      // over all summits
      if (z > 3.3) continue;
      const p = [eye[0] + (w[0] / k) * s, eye[1] + (w[1] / k) * s, z], g = ground(p[0], p[1]);
      if (g === null || p[2] * 1000 > g) continue;
      sum += seen(d, eye, p) > 0.6 ? 1 / RAYS.length : 0;
      break;
    }
  }
  for (const p of at ? [...peaks, at] : peaks) {
    const q = [p[0] - eye[0], p[1] - eye[1], (p[2] - eye[2]) * EXAG], z = q[0] * f[0] + q[1] * f[1] + q[2] * f[2];
    const x = (q[0] * r[0] + q[1] * r[1]) / z / wide, y = (q[0] * u[0] + q[1] * u[1] + q[2] * u[2]) / z / up;
    if (z > 0.5 && z < 90 && Math.abs(x) < 0.9 && Math.abs(y) < 0.9 && seen(d, eye, p) > 0.5) sum += 0.07;
  }
  return sum;
}
function keepSight(d, shot, low, ground, peaks) {
  const land = (s) => landIn(d, s, ground, peaks);
  let most = land(low), best = low;
  if (most >= ENOUGH) return low;
  const cell = cellOf(d), h = (x, n) => (ground(x, n) || 0) / 1000;
  const { eye, look } = shot, about = shot.at || look, spot = eye.slice(0, 2);
  // a point turned about another, and k times as far from it
  const turn = (p, by, a, k = 1) => {
    const c = Math.cos(a * deg) * k, s = Math.sin(a * deg) * k;
    return [by[0] + (p[0] - by[0]) * c - (p[1] - by[1]) * s, by[1] + (p[0] - by[0]) * s + (p[1] - by[1]) * c];
  };
  // the heights in clear air over a spot: as it was, over the clouds, under them
  const clear = (x, n) => {
    const i = cell(x, n), ls = [d.lower.px, d.upper.px].filter((p) => tauOf(p[i + 2]) > 0.3).map((p) => [(p[i + 1] / 255) * HEIGHT_KM, (p[i] / 255) * HEIGHT_KM]);
    const zs = [eye[2], Math.max(eye[2], ...ls.map((q) => Math.ceil((q[1] + AWAY_KM) * 10) / 10)), ...ls.map((q) => Math.floor((q[0] - AWAY_KM) * 10) / 10)];
    return zs.filter((z) => z >= h(x, n) + GROUND_KM && z <= Math.max(eye[2], MAX_EYE_KM) && !within(d, x, n, z));
  };
  // the less it leaves the shot the better, and more land than plenty is no better
  const to = (at, aim, cost) => {
    for (const z of clear(...at)) {
      const s = { ...shot, eye: [...at, z], look: aim, under: 1 }, v = Math.min(PLENTY, land(s)) - cost - 0.03 * Math.abs(z - eye[2]);
      if (v > most + 0.02) [best, most] = [s, v];
    }
  };
  to(spot, look, 0);
  for (const [f, far] of [[1, 0], [0.7, 0.04], [0.45, 0.08], [1.8, 0.08], [3, 0.12]]) if (most < ENOUGH - 0.05) for (const a of [0, 30, -30, 60, -60, 90, -90, 135, -135, 180]) to(turn(eye, about, a, f), [...turn(look, about, a, f), look[2]], far + Math.abs(a) / 1800);
  if (most < ENOUGH - 0.12) for (const a of [30, -30, 60, -60, 90, -90, 130, -130, 180]) to(spot, [...turn(look, eye, a), Math.max(look[2], 2.4)], 0);
  return best;
}

// from inside one the air this close is kept clear
export const NEAR_KM = 5;
// is the point (km east, north, up) inside a cloud one can't see far in?
export function within(d, x, n, z) {
  const i = cellOf(d)(x, n);
  return [d.upper.px, d.lower.px].some((px) => tauOf(px[i + 2]) > 0.5 && z > (px[i + 1] / 255) * HEIGHT_KM - 0.3 && z < (px[i] / 255) * HEIGHT_KM + 0.1);
}
// 1 for an eye over a low cloud, 0 under or beside it: the airport's fog and the
// lamps of the towns are then below
export function overLow(d, x, n, z) {
  const i = cellOf(d)(x, n), px = d.lower.px;
  return tauOf(px[i + 2]) > 1 ? Math.max(0, Math.min(1, (z - (px[i] / 255) * HEIGHT_KM) / 0.3)) : 0;
}
// what is left of the sunbeam (from dir) on the ground within a few km of a point:
// for the houses and trees, which take no shadow of their own from the clouds
export function sunNear(d, x, n, dir) {
  const cell = cellOf(d), up = Math.max(0.05, dir[1]);
  let sum = 0;
  for (let j = 0; j < 9; j++) {
    let tau = 0;
    for (const l of [d.upper, d.lower]) {
      // where the beam to this spot comes through the layer
      const at = (i, sx, sn) => cell(x + ((j % 3) - 1) * 3 + sx, n + (Math.floor(j / 3) - 1) * 3 + sn) + i;
      const run = ((l.px[at(1, 0, 0)] / 255) * HEIGHT_KM) / up;
      tau += tauOf(l.px[at(2, dir[0] * run, -dir[2] * run)]);
    }
    sum += Math.exp((-0.35 * tau) / up);
  }
  return sum / 9;
}
export const tauOf = (code) => 0.1 * (Math.pow(2, code / DEPTH_K) - 1);

// where a layer has got to (km east, north) t seconds after the scan. A standing
// wave stays where it is while the wind blows through it
export function carried(l, s) {
  const t = Math.max(-CARRY_S, Math.min(CARRY_S, s)) / 1000;
  const k = 1 - 0.85 * l.wave * (l.ice > 0.5 ? 0.6 : 1);
  return [l.wind[0] * t * k, l.wind[1] * t * k];
}

// what holds for the whole sky at a moment between two scans
export function between(d, to, ms, mix = Math.max(0, Math.min(1, (ms - d.time) / (to ? to.time - d.time : 1)))) {
  if (!to) return d;
  const k = mix;
  const m = (a, b) => a + (b - a) * k;
  const l = (a, b) => ({ ice: m(a.ice, b.ice), broken: m(a.broken, b.broken), wave: m(a.wave, b.wave), split: m(a.split, b.split), wind: [m(a.wind[0], b.wind[0]), m(a.wind[1], b.wind[1])], any: a.any || b.any, span: [Math.min(a.span[0], b.span[0]), Math.max(a.span[1], b.span[1])] });
  return { ...d, k, cover: m(d.cover, to.cover), upper: l(d.upper, to.upper), lower: l(d.lower, to.lower) };
}

const DIRS = [[4, 0.12], [14, 0.2], [30, 0.27], [50, 0.24], [74, 0.17]];
const toLin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
// light on the screen back to the sky model's units, for one exposure
const undo = (v, e) => -Math.log(1 - Math.min(0.98, toLin(Math.max(0, v)))) / e;

const SUN_ROWS = 8, SUN_KM = 2;
let kept = null;
// cloudLight: sunlight at eight heights (it is still day up there after sunset
// below), the mean light of the clear sky and of the ground, in the units of
// the sky's table. L is the clear sky's light (light.js, sky.js); down and beam
// what the clouds leave of it; high 1 for an eye over the clouds
export function cloudLight(L, down, beam = 1, high = 0) {
  const A = L.atm;
  const e = A ? A.exposure : 1;
  const w = A ? A.w : 0;
  const day = A && A.sunDir[1] > -0.09;
  const dir = day ? A.sunDir : L.dir;
  const alt = day ? A.table.sunAlt : -90;
  if (!kept || kept.alt !== alt) {
    const sun = [];
    for (let i = 0; i < SUN_ROWS; i++) {
      const r = ATMOS.ground + Math.max(0.3, i * SUN_KM);
      const mu = Math.sin((alt * Math.PI) / 180);
      const over = mu > -Math.sqrt(1 - (ATMOS.ground / r) ** 2);
      sun.push(over ? toRgb(transmit(columns(r, mu))).map((v) => Math.max(0, v)) : [0, 0, 0]);
    }
    const sky = [0, 0, 0];
    if (day) {
      for (const [el, k] of DIRS) for (const az of [20, 70, 120, 170]) skyRadiance(el, az, alt, 12).forEach((v, i) => (sky[i] += (v * k) / 4));
    }
    kept = { alt, sun, sky };
  }
  const night = (v, k) => v.map((c) => undo(c * k, e) * (1 - w));
  // the land gets more light than the night has, so that it can be seen, and so
  // does a sea of cloud below the eye. Cloud overhead gets what is there: with no
  // moon and no town it is as dark as the sky
  const real = night(L.zenith.map((v, i) => (v + L.horizon[i]) / 2), 1), m = L.moon + (1 - L.moon) * high;
  const moon = night(L.sunOpen || L.sun, 0.55).map((v) => v * m), dim = night(L.amb, 0.8).map((v, i) => real[i] + (v - real[i]) * high);
  const sun = new Float32Array(SUN_ROWS * 3);
  kept.sun.forEach((s, i) => s.forEach((v, k) => (sun[i * 3 + k] = day ? v * Math.max(w, 0.2) : moon[k] * 6)));
  const sky = kept.sky.map((v, k) => v * w + dim[k]);
  // the ground sends back about a fifth (dry grass, forest, some snow) of what gets down
  const up = Math.max(0, dir[1]);
  const ground = sky.map((v, k) => 0.18 * down * (v + (sun[3 + k] * up) / Math.PI));
  // the air under the clouds: their own grey, and what still gets through
  const murk = sky.map((v, k) => (v + (sun[3 + k] * up) / Math.PI) * down * (1 - beam) * 0.6);
  // sunlit land is shown darker than a sky of the same light would be, as the eye
  // takes each for itself: a cloud looked down on goes with the land (snow in
  // the sun, shaders.js SHINE)
  const white = (lumOf(sky) + (lumOf([sun[3], sun[4], sun[5]]) * up) / Math.PI) * e;
  const S = (L.sunOpen || L.sun).map((v) => Math.pow(v, 2.2)), G = L.amb.map((v) => Math.pow(v, 2.2));
  const land = Math.min(0.9, Math.pow(lumOf(S) * Math.max(0, L.dir[1]) + lumOf(G), 1 / 1.65) * 1.12);
  const over = day && L.lin ? 1 + (Math.min(1, -Math.log(1 - toLin(land)) / Math.max(1e-6, white)) - 1) * L.lin : 1;
  // clouds seen through smoke are as brown as the rest of the sky
  const k = L.smoke || 0, brown = [1 - 0.35 * k, 1 - 0.52 * k, 1 - 0.74 * k], dull = (v) => v.map((x, i) => x * brown[i % 3]);
  return { sun: dull(sun), sky: dull(sky), ground: dull(ground), murk: [...dull(murk), beam], dir, exposure: e, over };
}

// under(L, d): the clear sky's light changed for the ground below the clouds d.
// The eye settles on the clouds it looks at. sunOpen is the beam as in the open,
// for the land, where the shadow map takes the clouds' part of it; houses and
// trees get what comes through near by (sun)
const GREY = 0.5;
const lumOf = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
// how bright the clouds' undersides are on average, in the picture's units
function faceOf(L, d) {
  const C = cloudLight(L, d.down, 1, d.high);
  return (lumOf(C.sky) + (lumOf([C.sun[3], C.sun[4], C.sun[5]]) * Math.max(0, C.dir[1])) / Math.PI) * d.down * C.exposure;
}
export function openUp(L, d) {
  if (!L.atm) return 1;
  return Math.pow(Math.max(0.3, Math.min(2.5, GREY / Math.max(1e-6, faceOf(L, d)))), 1 - d.beam);
}
// the ground's own exposure: under a closed sky a white field sends back what it
// gets from the clouds, so snow and cloud look alike. Below a clear sky the eye
// takes the sunlit ground for itself, and nothing changes
function landUp(L, d, e, mean) {
  const day = L.lin || 0;
  if (!day) return e;
  const face = fromLin(1 - Math.exp(-faceOf(L, d) * e));
  const want = Math.pow(face / 1.12, 1.65); // shaders.js SHINE, the other way
  const g = Math.pow(Math.max(0.5, Math.min(3, want / Math.max(1e-6, mean))), 1 - d.beam);
  return Math.exp(Math.log(e) * (1 - day) + Math.log(g) * day);
}
export function under(L, d) {
  const e = openUp(L, d);
  const up = Math.max(0, L.dir[1]);
  const S = L.sun.map((v) => Math.pow(v, 2.2)), A = L.amb.map((v) => Math.pow(v, 2.2));
  const lum = lumOf;
  const grey = lum(S) * up + lum(A);
  const g = landUp(L, d, e, grey * d.down);
  // diffuse light: the blue sky's share where it is open, white from the cloud
  const white = Math.max(0, d.down * grey - d.beam * grey) / lum(WHITE);
  const screen = (v) => v.map((x) => Math.pow(x * g, 1 / 2.2));
  const opened = (v, k) => v.map((c) => fromLin(1 - Math.pow(1 - Math.min(0.98, toLin(Math.max(0, c))), e * k)));
  const air = opened(L.fog, d.down);
  const m = lum(air);
  const out = { ...L, sunOpen: screen(S), sun: screen(S.map((v) => v * (d.near ?? d.beam))), amb: screen(A.map((v, i) => v * d.beam + white * WHITE[i])), zenith: opened(L.zenith, 1), horizon: opened(L.horizon, 1), fog: air.map((v) => m + (v - m) * (0.3 + 0.7 * d.beam)), fogDir: L.fogDir && L.fogDir.map((v) => v * d.beam) };
  if (L.atm) out.atm = { ...L.atm, exposure: L.atm.exposure * e };
  return out;
}
const WHITE = [0.97, 1, 1.05];
const fromLin = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

// tileable noise, drawn slice by slice into a 3D texture on the card: R billows
// (Perlin noise pushed out by Worley cells), G finer cells, B fibres, A slow swell
export const NOISE_N = 64;
const NOISE_FS = `
uniform float uZ;
varying vec2 vNdc;
vec3 h3(vec3 p, float n) {
  // by whole numbers: mod(n, n) may come out as n, and the noise would not close
  p = floor(mod(p + 0.5, n));
  p = fract(p * vec3(0.1031, 0.1030, 0.0973) + 0.013);
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
float worley(vec3 p, float n) {
  p *= n;
  vec3 i = floor(p), f = fract(p);
  float d = 1.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
    vec3 o = vec3(float(x), float(y), float(z));
    vec3 r = o + h3(i + o, n) - f;
    d = min(d, dot(r, r));
  }
  return 1.0 - sqrt(d);
}
float perlin(vec3 p, float n) {
  p *= n;
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float v[8];
  for (int k = 0; k < 8; k++) {
    vec3 o = vec3(float(k & 1), float((k >> 1) & 1), float((k >> 2) & 1));
    v[k] = dot(h3(i + o, n) * 2.0 - 1.0, f - o);
  }
  return mix(mix(mix(v[0], v[1], u.x), mix(v[2], v[3], u.x), u.y), mix(mix(v[4], v[5], u.x), mix(v[6], v[7], u.x), u.y), u.z);
}
float pf(vec3 p, float n) {
  return perlin(p, n) * 0.55 + perlin(p, n * 2.0) * 0.28 + perlin(p, n * 4.0) * 0.14 + perlin(p, n * 8.0) * 0.07;
}
void main() {
  vec3 p = vec3(vNdc * 0.5 + 0.5, uZ);
  float per = pf(p, 4.0) + 0.5;
  float wf = worley(p, 5.0) * 0.6 + worley(p, 10.0) * 0.28 + worley(p, 20.0) * 0.12;
  float bil = clamp((per - (wf - 1.0)) / (2.0 - wf), 0.0, 1.0);
  bil = clamp((bil - 0.42) / 0.42, 0.0, 1.0);
  float fine = worley(p, 8.0) * 0.55 + worley(p, 16.0) * 0.3 + worley(p, 31.0) * 0.15;
  // fibres: ridges of a noise bent by another
  vec3 b = p + 0.06 * vec3(pf(p + 0.3, 2.0), pf(p + 0.6, 2.0), 0.0);
  float fib = 1.0 - abs(perlin(b, 5.0) + 0.42 * perlin(b, 11.0) + 0.14 * perlin(b, 23.0)) * 1.7;
  gl_FragColor = vec4(bil, fine, clamp(fib, 0.0, 1.0), clamp(pf(p, 2.0) * 1.1 + 0.5, 0.0, 1.0));
}`;

// the layers as density, shared by every pass. P = (x east km, n north km,
// height km above sea level); ds = how much of it one sample stands for (km)
const FIELD = `
precision highp sampler3D;
uniform sampler2D uU;
uniform sampler2D uL;
uniform sampler3D uN;
uniform vec4 uMap;
uniform vec4 uMove;
uniform vec4 uBlow;
uniform vec4 uFlow;
uniform vec4 uKindU;
uniform vec4 uKindL;
uniform vec3 uSunDir;
uniform float uExag;
const float KM = ${HEIGHT_KM.toFixed(5)}, DEPTH = ${(255 / DEPTH_K).toFixed(4)}, GRID_END = 1.3;
// where a point is on the grid's warped axes: -1 .. 1 inside it
vec2 gridAt(vec2 p) { return asinh((p - uMap.xy) / uMap.z) / uMap.w; }
// past its edge the grid goes on mirrored, so a deck seen far out keeps its
// own pattern instead of ending in a straight line
vec2 gridUv(vec2 p) {
  vec2 u = gridAt(p);
  return 1.0 - abs(1.0 - abs(vec2(u.x, -u.y) * 0.5 + 0.5));
}
// base, top (km) and optical depth of a layer over a point
vec3 column(sampler2D s, vec2 p) {
  vec4 c = textureLod(s, gridUv(p), 0.0);
  vec2 e = abs(gridAt(p));
  // and thins away between about 290 and 490 km out, where the haze has taken
  // nearly all of it
  float tau = 0.1 * (exp2(c.b * DEPTH) - 1.0) * (1.0 - smoothstep(1.1, GRID_END, max(e.x, e.y)));
  float b = c.g * KM, t = max(c.r * KM, b + 0.05);
  // a cloud thins out in height too where it ends, more from the top than from
  // the base: a rounded shoulder, not a wall
  float thin = mix(0.25, 1.0, sqrt(clamp(tau / 16.0, 0.0, 1.0)));
  t = max(t, b + 0.25);
  float m = mix(b, t, 0.25);
  return vec3(m - (m - b) * thin, m + (t - m) * thin, tau);
}
vec4 nz(vec3 q, float cell, float ds) { return textureLod(uN, q / cell, max(0.0, log2(ds * ${NOISE_N.toFixed(1)} / cell))); }
// the share of a layer's mean density at height h (0 base .. 1 top)
float shapeOf(vec3 P, float h, vec3 c, vec4 kind, vec2 flow, vec2 blow, float ds, bool all) {
  vec2 p = P.xy - blow;
  vec2 q = vec2(dot(p, flow), dot(p, vec2(-flow.y, flow.x)));
  // ice: fibres along the wind, trailing back as they fall
  float ice = 0.0, wet = 0.0;
  float calm = 1.0 - 0.75 * kind.z;
  if (kind.x > 0.02) {
    float s = q.x + (1.0 - h) * 1.6;
    float a = nz(vec3(s * 0.28, q.y, P.z * 3.5), 21.0, ds * 0.6).b;
    float b = all ? nz(vec3(s * 0.22, q.y, P.z * 2.6) + 7.0, 6.5, ds * 0.6).b : 0.68;
    float swell = all ? nz(vec3(p, P.z * 0.5), 46.0, ds).a : 0.41;
    float n = a * 0.5 + b * 0.2 + swell * 0.55;
    // thin cloud is all wisps, thick cloud nearly even
    float hard = mix(1.0, 0.35, smoothstep(0.7, 4.0, c.z)) * mix(1.0, 0.6, kind.z);
    float f = mix(1.0, smoothstep(0.3, 1.02, n) * 2.0, hard);
    // seen from the side it has no level top and base: each bundle of fibres
    // lies at its own height inside the measured ones (the same all the way up,
    // or some places would have none)
    float mid = 0.5 + (all ? clamp((nz(vec3(q.x * 0.3, q.y, 2.0), 13.0, ds).b - 0.68) * 1.6, -0.22, 0.22) : 0.0);
    float wide = mix(0.22, 0.5, smoothstep(0.5, 5.0, c.z)), off = abs(h - mix(mid, 0.5, smoothstep(0.5, 5.0, c.z)));
    ice = f * smoothstep(wide, wide * 0.45, off) * mix(1.9, 1.35, smoothstep(0.5, 5.0, c.z)) * smoothstep(0.0, 0.1, h) * smoothstep(1.0, 0.9, h);
  }
  if (kind.x < 0.98) {
    // the noise repeats: a slow bend and swell of the pattern hide that, and
    // gather separate clouds into groups
    vec4 w = kind.y > 0.05 ? nz(vec3(p, 3.0), 41.0, 0.0) : vec4(0.0, 0.0, 0.0, 0.41);
    p += (w.ga - vec2(0.48, 0.41)) * 14.0 * kind.y;
    float n = nz(vec3(p, P.z * 1.3 * kind.y), 7.3, ds * 0.5).r;
    // a sheet is made of rounded cells, about as wide as it is deep or twice
    // that, with lower cloud between them: its top is a sharp skin over that,
    // lower and more broken where it thins out
    float sheet = (1.0 - kind.y) * calm, roof = 1.0, bump = 0.0;
    if (sheet > 0.02) {
      float low = mix(0.5, 0.62, smoothstep(2.0, 9.0, c.z));
      bump = (1.0 - low) * sheet;
      roof = mix(1.0, low, sheet) + bump * (smoothstep(0.1, 0.95, n) * 0.35 + smoothstep(0.2, 0.75, nz(vec3(p, 6.0), 5.2, ds * 0.5).g) * 0.5);
    }
    // the fine noise only moves that skin: no need of it well under or over
    bool rough = all && (sheet < 0.99 || abs(h - roof) < 0.3);
    float d = rough ? nz(vec3(p, P.z * 1.2) + 3.0, 2.3, ds * 0.6).g : 0.48;
    float e = rough ? nz(vec3(p, P.z * 1.1) + 9.0, 0.9, ds * 0.6).g : 0.48;
    if (all) roof += bump * ((d - 0.45) * 0.6 + (e - 0.45) * 0.36);
    // separate cells (kind.y) leave gaps, as many as the airport counts; a sheet
    // only has a billowed top
    float open = kind.y * (0.76 - (w.a - 0.41) * 1.1);
    float s = (n - open) / (1.0 - open) + 0.55 * smoothstep(0.4, 0.0, kind.y) - 0.75 * h * h * calm;
    s -= ((1.0 - d) * mix(0.34, 0.62, kind.y) + (1.0 - e) * mix(0.2, 0.42, kind.y) - 0.1 - 0.27 * kind.y) * calm * (0.35 + h);
    // the underside is ragged, not cut off; that of a fair weather cloud is flat
    float rag = all && h < 0.36 ? nz(vec3(p, P.z * 0.9) + 5.0, 3.7, ds).r : 0.56;
    s = mix(s, (roof - h) * 3.6, sheet);
    wet = smoothstep(0.0, mix(0.22, 0.3, kind.y), s) * smoothstep(0.0, 0.06 + 0.3 * rag * (1.0 - 0.8 * kind.y), h) * (0.55 + 0.75 * h) * (0.6 + 0.9 * n) / (1.0 - 0.75 * open);
  }
  return mix(wet, ice, kind.x);
}
// under a hole the cloud beside it may be near: not over it in one stride
float hole(vec3 c, float up) { return 0.5 * max(c.y - c.x, 0.2) / (abs(up) + 0.07); }
// how far z is over or under a layer (km); far where it has no cloud
float apart(vec3 c, float z) { return c.z < 0.02 ? 9.0 : max(max(c.x - 0.28 - z, z - c.y), 0.0); }
// a slow wave in the underside, a few hundred metres at most
float dip(vec2 p, vec3 c, float cell, float ds) { return (nz(vec3(p, 1.7), cell, ds).a - 0.5) * min(0.55, 0.45 * (c.y - c.x)); }
// fibres are for high thin ice (cirrus), not for cloud at middle heights or the
// deep cloud that reaches down
// thin water cloud is a veil, or small clouds with gaps between where the
// satellite's finest picture shows it uneven (kind.w)
vec4 puffs(vec4 kind, float tau) { return vec4(kind.x, max(kind.y, kind.w * (1.0 - kind.x) * (1.0 - smoothstep(0.4, 2.5, tau))), kind.zw); }
float fibres(float base) { return smoothstep(4.0, 6.5, base); }
// the thinnest veil fades out: a cut would show the steps the grid is stored in
// as square corners
float thinOut(vec3 c) { return c.z * smoothstep(0.02, 0.045, c.z); }
// density of one layer (1/km) at P
float densU(vec3 P, vec3 c, float ds, bool all, out float h) {
  vec4 kind = vec4(uKindU.x * fibres(c.x), uKindU.yzw);
  float b = c.x + dip(P.xy - uBlow.xy, c, 19.0, ds);
  h = (P.z - b) / (c.y - b);
  if (c.z < 0.02 || h <= 0.0 || h >= 1.0) return 0.0;
  return thinOut(c) / (c.y - c.x) * shapeOf(P, h, c, puffs(kind, c.z), uFlow.xy, uBlow.xy, ds, all);
}
// waves smooth the cloud over the range, not the low deck in the basins
float densL(vec3 P, vec3 c, float ds, bool all, out float h) {
  float b = c.x + dip(P.xy - uBlow.zw, c, 11.0, ds);
  h = (P.z - b) / (c.y - b);
  if (c.z < 0.02 || h <= 0.0 || h >= 1.0) return 0.0;
  return thinOut(c) / (c.y - c.x) * shapeOf(P, h, c, puffs(uKindL * vec4(1.0, 1.0, smoothstep(2.6, 4.0, c.y), 1.0), c.z), uFlow.zw, uBlow.zw, ds, all);
}
float enc(float tau) { return clamp(log2(1.0 + tau * 10.0) / 11.0, 0.0, 1.0); }
float dec(float v) { return (exp2(v * 11.0) - 1.0) * 0.1; }
// optical depth on the way to the sun from P: the measured layers without their
// invented detail; a = the way straight up
float toSun(vec3 P, out float above) {
  float s = 0.0;
  above = 0.0;
  for (int k = 0; k < 2; k++) {
    // where the way to the sun crosses the layer, by its height over P
    for (int i = 0; i < 6; i++) {
      vec3 here = k == 0 ? column(uU, P.xy - uMove.xy) : column(uL, P.xy - uMove.zw);
      float lo = max(P.z, here.x), hi = here.y;
      if (i == 0) above += here.z * clamp((hi - lo) / (here.y - here.x), 0.0, 1.0);
      float z = max(P.z, mix(here.x, here.y, (float(i) + 0.5) / 6.0));
      vec2 at = P.xy + uSunDir.xz * vec2(1.0, -1.0) / max(uSunDir.y, 0.03) * (z - P.z) * uExag;
      vec3 c = k == 0 ? column(uU, at - uMove.xy) : column(uL, at - uMove.zw);
      float seg = max(0.0, min(here.y, c.y) - max(P.z, here.x)) / 6.0;
      if (z > c.x && z < c.y) s += c.z / (c.y - c.x) * seg / max(uSunDir.y, 0.03);
    }
  }
  return s;
}`;

const QUAD_VS = `
attribute vec2 aPos;
uniform float uFar;
varying vec2 vNdc;
void main() { vNdc = aPos; gl_Position = vec4(aPos, uFar, 1.0); }`;

// the light volume: 16 slices over the grid, 8 through each layer
export const LIGHT_Z = 16;
// the measured grid (2 km at best) drawn finer once, through a smooth curve, so
// that no cell edges show from close by
export const FINE_N = 384;
const FINE_FS = `
varying vec2 vNdc;
uniform sampler2D uPic;
uniform sampler2D uNext;
uniform float uCells;
uniform vec4 uMap;
uniform vec4 uShift;
uniform float uMix;
vec3 smoothAt(sampler2D s, vec2 at) {
  vec2 d = asinh((at - uMap.xy) / uMap.z) / uMap.w;
  vec2 p = (vec2(d.x, -d.y) * 0.5 + 0.5) * uCells - 0.5;
  vec2 i = floor(p), f = p - i, a = 1.0 - f;
  vec4 wx = vec4(a.x * a.x * a.x, f.x * f.x * (3.0 * f.x - 6.0) + 4.0, a.x * a.x * (3.0 * a.x - 6.0) + 4.0, f.x * f.x * f.x) / 6.0;
  vec4 wy = vec4(a.y * a.y * a.y, f.y * f.y * (3.0 * f.y - 6.0) + 4.0, a.y * a.y * (3.0 * a.y - 6.0) + 4.0, f.y * f.y * f.y) / 6.0;
  vec3 c = vec3(0.0);
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    ivec2 q = clamp(ivec2(i) + ivec2(x - 1, y - 1), ivec2(0), ivec2(int(uCells) - 1));
    c += wx[x] * wy[y] * texelFetch(s, q, 0).rgb;
  }
  return c;
}
void main() {
  vec2 p = sinh(vec2(vNdc.x, -vNdc.y) * uMap.w) * uMap.z + uMap.xy;
  // between two scans: each carried by the wind to the moment shown
  vec3 c = smoothAt(uPic, p - uShift.xy);
  if (uMix > 0.0) c = mix(c, smoothAt(uNext, p - uShift.zw), uMix);
  gl_FragColor = vec4(c, 1.0);
}`;
// the measured layers with their invented detail, as one map per layer that the
// march and the shadows read: where the wind has carried it, drawn again only
// when it has moved. The second picture says how much thicker than measured
export const DETAIL_N = 1024;
const DETAIL_FS = `
varying vec2 vNdc;
uniform float uWhich;
uniform sampler2D uNear;
uniform sampler2D uNearTo;
uniform vec4 uShift;
layout(location = 1) out vec4 oThick;
${FIELD}
// fibres drawn out along the wind: the noise averaged that way over a few of its
// own cells, or a strand would end as if cut off
float fibre(vec3 q, float cell, float ds) {
  float s = 0.0;
  for (int i = -2; i <= 2; i++) s += nz(q + vec3(float(i) * cell / ${NOISE_N.toFixed(1)}, 0.0, 0.0), cell, ds).b * (3.0 - abs(float(i)));
  return s / 9.0;
}
// finer than the satellite sees (2 km), a layer's thickness is uneven too: the
// mean over a cell stays as measured. Nothing here is longer than about 4 km,
// or by more than about half: the satellite would have seen it
float uneven(vec2 p, vec4 kind, vec2 flow, float z, float ds, float tau) {
  vec2 q = vec2(dot(p, flow), dot(p, vec2(-flow.y, flow.x)));
  // each centred on its own mean: a slice of the noise has not the volume's
  bool up = z < 5.0;
  float along = mix(0.7, 0.5, kind.x);
  float a = nz(vec3(q.x * along, q.y, z), 8.0, ds).a - (up ? 0.425 : 0.44);
  float b = nz(vec3(q.x * along, q.y, z + 5.0), 3.4, ds).a - (up ? 0.5 : 0.585);
  // rolls and cells in water cloud, combed fibres in ice
  float wet = (nz(vec3(q.x * 0.8, q.y, z), 7.3, ds).r - 0.56) * 1.3 + (nz(vec3(q.x * 0.7, q.y, z + 1.0), 3.3, ds).r - 0.56) + (nz(vec3(q, z + 4.0), 2.6, ds).g - 0.48) * 1.7 + (nz(vec3(q, z + 8.0), 1.3, ds).r - 0.56) * 0.7 - (up ? 0.1 : 0.175);
  float ice = fibre(vec3(q.x * 0.33, q.y, z), 7.0, ds) * 0.34 + fibre(vec3(q.x * 0.33, q.y, z + 2.0), 3.0, ds) * 0.33 + fibre(vec3(q.x * 0.33, q.y, z + 3.0), 1.3, ds) * 0.33 - 0.71;
  // a deep deck is nearly even, drawn out along the wind; separate clouds and
  // thin ones are not
  float deck = mix(0.95, 1.0, max(kind.y, 1.0 - smoothstep(4.0, 20.0, tau)));
  // the thinner a veil, the more of it is streaks with open sky between
  float open = kind.x * (1.0 - smoothstep(0.3, 2.0, tau));
  return exp(clamp(mix(1.6, 1.0, kind.x) * ((a * 2.4 + b * 2.6) * mix(1.0, 0.35, kind.x) + mix(wet * mix(1.2, 1.5, kind.y), ice * mix(3.5, 6.0, open), kind.x)) * mix(1.0, 0.75, kind.z) * deck, mix(-1.8, -3.5, open), 1.4) - 0.08 - 0.05 * open);
}
// where a cloud ends is only known to a pixel of the satellite: the edge is
// frayed inside that, along the wind for ice
vec2 fray(vec2 p, vec4 kind, vec2 flow, float z, float ds) {
  vec2 q = vec2(dot(p, flow) * mix(1.0, 0.35, kind.x), dot(p, vec2(-flow.y, flow.x)));
  vec4 a = nz(vec3(q, z), 9.0, ds), b = nz(vec3(q, z + 3.0), 3.1, ds);
  // never so far over so short a way that the edge would fold over itself
  vec2 o = vec2((a.a - 0.41) * 6.0 + (b.a - 0.41) * 2.4 + (b.r - 0.56) * 0.35, (a.r - 0.56) * 1.2 + (b.g - 0.48) * 0.35);
  // ice has its fibres for that: more than a little would pull them into swirls
  return (flow * o.x * 1.3 + vec2(-flow.y, flow.x) * o.y) * (1.0 - 0.6 * kind.z) * (1.0 - 0.75 * kind.x);
}
void main() {
  vec2 p = sinh(vec2(vNdc.x, -vNdc.y) * uMap.w) * uMap.z + uMap.xy;
  bool up = uWhich < 0.5;
  vec4 kind = up ? uKindU : uKindL;
  vec2 flow = up ? uFlow.xy : uFlow.zw, blow = up ? uBlow.xy : uBlow.zw, mv = up ? uMove.xy : uMove.zw;
  float base = up ? textureLod(uU, gridUv(p - mv), 0.0).g * KM : 0.0;
  if (base > 0.1) kind.x *= fibres(base);
  vec2 stretch = cosh(vNdc * uMap.w) * uMap.z * uMap.w * 2.0 / ${DETAIL_N.toFixed(1)};
  // nothing finer than the map can hold, or it shows as rows of dots
  float ds = max(stretch.x, stretch.y);
  vec2 at = p - mv + fray(p - blow, kind, flow, up ? 4.0 : 14.0, ds);
  vec4 c = up ? textureLod(uU, gridUv(at), 0.0) : textureLod(uL, gridUv(at), 0.0);
  float tau = 0.1 * (exp2(c.b * DEPTH) - 1.0);
  float k = c.b > 0.004 ? uneven(p - blow, kind, flow, up ? 2.0 : 11.0, ds, tau) : 1.0;
  // a hole inside a cloud is never quite empty: the march strides over what is,
  // and would miss the cloud beside it
  tau = max(tau * k, 0.024 * smoothstep(0.02, 0.05, tau));
  gl_FragColor = vec4(c.rg, log2(1.0 + tau * 10.0) / DEPTH, 1.0);
  vec2 far = min(textureLod(uNear, gridUv(p - uShift.xy), 0.0).rg, textureLod(uNearTo, gridUv(p - uShift.zw), 0.0).rg);
  oThick = vec4(k / 4.0, up ? far.x : far.y, 0.0, 1.0);
}`;
const LIGHT_FS = `
varying vec2 vNdc;
uniform float uZ;
${FIELD}
void main() {
  vec2 d = vec2(vNdc.x, -vNdc.y);
  vec2 p = sinh(d * uMap.w) * uMap.z + uMap.xy;
  float up = step(7.5, uZ);
  vec3 c = up > 0.5 ? column(uU, p - uMove.xy) : column(uL, p - uMove.zw);
  float a;
  float s = toSun(vec3(p, mix(c.x, c.y, (uZ - up * 8.0) / 7.0)), a);
  gl_FragColor = vec4(enc(s), enc(a), 0.0, 1.0);
}`;

// shadows on the ground: what is left of the sunlight at the height uShade.z
// (R) and 1.6 km over it (G), along the sun's rays, over the terrain box
const SHADE_KM = 1.6;
const SHADE_FS = `
varying vec2 vNdc;
uniform vec4 uShade;
${FIELD}
float left(vec2 p, float z) {
  float s = 0.0;
  for (int k = 0; k < 2; k++) {
    vec3 here = vec3(0.0);
    // the layer is where the ray meets it, not over the point: look twice
    vec2 at = p;
    for (int j = 0; j < 3; j++) {
      here = k == 0 ? column(uU, at - uMove.xy) : column(uL, at - uMove.zw);
      at = p + uSunDir.xz * vec2(1.0, -1.0) / max(uSunDir.y, 0.03) * (max(mix(here.x, here.y, 0.4) - z, 0.0)) * uExag;
    }
    float n = 8.0;
    for (float i = 0.5; i < n; i++) {
      float h = mix(here.x, here.y, i / n);
      if (h < z) continue;
      vec2 q = p + uSunDir.xz * vec2(1.0, -1.0) / max(uSunDir.y, 0.03) * (h - z) * uExag;
      vec3 P = vec3(q, h);
      float r;
      float d = k == 0 ? densU(P, column(uU, q - uMove.xy), 0.25, false, r) : densL(P, column(uL, q - uMove.zw), 0.25, false, r);
      s += d * (here.y - here.x) / n / max(uSunDir.y, 0.12);
    }
  }
  // light scattered a little still comes from about where the sun is
  return exp(-0.35 * s);
}
void main() {
  vec2 p = uShade.xy + vNdc * uShade.w;
  gl_FragColor = vec4(left(p, uShade.z), left(p, uShade.z + ${SHADE_KM.toFixed(1)}), 0.0, 1.0);
}`;

const DEPTH_VS = `
attribute vec3 aPos;
uniform mat4 uMVP;
uniform float uExag;
void main() { gl_Position = uMVP * vec4(aPos.x, aPos.y * uExag, aPos.z, 1.0); }`;

const MARCH_FS = `
precision highp sampler3D;
varying vec2 vNdc;
uniform mat4 uInvVP;
uniform vec3 uEye;
// a sampler is lowp unless told otherwise: distances would come in steps
uniform highp sampler2D uDepth;
uniform vec2 uTexel;
uniform sampler3D uV;
uniform vec4 uSpan;
uniform vec3 uSunE[${SUN_ROWS}];
uniform vec3 uSkyE;
uniform vec3 uGroundE;
uniform vec4 uTowns[2];
uniform vec3 uTownE;
uniform float uExpo;
uniform float uOver;
uniform float uStep;
uniform float uPass;
uniform vec4 uMurk;
uniform float uClear;
uniform sampler2D uUk;
uniform sampler2D uLk;
uniform vec3 uZenith;
uniform vec3 uHorizon;
layout(location = 1) out vec4 oGround;
${FIELD}
${HAZE}
${atmosGLSL}
// the sky's own brighter rim (shaders.js atmosphere) holds for what stands in it
float gGain = 1.0;
vec3 curve(vec3 L) { return shown(1.0 - exp(-uExpo * gGain * max(L, 0.0))); }
// the clear sky behind, in the same units
vec3 skyLin(vec3 dir) {
  float t = pow(smoothstep(-0.02, 0.6, dir.y), 0.6);
  vec3 g = mix(uHorizon, uZenith, t);
  vec3 lin = mix(g / 12.92, pow((g + 0.055) / 1.055, vec3(2.4)), step(0.04045, g));
  vec3 n = -log(1.0 - min(lin, 0.98)) / uExpo;
  return uAtmW > 0.0 ? mix(n, skyLight(vec3(dir.x, max(dir.y, 0.0), dir.z)), uAtmW) : n;
}
vec3 sunAt(float z) {
  float k = clamp(z / ${SUN_KM.toFixed(1)}, 0.0, ${(SUN_ROWS - 1.001).toFixed(3)});
  int i = int(k);
  return mix(uSunE[i], uSunE[i + 1], k - float(i));
}
float hg(float mu, float g) { return 0.0795775 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5); }
// what the air leaves of light from distance d (km) at height z
vec3 airLeft(float d, float z) {
  float a = uEye.y / uExag;
  float dz = z - a;
  float thin = abs(dz) < 0.05 ? exp(-a / 8.0) : 8.0 * (exp(-a / 8.0) - exp(-z / 8.0)) / dz;
  float low = abs(dz) < 0.05 ? exp(-max(a - 1.1, 0.0) / 1.5) : 1.5 * (exp(-max(a - 1.1, 0.0) / 1.5) - exp(-max(z - 1.1, 0.0) / 1.5)) / dz;
  return exp(-d * (vec3(0.0058, 0.0135, 0.0290) * thin + uFogK.y * 0.7 * clamp(low, 0.0, 1.0)));
}
// how far a ray goes to climb dz (km) with the round earth under it, now rising
// by up per km: no more, so that it never steps over a layer
float rise(float dz, float up) { float r = sqrt(up * up + dz / 3662.5); return up > 0.0 ? 2.0 * dz / (r + up) : 7325.0 * (r - up); }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
// the land far out drops below the flat map's horizon with the round earth
float bend(float d) { float f = max(d - 60.0, 0.0); return f * f / 14650.0; }
float distOf(vec2 uv, float z) {
  vec4 w = uInvVP * vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
  return distance(w.xyz / w.w, uEye);
}
void main() {
  vec4 a = uInvVP * vec4(vNdc, -1.0, 1.0);
  vec4 b = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(b.xyz / b.w - a.xyz / a.w);
  vec2 uv = vNdc * 0.5 + 0.5;
  // the ground in front: this texel and its neighbours, so that both pictures
  // reach past the ridge line and the full-size depth can cut them there
  float hit = 1e5;
  bool open = false;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = uv + vec2(float(x), float(y)) * 1.5 * uTexel;
    float z = textureLod(uDepth, o, 0.0).r;
    if (z >= 1.0) open = true;
    else if ((x == 0 && y == 0) || hit > 9e4) hit = distOf(o, z);
  }
  // the ground under open sky, 1.1 km up, drops away with the round earth (bend):
  // a ray a little under level misses it and goes on to meet the clouds far out
  float slope = dir.y / uExag, h = max(uEye.y / uExag - 1.1, 0.0), q = h + slope * 60.0, disc = slope * slope - q / 3662.5;
  float end = slope >= 0.0 ? 1e4 : q <= 0.0 ? h / -slope : disc >= 0.0 ? 60.0 - (slope + sqrt(disc)) * 7325.0 : 1e4;
  if (!open) end = hit;
  gGain = uAtmW > 0.0 ? 1.0 + uLow * exp(-degrees(asin(clamp(dir.y, 0.0, 1.0))) / ${RIM_DEG.toFixed(1)}) : 1.0;
  gGain *= mix(1.0, uOver, smoothstep(0.0, 0.16, -dir.y));
  float mu = dot(dir, uSunDir);
  float one = 0.72 * hg(mu, 0.82) + 0.28 * hg(mu, -0.12);
  float two = hg(mu, 0.62), few = hg(mu, 0.3);
  float t = 0.05, T = 1.0, far = 0.0, seen = 0.0;
  vec3 L = vec3(0.0);
  vec4 ground = vec4(0.0, 0.0, 0.0, 0.0);
  bool saved = false;
  float jit = fract(ign(gl_FragCoord.xy) + uPass);
  float last = 0.0;
  float came = 0.0, slow = -1.0;
  // STEPS bounds the steps that look inside a cloud, the costly ones. Strides
  // through clear air have as many again of their own: a ray that runs a long way
  // under a thin deck whose base rises with it used them all up before it got
  // there and left a round hole in the deck
  float looks = 0.0;
  for (int i = 0; i < STEPS + STEPS; i++) {
    if (!saved && t >= hit) {
      saved = true;
      ground = vec4(L, T);
      if (!open) break;
    }
    if (t >= end || T < 0.025 || looks >= float(STEPS)) break;
    vec3 w = uEye + dir * t;
    float d = length(w.xz - uEye.xz);
    vec3 P = vec3(w.x, -w.z, w.y / uExag + bend(d));
    // shorter steps where the cloud before was thick: its face is what one sees
    float ds = clamp(min(uStep * t, 0.8 / max(last, 0.01)), 0.045, 5.0);
    // over, under and between the layers: straight to the next one
    float up = slope + 2.0 * max(d - 60.0, 0.0) / 14650.0;
    // upward along the curve the round earth puts on a ray, not a straight line:
    // that went past the deck for a ray near level, and the deck ended in a
    // straight line a little over it
    float go = P.z < uSpan.x ? rise(uSpan.x - P.z, up)
      : P.z > uSpan.w ? (up < 0.0 ? (uSpan.w - P.z) / up : -1.0)
      : P.z > uSpan.y && P.z < uSpan.z ? (up < 0.0 ? (uSpan.y - P.z) / up : rise(uSpan.z - P.z, up)) : 0.0;
    if (go < 0.0) { t = 1e5; if (hit > 9e4) break; continue; }
    if (go > 0.0) { t += max(go + ds * jit * 0.5, 0.02); continue; }
    vec2 far2 = abs(P.xy - uMap.xy);
    if (max(far2.x, far2.y) > uMap.z * sinh(GRID_END * uMap.w)) { if (hit > 9e4) break; t = 1e5; continue; }
    vec3 cu = column(uU, P.xy - uMove.xy), cl = column(uL, P.xy - uMove.zw);
    // clear air here: on by how far the nearest cloud over or under can be
    float gap = min(apart(cu, P.z), apart(cl, P.z));
    if (gap > 0.0) {
      last = 0.0;
      // the least stride: a thin layer is not stepped over, however far off
      float least = min(ds, 0.4 * max(min(cu.y - cu.x, cl.y - cl.x), 0.2) / (abs(up) + 0.07));
      // far out a stride may be longer: what it could step over is less than a pixel
      float side = 1.2 + 0.12 * length(far2), steep = abs(up) + 27.0 / (30.0 + t);
      float hop = max(least, 0.8 * min(
        cu.z < 0.02 ? max(textureLod(uUk, gridUv(P.xy - uMove.xy), 0.0).g * 63.75, min(0.3 + 0.022 * t, hole(cu, up))) : min(apart(cu, P.z) / steep, side),
        cl.z < 0.02 ? max(textureLod(uLk, gridUv(P.xy - uMove.zw), 0.0).g * 63.75, min(0.3 + 0.022 * t, hole(cl, up))) : min(apart(cl, P.z) / steep, side)));
      came = hop > ds * 1.5 && t >= slow ? hop * (0.85 + 0.15 * jit) : 0.0;
      t += came > 0.0 ? came : hop;
      continue;
    }
    // a long stride ended inside a cloud: back, and in by short steps, or the
    // cloud would begin wherever the stride did
    if (came > ds * 1.5) { slow = t; t -= came; came = 0.0; continue; }
    came = 0.0;
    // at least a dozen looks on the way through a thin layer, or the pattern of
    // the steps shows in it
    ds = min(ds, 0.07 * min(cu.z > 0.02 && P.z > cu.x - 0.3 ? cu.y - cu.x : 9.0, cl.z > 0.02 && P.z < cl.y ? cl.y - cl.x : 9.0) / (abs(up) + 0.07) + 0.045);
    float s = t + ds * jit;
    looks += 1.0;
    w = uEye + dir * s;
    P = vec3(w.x, -w.z, w.y / uExag + bend(length(w.xz - uEye.xz)));
    float hu, hl;
    // finer than one step: the passes of a still picture each look elsewhere
    // inside it, and a pixel is far smaller
    float du = densU(P, cu, ds * 0.4, true, hu), dl = densL(P, cl, ds * 0.4, true, hl);
    // half of what ice crystals scatter goes on almost straight ahead: that light
    // still shows the sky behind (delta scaling)
    du *= 1.0 - 0.5 * uKindU.x;
    // from inside a cloud there would be nothing to see: the air close by is
    // kept clear
    float dens = (du + dl) * smoothstep(0.25 * uClear, uClear, s);
    last = dens;
    if (dens > 0.001) {
      bool low = dl > du;
      float h = low ? hl : hu;
      // the last few hundred metres toward the sun with all the detail, the
      // rest from the light volume
      vec3 sd = vec3(uSunDir.x, -uSunDir.z, uSunDir.y / uExag);
      float ts = 0.0, r;
      float reach = low ? 0.45 : 0.9;
      for (int k = 0; k < NEAR; k++) {
        float q = (float(k) + 0.5) / float(NEAR);
        vec3 S = P + sd * reach * q * q * 1.6;
        float len = reach * 3.2 * q / float(NEAR);
        ts += (low ? densL(S, cl, 0.12, false, r) : densU(S, cu, 0.2, false, r)) * len;
      }
      vec3 V = P + sd * reach;
      vec3 cv = low ? cl : cu;
      float hv = clamp((V.z - cv.x) / (cv.y - cv.x), 0.0, 1.0);
      vec2 lv = textureLod(uV, vec3(gridUv(V.xy), ((low ? 0.5 : 8.5) + hv * 7.0) / ${LIGHT_Z.toFixed(1)}), 0.0).rg;
      // the light volume holds the measured layers; the detail over this point
      // thickens and thins them
      float k = 4.0 * (low ? textureLod(uLk, gridUv(P.xy - uMove.zw), 0.0).r : textureLod(uUk, gridUv(P.xy - uMove.xy), 0.0).r);
      ts += dec(lv.x) * k;
      float tu = dec(textureLod(uV, vec3(gridUv(P.xy), ((low ? 0.5 : 8.5) + clamp(h, 0.0, 1.0) * 7.0) / ${LIGHT_Z.toFixed(1)}), 0.0).g) * k;
      float under = low ? cl.z * h : cu.z * h + cl.z;
      // light scattered many times spreads through the layer like heat through a
      // slab (diffusion, asymmetry 0.86): what comes in from the lit side falls
      // evenly to the far one, and more of it moves that way than back. So a top
      // sends back only what does not leak through, and a thick base is dark
      float me = clamp((tu + 0.02) / (ts + 0.02), max(uSunDir.y, 0.02), 1.0);
      // open2: the sky's share runs brighter toward the sun (mean 1)
      float in1 = ts * me, slab = 1.0 / (1.0 + 0.105 * (in1 + under)), open2 = (0.88 + 1.5 * few) / (1.0 + 0.105 * (tu + under));
      float side = (me - max(uSunDir.y, 0.02)) / (1.02 - max(uSunDir.y, 0.02));
      vec3 E = sunAt(P.z);
      float many = 1.0 - exp(-0.3 * (in1 + under));
      float to = max(0.5 + 0.105 * under + 0.645 * mix(dir.y, mu, side), 0.1);
      vec3 S = E * (one * exp(-ts) + (1.0 - many) * (0.5 * two * exp(-0.28 * ts) + 0.25 * few * exp(-0.1 * ts)) + many * 0.2387 * me * (0.667 + me) * to * slab);
      // the ground under a thick part is darker than the land on average
      float shut = 3.6 / (2.6 + 0.105 * (cl.z + (low ? 0.0 : cu.z)));
      S += (uSkyE * max(0.5 + 0.105 * under + 0.645 * dir.y, 0.1) + uGroundE * shut * max(0.5 + 0.105 * tu - 0.645 * dir.y, 0.1)) * open2;
      // town lights on the undersides: as from an even disc below, so a low cloud
      // over the streets has the most and one far off or high up little
      if (uTownE.r > 0.0) for (int i = 0; i < 2; i++) {
        float R = uTowns[i].z * uTowns[i].z, H = R + (P.z - 1.0) * (P.z - 1.0);
        vec2 o = P.xy - uTowns[i].xy;
        float q = H / (H + dot(o, o));
        S += uTownE * uTowns[i].w * R / H * q * q / (1.0 + 0.105 * under);
      }
      float keep = exp(-dens * ds);
      vec3 al = airLeft(s, P.z);
      // the air on the way there lies in the clouds' shade as well
      L += T * (1.0 - keep) * (S * al + (skyLin(dir) * uMurk.a + uMurk.rgb * (0.5 + 0.5 * min(shut, 1.4))) * (1.0 - al));
      T *= keep;
    }
    t += ds;
  }
  if (!saved) ground = vec4(L, T);
  // the picture already holds the sky's screen colour: what is added makes the
  // sum come out as if both had been light
  vec3 back = skyLin(dir);
  gl_FragColor = vec4(max(curve(back * T + L) - curve(back) * T, 0.0), 1.0 - T);
  float ga = 1.0 - ground.a;
  oGround = vec4(ga > 0.001 ? curve(ground.rgb / ga) * ga : vec3(0.0), ga);
}`;

// back to full size with a small tent filter
const OVER_FS = `
varying vec2 vNdc;
uniform sampler2D uPic;
uniform vec2 uTexel;
uniform float uOnly;
void main() {
  vec2 uv = vNdc * 0.5 + 0.5;
  vec4 c = texture2D(uPic, uv) * 0.25;
  for (int i = 0; i < 4; i++) {
    vec2 o = vec2(i < 2 ? -0.75 : 0.75, i == 0 || i == 2 ? -0.75 : 0.75);
    c += texture2D(uPic, uv + o * uTexel) * 0.1875;
  }
  gl_FragColor = uOnly > 0.5 ? vec4(vec3(c.a), 1.0) : c;
}`;

// how bright a thick low cloud over the middle of a small city is on the screen
// at night (light, not screen value): dim, warm, brighter than the clear sky
// there, as cloud sends the light back down that the open sky lets out
export const TOWN_LIT = [0.05, 0.038, 0.026];

export const cloudSource = (name, steps = 110, near = 2) => ({
  noise: { vs: QUAD_VS, fs: NOISE_FS },
  fine: { vs: QUAD_VS, fs: FINE_FS },
  detail: { vs: QUAD_VS, fs: DETAIL_FS },
  light: { vs: QUAD_VS, fs: LIGHT_FS },
  shade: { vs: QUAD_VS, fs: SHADE_FS },
  depth: { vs: DEPTH_VS, fs: "void main() { gl_FragColor = vec4(1.0); }" },
  march: { vs: QUAD_VS, fs: `#define STEPS ${steps}\n#define NEAR ${near}\n${MARCH_FS}` },
  over: { vs: QUAD_VS, fs: OVER_FS },
})[name];
