// Northern lights low on the northern horizon, from the `aurora` field of our
// /api/weather snapshot (NOAA SWPC). Almost always there are none. The server
// decides whether they can be seen from Bend (Kp and the OVATION view line);
// here the probability sets the brightness, the distance to the oval sets how
// high the glow stands, and daylight, moonlight, cloud and smoke wash it out.
// Pure.
import { BEND } from "./astro.js";

// the newest OVATION forecast that still counts
export const MAX_AURORA_MS = 2 * 3600000;
const SKEW_MS = 5 * 60000;
const KM_PER_DEG = 111.2;
const R_KM = 6371;
// heights of the oxygen green (557.7 nm) and red (630 nm) emission, km
export const GREEN_KM = 120;
export const RED_KM = 250;
const RAD = Math.PI / 180;

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const fin = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// validAurora: the snapshot's aurora field checked, or null
export function validAurora(raw, serverMs, fixture) {
  if (!isObj(raw) || raw.source !== "swpc" || !fin(raw.kp, 0, 9) || typeof raw.visible !== "boolean") return null;
  const out = { kp: raw.kp, visible: raw.visible, stale: raw.stale === true };
  if (!raw.visible) return out;
  const t = typeof raw.time === "string" && raw.time.length < 40 ? Date.parse(raw.time) : NaN;
  if (!fin(raw.probability, 1, 100) || !fin(raw.edgeLat, fixture ? 36 : 44, 53) || !(t > Date.UTC(2000, 0, 1) && t < Date.UTC(2100, 0, 1))) return null;
  // a forecast is 30 to 90 minutes ahead; an old one says nothing about now
  if (!fixture && !(serverMs - t <= MAX_AURORA_MS && t - serverMs <= MAX_AURORA_MS + SKEW_MS)) return null;
  return { ...out, probability: raw.probability, edgeLat: raw.edgeLat, time: new Date(t).toISOString() };
}

// elevation (degrees) above a flat horizon of a point hKm high whose ground
// point is dKm away, on a round earth
export function elevation(hKm, dKm) {
  const a = dKm / R_KM;
  if (a <= 0) return 90;
  return Math.atan((Math.cos(a) - R_KM / (R_KM + hKm)) / Math.sin(a)) / RAD;
}

const hhmm = new Map();
function clock(ms, zone) {
  if (!hhmm.has(zone)) hhmm.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }));
  return hhmm.get(zone).format(ms);
}

const NONE = { k: 0, green: 0, red: 0, reach: 0, line: "" };

// scene from the data alone: k (0..1) brightness on a clear dark night, green
// and red the elevations (degrees) of the two bands. opts: { enabled, mode,
// zone }
export function auroraScene(snap, opts) {
  if (!opts.enabled) return { ...NONE, state: "off" };
  if (opts.mode && opts.mode !== "now") return { ...NONE, state: "moment" };
  const a = snap && snap.aurora;
  if (!a) return { ...NONE, state: "missing" };
  if (!a.visible) return { ...NONE, state: "none" };
  // brightness is a look: a quarter at the 10 percent floor, full at 60
  const k = 0.25 + 0.75 * clamp((a.probability - 10) / 50, 0, 1);
  // the nearest aurora is the highest in the sky; kept low even when the
  // oval comes overhead (a glow on the northern horizon, not a dome)
  const d = Math.max(0, a.edgeLat - BEND.lat) * KM_PER_DEG;
  const green = clamp(elevation(GREEN_KM, d), 2, 7);
  const red = clamp(elevation(RED_KM, d), green + 4, 14);
  const line = `northern lights possible low in the north on a dark clear night: Kp ${a.kp.toFixed(1)}, ${Math.round(a.probability)}% (NOAA SWPC, ${clock(Date.parse(a.time), opts.zone || "America/Los_Angeles")})${a.stale ? " (stale)" : ""}`;
  // a recorded storm whose oval passed over Bend: how far south it reached (km)
  const reach = a.edgeLat < 44 ? (BEND.lat - a.edgeLat) * KM_PER_DEG : 0;
  return { k, green, red, reach, state: "forecast", line };
}

// what is left of it in this sky: gone by nautical twilight's end (sun above
// -8 degrees), dimmed by a bright high moon, by cloud cover and smoke (0..1)
export function seenShare(sky, cover, smoke) {
  const dark = 1 - smooth(-14, -8, sky.sun.alt);
  const moon = 1 - 0.7 * sky.moon.frac * smooth(-2, 25, sky.moon.alt);
  const clear = 1 - clamp(cover || 0, 0, 1);
  return dark * moon * clear * (1 - 0.8 * clamp(smoke || 0, 0, 1));
}

// uniforms for the sky pass (gl.js, shaders.js): strength and the two
// elevations in radians. The lowest live tier draws
// none but a recorded storm (record.js, with fewer curtains).
export function auroraLight(scene, sky, cover, smoke, tier) {
  const k = scene && (tier > 1 || scene.reach) ? scene.k * seenShare(sky, cover, smoke) : 0;
  return [k < 0.01 ? 0 : k, k < 0.01 ? 0 : scene.green * RAD, k < 0.01 ? 0 : scene.red * RAD];
}

// what the world publishes: why there is or is not a glow
export function auroraState(scene, light, tier) {
  if (scene.state !== "forecast") return scene.state;
  if (tier <= 1 && !scene.reach) return "low-tier";
  return light[0] > 0 ? "visible" : "washed";
}

// bearing of the geomagnetic pole from Bend, degrees east of true north (IGRF-14
// 2025 pole 80.8 N 72.8 W): the arc is centred there
export const MAG_NORTH_DEG = 10.7;
