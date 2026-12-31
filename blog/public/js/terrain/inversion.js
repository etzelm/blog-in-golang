// Winter valley inversions, from the `inversion` field of our /api/weather
// snapshot (NWS valley stations against NRCS SNOTEL air temperatures): cold
// fog or haze fills the basin up to the estimated top, and the peaks above
// it stay clear and sunlit. With no data, old data or no inversion nothing
// is drawn and nothing is said. Pure, apart from the GLSL text.

import { header, grid, coreGrid, NOISE, HAZE } from "./shaders.js";

// the oldest reading of an inversion may be this old (server time)
export const MAX_INVERSION_MS = 3 * 3600000;
const SKEW_MS = 5 * 60000;
// the layer lies in the basin east of the Cascade crest; west of this
// longitude is another air mass
export const CREST_LON = -121.75;
// a reported cloud base this close to the top, or below it, is the fog itself
export const FOG_CLOUD_KM = 0.15;
// The layer dims the view by exp(-extinction * km). Extinction comes from the
// visibility the valley stations measure (Koschmieder: 3.912 / visibility).
// They report nothing beyond 10 miles, so from there on it is only known to be
// small: at most 3.912 / 16.1, less in drier air.
export const KOSCHMIEDER = 3.912;
export const FAR_KM = 16;
export const FOG_SIGMA = [4, 15]; // fog never thinner or thicker than this
export const FOG_USUAL = 9; // fog with no visibility reported

export function extinction(v) {
  const s = v.visKm != null ? KOSCHMIEDER / Math.max(0.05, v.visKm) : 0;
  if (v.kind === "fog") return s ? Math.min(FOG_SIGMA[1], Math.max(FOG_SIGMA[0], s)) : FOG_USUAL;
  return v.visKm != null && v.visKm < FAR_KM ? Math.min(FOG_SIGMA[0], s) : (KOSCHMIEDER / FAR_KM) * v.density;
}

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const fin = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;

function when(x) {
  const ms = typeof x === "string" && x.length < 40 ? Date.parse(x) : NaN;
  return ms > Date.UTC(2000, 0, 1) && ms < Date.UTC(2100, 0, 1) ? ms : NaN;
}

// validInversion: the snapshot's inversion field checked, or null
export function validInversion(raw, serverMs, fixture) {
  if (!isObj(raw) || (raw.kind !== "fog" && raw.kind !== "haze")) return null;
  if (!fin(raw.topM, 0, 4000) || !fin(raw.density, 0, 1) || !fin(raw.strengthC, 0, 40)) return null;
  if (raw.visKm !== undefined && !fin(raw.visKm, 0, 200)) return null;
  const t = when(raw.time);
  if (!(t <= serverMs + SKEW_MS) || (!fixture && serverMs - t > MAX_INVERSION_MS)) return null;
  return { kind: raw.kind, topM: raw.topM, density: raw.density, strengthC: raw.strengthC, visKm: raw.visKm ?? null, time: new Date(t).toISOString() };
}

const CLEAR = { sigma: 0, valley: 0, topKm: 0, kind: "", line: "" };

// scene state: sigma is the layer's extinction per km, valley (0..1) the
// strength of the plain valley fog term where the layer is not drawn.
// opts: { enabled, mode }
export function inversionScene(snap, opts) {
  if (!opts.enabled) return { ...CLEAR, state: "off" };
  if (opts.mode && opts.mode !== "now") return { ...CLEAR, state: "moment" };
  const v = snap && snap.inversion;
  if (!v) return { ...CLEAR, state: "none" };
  // snow or rain at a station nearby falls from cloud over the cold air: the
  // sky above it is not clear, and its clouds are drawn as measured
  if (snap.localPrecip && snap.localPrecip.length) return { ...CLEAR, state: "precip" };
  const ft = (Math.round((v.topM / 0.3048) / 100) * 100).toLocaleString("en-US");
  // where every station sees as far as it can report there is no haze to name
  const what = v.kind === "haze" && !(v.visKm != null && v.visKm < FAR_KM) ? "cold air" : v.kind;
  const line = `valley inversion: ${what} below about ${ft} ft (estimated), ${Math.round(v.strengthC * 1.8)}°F warmer above (NWS, NRCS SNOTEL)`;
  const sigma = extinction(v);
  return { sigma, valley: Math.min(1, sigma / FOG_SIGMA[0]), topKm: v.topM / 1000, kind: v.kind, state: v.kind, line };
}

// Above the layer the air is clear: the station's low visibility and its
// "cloud" at fog height describe the basin floor only, so they neither thicken
// the distance haze nor dim the sun on the peaks. wx is the scene's weather,
// frame what the renderer draws of it.
export function clearAbove(wx, frame, inv) {
  const out = { ...wx, fog: 0, visKm: null };
  if (!(wx.baseKm != null && wx.baseKm <= inv.topKm + FOG_CLOUD_KM)) return { wx: out, frame };
  return { wx: { ...out, cover: 0, baseKm: null }, frame: frame && { ...frame, cover: 0, deckKm: 0, topKm: 0 } };
}

// The layer: one sheet at the top of the cold air. Its opacity follows the
// depth of air under it along the sight line (ground from the height grids),
// so it thins to nothing at the shore and terrain above it stands clear.
const vs = `
attribute vec2 aPos;
uniform mat4 uMVP;
uniform float uExag;
uniform float uTopKm;
uniform vec4 uBox;
uniform vec3 uEye;
varying vec3 vPos;
varying vec2 vEdge;
varying float vDist;
void main() {
  vec2 xn = mix(uBox.xy, uBox.zw, aPos);
  vPos = vec3(xn.x, uTopKm * uExag, -xn.y);
  vEdge = aPos;
  vDist = distance(vPos, uEye);
  gl_Position = uMVP * vec4(vPos, 1.0);
}`;

const fs = `
uniform float uExag;
uniform float uTopKm;
uniform float uWest;
uniform float uSigma;
uniform float uHaze;
uniform vec2 uDrift;
uniform vec3 uEye;
uniform vec3 uSun;
uniform float uSunK;
uniform vec3 uAmb;
${HAZE}
${grid("W")}
${coreGrid}
uniform float uHasCore;
varying vec3 vPos;
varying vec2 vEdge;
varying float vDist;
${NOISE}
void main() {
  vec2 xn = vec2(vPos.x, -vPos.z);
  float h = uHasCore > 0.5 && inC(xn, 1.0) ? hC(xn) : hW(xn);
  vec2 q = (xn - uDrift) * 0.55;
  float cl = vnoise(q) * 0.6 + vnoise(q * 2.7 + 5.2) * 0.4;
  // billows on fog; haze has a flat, even top
  float deep = uTopKm + (cl - 0.5) * 0.06 * (1.0 - uHaze) - h;
  if (deep <= 0.0) discard;
  vec3 dir = normalize(vPos - uEye);
  float path = deep * uExag / max(-dir.y, 0.12);
  float a = (1.0 - exp(-uSigma * path)) * smoothstep(0.0, 0.025, deep);
  a *= smoothstep(uWest - 3.0, uWest + 3.0, xn.x);
  vec2 e = min(vEdge, 1.0 - vEdge);
  a *= smoothstep(0.0, 0.06, min(e.x, e.y));
  // lit from above by sun or moon and the sky
  vec3 col = uSun * (0.12 + 0.38 * uSunK) + uAmb * 1.15;
  col *= mix(mix(0.86, 1.06, cl), 1.0, uHaze);
  col = mix(col, mix(uFog, col, 0.5) * vec3(1.0, 0.94, 0.84), uHaze);
  col = hazed(col, vDist, vPos.xz - uEye.xz);
  gl_FragColor = vec4(col, a);
}`;

export const inversionSource = () => ({ vs: header(true, "vs") + vs, fs: header(true, "fs") + fs });
