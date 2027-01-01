// Live weather for the world: maps our /api/weather snapshot (NOAA/NWS
// observations, forecast grid, MRMS radar) onto scene parameters. Pure.
// What is measured drives the scene; what is drawn but not measured (cloud
// texture, streaks, flakes) is procedural detail inside those limits.

import { validSat, satTexture, satLine, satOver } from "./sat.js";
import { BEND } from "./astro.js";

export const R_KM = 6371.0088;
// the snapshot is too old to show as current past this age
export const MAX_AGE_MS = 15 * 60000;
// a station report of precipitation the radar does not show is drawn as a
// disc of this radius around the station
export const STATION_KM = 8;
// stand-in reflectivity for a station report, by intensity
export const STATION_DBZ = { light: 20, moderate: 30, heavy: 40 };

// the local equirectangular frame of the terrain grids (see interact.lonLat)
export function toKm(lon, lat, lon0, lat0) {
  const k = Math.PI / 180;
  return [(lon - lon0) * k * R_KM * Math.cos(lat0 * k), (lat - lat0) * k * R_KM];
}

// reflectivity in dBZ for a cell code; NaN where the radar cannot see
export const dbzOf = (c) => (c === 0 ? 0 : c >= 254 ? NaN : c / 2);

// rain rate from reflectivity (Marshall-Palmer, Z = 200 R^1.6), mm/h
export const rateOf = (dbz) => (dbz < 5 || !(dbz === dbz) ? 0 : Math.pow(Math.pow(10, dbz / 10) / 200, 1 / 1.6));

// drawing density 0..1 from the rain rate: 1 at 25 mm/h and above
export const densityOf = (dbz) => Math.min(1, Math.log1p(rateOf(dbz)) / Math.log1p(25));

// bytes of a base64 string, or null for anything else
function b64(s) {
  if (typeof s !== "string") return null;
  let bin;
  try {
    bin = atob(s);
  } catch (e) {
    return null;
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function enc(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

// the most cells a radar box may have, and the most station discs drawn
export const MAX_RADAR_CELLS = 1 << 20;
export const MAX_LOCAL = 32;
// the highest reflectivity code that is a measurement (100 dBZ); 254 and 255
// mean no coverage
export const MAX_DBZ_CODE = 200;
// station observations older than this (server time) are not shown
export const MAX_OBS_MS = 2 * 3600000;
// a client clock this far from the server's is skew, not data
export const SKEW_MS = 5 * 60000;

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const fin = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;
const str = (x, max = 200) => typeof x === "string" && x.length <= max;

// milliseconds of an ISO time in 2000..2099, else NaN
function when(x) {
  const ms = typeof x === "string" && x.length < 40 ? Date.parse(x) : NaN;
  return ms > Date.UTC(2000, 0, 1) && ms < Date.UTC(2100, 0, 1) ? ms : NaN;
}

// a radar box with a sane size and place
function radarOk(r) {
  return isObj(r) && Number.isInteger(r.rows) && Number.isInteger(r.cols) && r.rows > 0 && r.cols > 0 && r.rows * r.cols <= MAX_RADAR_CELLS && fin(r.step, 1e-6, 1) && fin(r.north, -90, 90) && fin(r.west, -180, 180);
}

// RGBA texture over the radar box: R density, G kind (0 none/unknown, 1 rain,
// 2 snow, 3 hail; x80), B 255 where the radar sees, A 255 radar / 128 station
export function precipTexture(snap) {
  const r = snap && snap.radar;
  if (!radarOk(r)) return null;
  const dbz = b64(r.dbz);
  const kind = r.kind ? b64(r.kind) : null;
  const n = r.rows * r.cols;
  if (!dbz || dbz.length !== n || (r.kind && (!kind || kind.length !== n))) return null;
  const px = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const d = dbzOf(dbz[i]);
    const seen = d === d;
    const k = kind && kind[i] < 254 ? kind[i] : 0;
    px[i * 4] = seen ? Math.round(densityOf(d) * 255) : 0;
    px[i * 4 + 1] = Math.min(3, k) * 80;
    px[i * 4 + 2] = seen ? 255 : 0;
    px[i * 4 + 3] = 255;
  }
  // stations win locally where the radar shows nothing
  const kmPerRow = r.step * (Math.PI / 180) * R_KM;
  for (const lp of Array.isArray(snap.localPrecip) ? snap.localPrecip.slice(0, MAX_LOCAL) : []) {
    if (!isObj(lp)) continue;
    const row = (r.north - lp.lat) / r.step, col = (lp.lon - r.west) / r.step;
    const rad = STATION_KM / kmPerRow;
    const v = Math.round(densityOf(STATION_DBZ[lp.intensity] || 30) * 255);
    const g = lp.kind === "snow" ? 160 : lp.kind === "mix" ? 240 : 80;
    for (let y = Math.max(0, Math.floor(row - rad * 1.5)); y < Math.min(r.rows, row + rad * 1.5); y++) {
      for (let x = Math.max(0, Math.floor(col - rad * 2)); x < Math.min(r.cols, col + rad * 2); x++) {
        // columns are narrower than rows by cos(lat)
        const dx = (x + 0.5 - col) * Math.cos((lp.lat * Math.PI) / 180), dy = y + 0.5 - row;
        const f = 1 - Math.hypot(dx, dy) / rad;
        if (f <= 0) continue;
        const i = (y * r.cols + x) * 4;
        const val = Math.round(v * Math.min(1, f * 2));
        if (val > px[i]) {
          px[i] = val;
          px[i + 1] = g;
          px[i + 3] = 128;
        }
      }
    }
  }
  return { w: r.cols, h: r.rows, px };
}

// where the radar box sits in grid km: x and n of the north-west corner,
// km per column and per row
export function texGeo(snap, lon0, lat0) {
  const r = snap && snap.radar;
  if (!radarOk(r) || !Number.isFinite(lon0) || !Number.isFinite(lat0)) return null;
  const [x0, n0] = toKm(r.west, r.north, lon0, lat0);
  const [x1, n1] = toKm(r.west + r.cols * r.step, r.north - r.rows * r.step, lon0, lat0);
  return [x0, n0, (x1 - x0) / r.cols, (n0 - n1) / r.rows];
}

// the curtains of precipitation: one per block of b x b cells with any
// density, at the block centre (grid km), strongest cell's density and kind
export function curtains(tex, geo, b = 1, max = 4096) {
  const out = [];
  if (!tex) return out;
  for (let y = 0; y < tex.h; y += b) {
    for (let x = 0; x < tex.w; x += b) {
      let d = 0, k = 0;
      for (let j = y; j < Math.min(tex.h, y + b); j++) {
        for (let i = x; i < Math.min(tex.w, x + b); i++) {
          const p = (j * tex.w + i) * 4;
          if (tex.px[p] > d) {
            d = tex.px[p];
            k = tex.px[p + 1] / 80;
          }
        }
      }
      if (d > 8) out.push({ x: geo[0] + (x + b / 2) * geo[2], n: geo[1] - (y + b / 2) * geo[3], d: d / 255, kind: Math.round(k) });
    }
  }
  // densest first, so a cap drops the faintest
  out.sort((a, c) => c.d - a.d);
  return out.slice(0, max);
}

const hhmm = new Map();
function clock(ms, zone) {
  if (!hhmm.has(zone)) hhmm.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }));
  return hhmm.get(zone).format(ms);
}

// "4 min ago", "1 h 5 min ago"
export function ago(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
}

// the texture of a validated snapshot is built once, so the same answer seen
// again (a tier change, the time control) is the same object and is not
// uploaded to the GPU again
const TEXTURES = new WeakMap();
function textureOf(snap) {
  if (!TEXTURES.has(snap)) TEXTURES.set(snap, precipTexture(snap));
  return TEXTURES.get(snap);
}

// the sky's word where the drawn one denies the airport's. What an instrument
// misses that reports a clear sky hangs above 12,000 ft
function skyWord(text, cover) {
  if (cover < 0.08) return "Clear";
  if (cover < 0.35) return "Mostly clear";
  if (/\bpartly\b/i.test(text)) return "Cloudy";
  return cover > 0.8 ? "High cloud" : "Some high cloud";
}

// whether a share of cloud drawn (0 to 1, null: not known) contradicts the words.
// clear: how much a clear sky may have
function deniedBy(text, cover, clear) {
  if (cover === null) return false;
  if (/\bpartly\b/i.test(text)) return cover < 0.08 || cover > 0.92;
  if (/\b(mostly (clear|sunny)|few clouds)\b/i.test(text)) return cover > 0.65;
  if (/\b(clear|sunny|fair)\b/i.test(text)) return cover > clear;
  return /\b(overcast|cloudy)\b/i.test(text) && cover < 0.35;
}

const CLEAR = { active: false, cover: 0, baseKm: null, wind: null, snowKm: null, fog: 0, tex: null };

// scene parameters and readout for a snapshot. opts: { enabled, mode
// (time control), now (ms), zone }
export function scene(raw, opts) {
  const now = opts.now;
  const zone = opts.zone || "America/Los_Angeles";
  if (!opts.enabled) return { ...CLEAR, state: "off", lines: [] };
  if (!raw) return { ...CLEAR, state: "loading", lines: [] };
  // a snapshot straight from the network is checked here with the client
  // clock taken as right (skew 0); validSnapshot()'s result carries its skew
  const snap = raw.skewMs !== undefined ? raw : validSnapshot(raw);
  if (!snap) return { ...CLEAR, state: "unavailable", lines: [] };
  // ages run on the server's clock: skewMs is how far the client clock was
  // from the server's when the snapshot arrived (validSnapshot), 0 for a raw one
  const skew = snap.skewMs || 0;
  const age = now - skew - Date.parse(snap.now);
  // recorded test data (WEATHER=fixtures on the server) keeps its recorded
  // times and says so; it is never shown as live
  const fixture = snap.status === "fixture";
  if (snap.status === "unavailable" || (!fixture && !(age < MAX_AGE_MS)) || (!snap.bend && !snap.radar)) {
    // the readout is hidden: clear sky with the real sun and moon, no error,
    // and no box taking room from the peak labels (data-world-wx says why)
    return { ...CLEAR, state: "unavailable", lines: [] };
  }
  if (opts.mode && opts.mode !== "now") {
    return { ...CLEAR, state: "moment", lines: ["Live weather applies to Now; clear sky shown"] };
  }
  const b = snap.bend;
  const c = snap.clouds;
  const w = snap.wind;
  // wind blows from fromDeg: drift toward fromDeg + 180 (east, north km/s)
  let wind = null;
  if (w) {
    const to = ((w.fromDeg + 180) * Math.PI) / 180;
    const v = (w.kmh / 3600);
    wind = [Math.sin(to) * v, Math.cos(to) * v];
  }
  const tex = textureOf(snap);
  // the satellite, when it can be used, says where the clouds are
  const sat = snap.satellite;
  const placed = sat && sat.used ? sat : null;
  const out = {
    active: true,
    state: fixture ? "fixture" : snap.status === "live" ? "live" : "partial",
    cover: placed ? placed.mean : c ? c.cover : 0,
    baseKm: placed ? (placed.baseM != null ? placed.baseM / 1000 : null) : c && c.baseM != null ? c.baseM / 1000 : null,
    cloudSource: placed ? "satellite" : c ? c.source : null,
    // true when the sheet's height is not measured by a station
    floor: placed ? placed.baseSrc === "estimate" : !!c && c.source === "forecast",
    sat: placed ? satTexture(placed) : null,
    satField: placed,
    wind,
    snowKm: snap.snowLevel ? snap.snowLevel.m / 1000 : null,
    snowSource: snap.snowLevel ? snap.snowLevel.source : null,
    fog: snap.fog ? snap.fog.density : 0,
    visKm: b && b.visMi != null ? b.visMi * 1.609344 : null,
    precipSource: snap.precipSource,
    echo: snap.radar ? snap.radar.echo : 0,
    tex,
    fixture: snap.fixture || "",
  };
  const lines = [];
  let denied = "";
  if (b) {
    // words that the drawn sky denies give way to its own: the airport's
    // instrument sees no cloud above 12,000 ft and calls such a sky clear. Clouds
    // drawn as volumes are counted themselves, not the older picture of them
    const seen = opts.solid ? opts.over : placed ? (placed.mean + satOver(placed, [placed.west, placed.south, placed.east, placed.north])(BEND.lon, BEND.lat)) / 2 : c && c.source === "forecast" ? c.cover : null;
    // a station that reports a broken or overcast layer (its own, not the forecast's) is not overruled by a picture with a gap over Bend
    if (b.text && !(c && c.source !== "forecast" && c.cover >= 0.75) && deniedBy(b.text, seen, opts.solid ? 0.1 : 0.4)) denied = skyWord(b.text, seen);
    const parts = [denied || b.text || "Conditions not reported"];
    if (b.tempF != null) parts.push(`${b.tempF}°F`);
    if (b.windMph != null) parts.push(b.windMph === 0 ? "calm" : `wind ${b.windDir ? b.windDir + " " : ""}${b.windMph} mph${b.gustMph ? ", gusts " + b.gustMph : ""}`);
    lines.push(`${b.name}: ${parts.join(", ")}`);
  }
  const src = [];
  if (b) src.push(`${b.station} ${clock(Date.parse(b.time), zone)}${b.stale ? " (stale)" : ""}`);
  if (snap.radar) src.push(`radar ${ago(now - skew - Date.parse(snap.radar.time))}${snap.radar.echo === 0 ? ", no echo (weak coverage east of the crest)" : ""}`);
  else src.push("radar unavailable");
  if (snap.precipSource === "station" || snap.precipSource === "radar+station") {
    src.push(`precipitation also from ${snap.localPrecip.map((p) => p.station).join(", ")} (radar shows none there)`);
  }
  // clouds drawn as volumes come from other data and say so themselves
  if (opts.solid) src.push(opts.solid);
  else if (sat) src.push(satLine(sat, now - skew - Date.parse(sat.time), ago));
  if (!opts.solid && !placed && c && c.source === "forecast") src.push("cloud cover: forecast");
  src.push("NOAA");
  lines.push((out.fixture ? `Fixture "${out.fixture}" · ` : "") + src.join(" · "));
  out.denied = denied;
  out.lines = lines;
  return out;
}

// Daylight under cloud. The whole light on level ground falls with the cover k
// to 1 - 0.75 k^3.4 of clear (F. Kasten and G. Czeplak, "Solar and terrestrial
// radiation dependent on the amount and type of cloud", Solar Energy 24, 177,
// 1980): the direct sun reaches the share of the ground the clouds leave open,
// and the rest arrives scattered, nearly white instead of sky blue. The picture
// is exposed for it as it is for low sun, but not all the way, so a grey day
// stays a grey day. above: seen from over the clouds (1), exposed for their
// tops; between 0 and 1 while the camera passes the base (nearDeck).
// Gives the mean light (sun, amb) and the light where no cloud is in the way
// (sunOpen, ambOpen), as screen values.
const LUM = [0.2126, 0.7152, 0.0722];
const lum = (v) => v[0] * LUM[0] + v[1] * LUM[1] + v[2] * LUM[2];

// The sheet of cloud has no thickness, so going through it would be a flash of
// white from one frame to the next. Close to it, within PASS_KM of the eye, it
// thins out (nearDeck, 1 to 0), and the light turns from that under it to that
// over it (overDeck, 0 to 1). km: how far the eye is over the base
export const PASS_KM = 0.12;
const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
export const nearDeck = (km) => ease((Math.abs(km) - 0.02) / (PASS_KM - 0.02));
export const overDeck = (km) => ease((km + PASS_KM) / (2 * PASS_KM));
export const CLOUD_WHITE = [0.97, 1, 1.05];
export const throughCloud = (k) => 1 - 0.75 * Math.pow(k, 3.4);
export function cloudLight(L, k, above) {
  const up = Math.max(0, L.dir ? L.dir[1] : 0.5);
  const S = L.sun.map((v) => Math.pow(v, 2.2));
  const A = L.amb.map((v) => Math.pow(v, 2.2));
  const n = throughCloud(k);
  const e = Math.pow(n, -0.75 * (1 - above));
  const scattered = Math.max(0, n * (lum(S) * up + lum(A)) - (1 - k) * (lum(S) * up + lum(A))) / lum(CLOUD_WHITE);
  const screen = (v) => v.map((x) => Math.pow(x * e, 1 / 2.2));
  return { sun: screen(S.map((v) => v * (1 - k))), amb: screen(A.map((v, i) => v * (1 - k) + scattered * CLOUD_WHITE[i])), sunOpen: screen(S), ambOpen: screen(A) };
}

// light under the measured cloud: less direct sun, more diffuse sky, fewer
// stars; nothing changes when the weather is off or clear. By day the ground's
// light is cloudLight's, by night a plain dimming (L.lin, light.js)
export function dim(L, wx, above = 0) {
  if (!wx || !wx.active || !(wx.cover > 0)) return L;
  const k = Math.min(1, wx.cover);
  const s = 1 - 0.75 * k;
  const a = 1 + 0.35 * k;
  const grey = (v) => {
    const m = (v[0] + v[1] + v[2]) / 3;
    return [v[0] + (m - v[0]) * k * 0.7, v[1] + (m - v[1]) * k * 0.7, v[2] + (m - v[2]) * k * 0.7];
  };
  const day = L.lin || 0;
  const night = { sun: L.sun.map((v) => v * s), amb: L.amb.map((v) => v * a), sunOpen: L.sun, ambOpen: L.amb };
  const lit = day > 0 ? cloudLight(L, k, above) : night;
  const ground = {};
  for (const n of ["sun", "amb", "sunOpen", "ambOpen"]) ground[n] = night[n].map((v, i) => v + (lit[n][i] - v) * day);
  return { ...L, ...ground, zenith: grey(L.zenith), horizon: grey(L.horizon), fog: grey(L.fog), sunK: L.sunK * (1 - k), stars: L.stars * (1 - k), glow: L.glow * (1 - k) };
}

const STATUSES = ["live", "partial", "unavailable", "fixture"];
const SOURCES = ["radar", "radar+station", "station", "none", "unknown"];

function validBend(b, serverMs, fixture) {
  if (!isObj(b) || !str(b.name) || !str(b.station)) return null;
  const t = when(b.time);
  if (!(t <= serverMs + SKEW_MS) || (!fixture && serverMs - t > MAX_OBS_MS)) return null;
  const out = { name: b.name, station: b.station, time: new Date(t).toISOString(), stale: b.stale === true };
  if (str(b.text)) out.text = b.text;
  // -60..60 C
  if (fin(b.tempF, -76, 140)) out.tempF = b.tempF;
  // 0..100 m/s
  if (fin(b.windMph, 0, 223)) out.windMph = b.windMph;
  if (fin(b.gustMph, 0, 223)) out.gustMph = b.gustMph;
  if (str(b.windDir, 3)) out.windDir = b.windDir;
  if (fin(b.visMi, 0, 100)) out.visMi = b.visMi;
  return out;
}

function validRadar(r, serverMs, fixture) {
  if (!radarOk(r)) return null;
  const t = when(r.time);
  if (!(t <= serverMs + SKEW_MS) || (!fixture && serverMs - t > MAX_AGE_MS)) return null;
  const n = r.rows * r.cols;
  const dbz = b64(r.dbz);
  if (!dbz || dbz.length !== n) return null;
  // codes between a real echo and the no-coverage marks are not measurements
  let cleaned = false;
  for (let i = 0; i < n; i++) {
    if (dbz[i] > MAX_DBZ_CODE && dbz[i] < 254) {
      dbz[i] = 254;
      cleaned = true;
    }
  }
  const out = { rows: r.rows, cols: r.cols, step: r.step, north: r.north, west: r.west, time: new Date(t).toISOString(), echo: Number.isInteger(r.echo) && r.echo >= 0 && r.echo <= n ? r.echo : 0, dbz: cleaned ? enc(dbz) : r.dbz, stale: r.stale === true };
  if (r.kind !== undefined) {
    const kind = b64(r.kind);
    if (kind && kind.length === n) out.kind = r.kind;
  }
  return out;
}

// validSnapshot: a /api/weather body checked and cut down to what the scene
// reads, or null when it cannot be used at all (not an object, version not 1,
// unknown status, no valid server time). Unknown fields are ignored; a field
// of the wrong type or outside what the world can hold (-60..60 C, 0..100 m/s,
// a radar grid whose size does not match its cells, reflectivity codes above
// 100 dBZ) is dropped, so that piece of weather is not drawn. Ages are the
// server's: an observation is old by the server's `now` minus its own time,
// and skewMs lets scene() count the time since arrival without the client
// clock being right. Observations too old (radar 15 min, station 2 h) or from
// the future are dropped; with nothing left the status is "unavailable".
export function validSnapshot(raw, clientNowMs) {
  if (!isObj(raw) || raw.v !== 1 || !STATUSES.includes(raw.status)) return null;
  const serverMs = when(raw.now);
  if (!(serverMs === serverMs)) return null;
  const fixture = raw.status === "fixture";
  const out = { v: 1, status: raw.status, now: new Date(serverMs).toISOString(), skewMs: Number.isFinite(clientNowMs) ? clientNowMs - serverMs : 0 };
  const bend = validBend(raw.bend, serverMs, fixture);
  if (bend) out.bend = bend;
  const c = raw.clouds;
  if (isObj(c) && fin(c.cover, 0, 1)) out.clouds = { cover: c.cover, baseM: fin(c.baseM, -500, 20000) ? c.baseM : null, source: str(c.source) ? c.source : null };
  const w = raw.wind;
  // 100 m/s is 360 km/h
  if (isObj(w) && fin(w.fromDeg, -720, 720) && fin(w.kmh, 0, 360)) out.wind = { fromDeg: ((w.fromDeg % 360) + 360) % 360, kmh: w.kmh };
  if (isObj(raw.fog) && fin(raw.fog.density, 0, 1)) out.fog = { density: raw.fog.density };
  const sl = raw.snowLevel;
  if (isObj(sl) && fin(sl.m, -500, 9000)) out.snowLevel = { m: sl.m, source: str(sl.source) ? sl.source : null };
  const sat = validSat(raw.satellite, serverMs, fixture);
  if (sat) out.satellite = sat;
  const radar = validRadar(raw.radar, serverMs, fixture);
  if (radar) out.radar = radar;
  out.precipSource = SOURCES.includes(raw.precipSource) ? raw.precipSource : "unknown";
  out.localPrecip = (Array.isArray(raw.localPrecip) ? raw.localPrecip : [])
    .filter((p) => isObj(p) && str(p.station) && fin(p.lat, -90, 90) && fin(p.lon, -180, 180))
    .slice(0, MAX_LOCAL)
    .map((p) => ({ station: p.station, lat: p.lat, lon: p.lon, intensity: typeof p.intensity === "string" && Object.hasOwn(STATION_DBZ, p.intensity) ? p.intensity : undefined, kind: p.kind === "rain" || p.kind === "snow" || p.kind === "mix" ? p.kind : undefined }));
  out.fixture = str(raw.fixture, 100) ? raw.fixture : "";
  if (!out.bend && !out.radar) out.status = "unavailable";
  return out;
}
