// Snow on the ground for the world, from the `snow` field of our
// /api/weather snapshot: a NOAA SNODAS depth grid (model output, 1 km), or
// when that is missing a fit of NRCS SNOTEL station depth against elevation.
// The shader turns depth into cover with our own elevation, slope and
// aspect (shaders.js SNOW). With neither, the fixed snow line stays and the
// readout says nothing about snow. Pure.

import { toKm } from "./wx.js";

// server encoding: mm per code step (254 = 2.54 m or more), and no data
export const MM_PER_CODE = 10;
export const NO_DATA = 255;
// cover starts at about this depth (thinner is a trace the model spreads
// over most of the box)
export const THRESHOLD_MM = 25;
// the most cells a snow grid may have
export const MAX_CELLS = 1 << 18;
// a model day older than this is not shown (the server drops it at 80 h);
// station readings older than 6 h are not "now"
export const MAX_GRID_MS = 80 * 3600000;
export const MAX_FIT_MS = 6 * 3600000;
// a fit with no snow at any station: the zero line far above every peak
export const NONE_KM = 99;
const SKEW_MS = 5 * 60000;

// The stations stand near the crest or west of it, and height alone knows
// nothing of the rain shadow: on 2026-12-26 SNODAS had the fit's depth near
// the crest, a third of it 18 km east and a tenth at 30 km. So the fit is
// thinned east of CREST_LON, to half at SHADOW_KM (one day's comparison; the
// depth grid replaces it as soon as it is there).
export const CREST_LON = -121.72;
export const SHADOW_KM = 14;
export const rainShadow = (kmEast) => 1 / (1 + (Math.max(0, kmEast) / SHADOW_KM) ** 3);

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const fin = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;

function when(x) {
  const ms = typeof x === "string" && x.length < 40 ? Date.parse(x) : NaN;
  return ms > Date.UTC(2000, 0, 1) && ms < Date.UTC(2100, 0, 1) ? ms : NaN;
}

function b64len(s) {
  if (typeof s !== "string") return -1;
  try {
    return atob(s).length;
  } catch (e) {
    return -1;
  }
}

// validSnow: the snapshot's snow field checked and cut down to what the
// scene reads, or null. Ages run on the server clock; recorded fixtures
// keep their recorded age.
export function validSnow(raw, serverMs, fixture) {
  if (!isObj(raw)) return null;
  const t = when(raw.time);
  if (!(t <= serverMs + SKEW_MS)) return null;
  if (raw.source === "snodas") {
    if (!fixture && serverMs - t > MAX_GRID_MS) return null;
    if (!Number.isInteger(raw.rows) || !Number.isInteger(raw.cols) || raw.rows < 1 || raw.cols < 1 || raw.rows * raw.cols > MAX_CELLS) return null;
    if (!fin(raw.step, 1e-6, 1) || !fin(raw.north, -90, 90) || !fin(raw.west, -180, 180)) return null;
    if (b64len(raw.depth) !== raw.rows * raw.cols) return null;
    const date = typeof raw.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : new Date(t).toISOString().slice(0, 10);
    return { source: "snodas", time: new Date(t).toISOString(), date, rows: raw.rows, cols: raw.cols, step: raw.step, north: raw.north, west: raw.west, depth: raw.depth, stale: raw.stale === true };
  }
  if (raw.source === "snotel") {
    if (!fixture && serverMs - t > MAX_FIT_MS) return null;
    const f = raw.fit;
    if (!isObj(f) || !Number.isInteger(f.n) || f.n < 1) return null;
    if (f.none === true) return { source: "snotel", time: new Date(t).toISOString(), fit: { zeroKm: NONE_KM, mmPerKm: 0, n: f.n }, stale: raw.stale === true };
    // up to 10 m of snow per km of height, a zero line from -1 to 9 km
    if (!fin(f.mmPerM, 1e-6, 10) || !fin(f.zeroM, -1000, 9000)) return null;
    return { source: "snotel", time: new Date(t).toISOString(), fit: { zeroKm: f.zeroM / 1000, mmPerKm: f.mmPerM * 1000, n: f.n }, stale: raw.stale === true };
  }
  return null;
}

// RGBA texture over the snow grid: R the depth code, G 255 where the model
// has a value, B and A 255
export function snowTexture(s) {
  if (!s || s.source !== "snodas") return null;
  const bin = atob(s.depth);
  const n = s.rows * s.cols;
  const px = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const c = bin.charCodeAt(i);
    const ok = c !== NO_DATA;
    px[i * 4] = ok ? c : 0;
    px[i * 4 + 1] = ok ? 255 : 0;
    px[i * 4 + 2] = 255;
    px[i * 4 + 3] = 255;
  }
  return { w: s.cols, h: s.rows, px };
}

// where the grid sits in grid km: x and n of the north-west corner, km per
// column and per row (as wx.texGeo)
export function snowGeo(s, lon0, lat0) {
  if (!s || s.source !== "snodas" || !Number.isFinite(lon0) || !Number.isFinite(lat0)) return null;
  const [x0, n0] = toKm(s.west, s.north, lon0, lat0);
  const [x1, n1] = toKm(s.west + s.cols * s.step, s.north - s.rows * s.step, lon0, lat0);
  return [x0, n0, (x1 - x0) / s.cols, (n0 - n1) / s.rows];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;

// the texture is rebuilt only when the grid changes: every poll brings a
// new snapshot object, but the grid changes once a day, and the same
// texture object means no new upload
let lastKey = "";
let lastTex = null;
function textureOf(s) {
  const key = `${s.rows}x${s.cols}@${s.north},${s.west},${s.step}:${s.depth}`;
  if (key !== lastKey) {
    lastKey = key;
    lastTex = snowTexture(s);
  }
  return lastTex;
}

const LINE = { mode: 0, tex: null, fit: null, line: "" };

// scene state for a validated snapshot. opts: { enabled, mode (time
// control) }. mode 0 = fixed line, 1 = depth grid, 2 = station fit.
export function snowScene(snap, opts) {
  if (!opts.enabled) return { ...LINE, state: "off" };
  if (opts.mode && opts.mode !== "now") return { ...LINE, state: "moment" };
  const s = snap && snap.snow;
  if (!s) return { ...LINE, state: "line" };
  const stale = s.stale ? " (stale)" : "";
  if (s.source === "snodas") {
    return { mode: 1, tex: textureOf(s), fit: null, state: "snodas", line: `snow: NOAA SNODAS model, ${day(s.date)}${stale}` };
  }
  return { mode: 2, tex: null, fit: [s.fit.zeroKm, s.fit.mmPerKm], state: "snotel", line: `snow: ${s.fit.n} NRCS SNOTEL stations (provisional), fitted to elevation${stale}` };
}
