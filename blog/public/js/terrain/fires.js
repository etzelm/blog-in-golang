// Active fires for the world, from the `fires` field of our /api/weather
// snapshot (NASA FIRMS satellite detections, VIIRS 375 m and MODIS 1 km).
// A detection says "something in this pixel was hot when the satellite
// passed" and how much heat it gave off (fire radiative power, MW). The flames
// are far smaller than the pixel and their place in it is unknown, so the
// shader (shaders.js, uFire) scatters as many burning 30 m patches over the
// pixel as that power accounts for, and darkens the ground. With no detections nothing is
// drawn and the readout says nothing. Pure.

import { toKm, ago } from "./wx.js";

// the terrain box the server cuts detections to
export const BOX = { north: 44.45, south: 43.7, west: -122.4, east: -120.95 };
// texture cell: 125 m, or 250 m on the low tier (a 375 m pixel is 0.42 km
// across as a disc, so it still covers more than one cell)
export const TEXEL_KM = { fine: 0.125, low: 0.25 };
// empty border around the box, so clamped lookups outside it read nothing
export const MARGIN_KM = 4;
// Flames near 1000 K give off about 57 kW per square metre (Stefan-Boltzmann).
export const FLAME_MW_M2 = 0.057;
// a burning patch is 30 m of flame front about 3 m deep (our assumption)
export const PATCH_KM = 0.03;
export const FRONT_M2 = 90;
// the texture's G channel is the share of patches alight, up to this
export const SHARE_MAX = 0.2;
export const MAX_FIRES = 4000;
// a detection older than this is not "active"
export const WINDOW_MIN = 24 * 60;
const SKEW_MS = 5 * 60000;

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const fin = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;

function when(x) {
  const ms = typeof x === "string" && x.length < 40 ? Date.parse(x) : NaN;
  return ms > Date.UTC(2000, 0, 1) && ms < Date.UTC(2100, 0, 1) ? ms : NaN;
}

// validFires: the snapshot's fires field checked, or null. Each detection is
// [lat, lon, scan km, track km, age minutes at asOf, nominal pixel m, fire
// radiative power MW].
export function validFires(raw, serverMs, fixture) {
  if (!isObj(raw) || raw.source !== "firms" || !Array.isArray(raw.d)) return null;
  const t = when(raw.asOf);
  // recorded fixtures keep their recorded moment
  if (!(t <= serverMs + SKEW_MS) || (!fixture && serverMs - t > 15 * 60000)) return null;
  const d = raw.d.slice(0, MAX_FIRES).filter((v) => Array.isArray(v) && v.length === 7 && fin(v[0], -90, 90) && fin(v[1], -180, 180) && fin(v[2], 0.1, 10) && fin(v[3], 0.1, 10) && fin(v[4], 0, WINDOW_MIN) && (v[5] === 375 || v[5] === 1000) && fin(v[6], 0, 1e5));
  return { asOf: new Date(t).toISOString(), d, stale: raw.stale === true };
}

// the radius (km) of a disc with the satellite pixel's area (the pixel's
// heading is not in the data)
export const radiusKm = (scan, track) => Math.sqrt((scan * track) / Math.PI);

// where the texture sits in grid km: x and n of its north-west corner, its
// width and height, and its size in cells
export function fireGeo(lon0, lat0, texel) {
  const [x0, n0] = toKm(BOX.west, BOX.north, lon0, lat0);
  const [x1, n1] = toKm(BOX.east, BOX.south, lon0, lat0);
  const w = Math.ceil((x1 - x0 + 2 * MARGIN_KM) / texel);
  const h = Math.ceil((n0 - n1 + 2 * MARGIN_KM) / texel);
  return { geo: [x0 - MARGIN_KM, n0 + MARGIN_KM, w * texel, h * texel], w, h };
}

// the share of the pixel's 30 m patches that burn, from its radiant power
export function burning(scan, track, mw) {
  const alight = mw / FLAME_MW_M2 / FRONT_M2;
  return Math.min(SHARE_MAX, (alight * PATCH_KM * PATCH_KM) / (scan * track));
}

// two channels per cell: R the share of the cell inside a pixel footprint, G
// the share of its patches alight there. Overlapping detections take the larger value.
export function fireTexture(d, lon0, lat0, texel) {
  if (!d || !d.length || !Number.isFinite(lon0) || !Number.isFinite(lat0)) return null;
  const { geo, w, h } = fireGeo(lon0, lat0, texel);
  const px = new Uint8Array(w * h * 2);
  for (const [lat, lon, scan, track, , , mw] of d) {
    const [x, n] = toKm(lon, lat, lon0, lat0);
    const cx = (x - geo[0]) / texel, cy = (geo[1] - n) / texel;
    const r = radiusKm(scan, track) / texel;
    const share = burning(scan, track, mw) / SHARE_MAX;
    for (let j = Math.max(0, Math.floor(cy - r - 1)); j < Math.min(h, Math.ceil(cy + r + 1)); j++) {
      for (let i = Math.max(0, Math.floor(cx - r - 1)); i < Math.min(w, Math.ceil(cx + r + 1)); i++) {
        const q = Math.hypot(i + 0.5 - cx, j + 0.5 - cy);
        const core = Math.round(255 * Math.min(1, Math.max(0, r - q + 0.5)));
        const lit = Math.round(core * share);
        const k = (j * w + i) * 2;
        if (core > px[k]) px[k] = core;
        if (lit > px[k + 1]) px[k + 1] = lit;
      }
    }
  }
  return { w, h, px, geo };
}

// the texture is rebuilt only when the detections or the cell size change:
// the same object means no new upload
let lastKey = "";
let lastTex = null;
function textureOf(d, lon0, lat0, texel) {
  const key = `${texel}@${lon0},${lat0}:${d.map((v) => [...v.slice(0, 4), v[6]].join()).join(";")}`;
  if (key !== lastKey) {
    lastKey = key;
    lastTex = fireTexture(d, lon0, lat0, texel);
  }
  return lastTex;
}

const stamp = new Map();
function date(ms, zone) {
  if (!stamp.has(zone)) stamp.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric", year: "numeric" }));
  return stamp.get(zone).format(ms);
}

const NONE = { tex: null, count: 0, line: "" };

// scene state for a validated snapshot. opts: { enabled, mode (time
// control), now (ms), lon0, lat0, tier, zone }
export function fireScene(snap, opts) {
  if (!opts.enabled) return { ...NONE, state: "off" };
  if (opts.mode && opts.mode !== "now") return { ...NONE, state: "moment" };
  const f = snap && snap.fires;
  if (!f) return { ...NONE, state: "missing" };
  const fixture = snap.status === "fixture";
  const asOf = Date.parse(f.asOf);
  // minutes since asOf, on the server's clock
  const since = fixture ? 0 : Math.max(0, (opts.now - (snap.skewMs || 0) - asOf) / 60000);
  const d = f.d.filter((v) => v[4] + since <= WINDOW_MIN);
  const tex = textureOf(d, opts.lon0, opts.lat0, opts.tier === 1 ? TEXEL_KM.low : TEXEL_KM.fine);
  if (!tex) return { ...NONE, state: "none" };
  const newest = Math.min(...d.map((v) => v[4]));
  const age = fixture
    ? `newest ${ago(newest * 60000).replace(" ago", " before")} the end of ${date(asOf, opts.zone || "America/Los_Angeles")} (recorded)`
    : `newest ${ago((newest + since) * 60000)}`;
  const sensors = [[375, "VIIRS 375 m"], [1000, "MODIS 1 km"]].filter(([m]) => d.some((v) => v[5] === m)).map((s) => s[1]).join(" and ");
  return { tex, count: d.length, state: "active", line: `fires: ${d.length} satellite detection${d.length === 1 ? "" : "s"} in 24 h, ${age} (NASA FIRMS ${sensors})${f.stale ? " (stale)" : ""}` };
}
