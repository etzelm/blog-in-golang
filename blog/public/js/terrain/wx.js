// Live weather for the world: maps our /api/weather snapshot (NOAA/NWS
// observations, forecast grid, MRMS radar) onto scene parameters. Pure.
// What is measured drives the scene; what is drawn but not measured (cloud
// texture, streaks, flakes) is procedural detail inside those limits.

export const R_KM = 6371.0088;
// the snapshot is too old to show as current past this age
export const MAX_AGE_MS = 15 * 60000;
// clouds and fog drift along the measured wind, sped up this much so the
// motion is visible (the direction is real, the speed is a time-lapse)
export const LAPSE = 8;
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

function b64(s) {
  const bin = atob(s || "");
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// RGBA texture over the radar box: R density, G kind (0 none/unknown, 1 rain,
// 2 snow, 3 hail; x80), B 255 where the radar sees, A 255 radar / 128 station
export function precipTexture(snap) {
  const r = snap && snap.radar;
  if (!r) return null;
  const dbz = b64(r.dbz);
  const kind = r.kind ? b64(r.kind) : null;
  const n = r.rows * r.cols;
  if (dbz.length !== n || (kind && kind.length !== n)) return null;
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
  for (const lp of snap.localPrecip || []) {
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
  const r = snap.radar;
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

const CLEAR = { active: false, cover: 0, baseKm: null, wind: null, snowKm: null, fog: 0, tex: null };

// scene parameters and readout for a snapshot. opts: { enabled, mode
// (time control), now (ms), zone }
export function scene(snap, opts) {
  const now = opts.now;
  const zone = opts.zone || "America/Los_Angeles";
  if (!opts.enabled) return { ...CLEAR, state: "off", lines: [] };
  if (!snap) return { ...CLEAR, state: "loading", lines: [] };
  const age = now - Date.parse(snap.now);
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
    const v = (w.kmh / 3600) * LAPSE;
    wind = [Math.sin(to) * v, Math.cos(to) * v];
  }
  const tex = precipTexture(snap);
  const out = {
    active: true,
    state: fixture ? "fixture" : snap.status === "live" ? "live" : "partial",
    cover: c ? c.cover : 0,
    baseKm: c && c.baseM != null ? c.baseM / 1000 : null,
    cloudSource: c ? c.source : null,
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
  if (b) {
    const parts = [b.text || "Conditions not reported"];
    if (b.tempF != null) parts.push(`${b.tempF}°F`);
    if (b.windMph != null) parts.push(b.windMph === 0 ? "calm" : `wind ${b.windDir ? b.windDir + " " : ""}${b.windMph} mph${b.gustMph ? ", gusts " + b.gustMph : ""}`);
    lines.push(`${b.name}: ${parts.join(", ")}`);
  }
  const src = [];
  if (b) src.push(`${b.station} ${clock(Date.parse(b.time), zone)}${b.stale ? " (stale)" : ""}`);
  if (snap.radar) src.push(`radar ${ago(now - Date.parse(snap.radar.time))}${snap.radar.echo === 0 ? ", no echo (weak coverage east of the crest)" : ""}`);
  else src.push("radar unavailable");
  if (snap.precipSource === "station" || snap.precipSource === "radar+station") {
    src.push(`precipitation also from ${snap.localPrecip.map((p) => p.station).join(", ")} (radar shows none there)`);
  }
  if (c && c.source === "forecast") src.push("cloud cover: forecast");
  src.push("NOAA");
  lines.push((out.fixture ? `Fixture "${out.fixture}" · ` : "") + src.join(" · "));
  out.lines = lines;
  return out;
}

// light under the measured cloud: less direct sun, more diffuse sky, fewer
// stars; nothing changes when the weather is off or clear
export function dim(L, wx) {
  if (!wx || !wx.active || !(wx.cover > 0)) return L;
  const k = wx.cover;
  const s = 1 - 0.75 * k;
  const a = 1 + 0.35 * k;
  const grey = (v) => {
    const m = (v[0] + v[1] + v[2]) / 3;
    return [v[0] + (m - v[0]) * k * 0.7, v[1] + (m - v[1]) * k * 0.7, v[2] + (m - v[2]) * k * 0.7];
  };
  return { ...L, sun: L.sun.map((v) => v * s), amb: L.amb.map((v) => v * a), zenith: grey(L.zenith), horizon: grey(L.horizon), fog: grey(L.fog), sunK: L.sunK * (1 - k), stars: L.stars * (1 - k), glow: L.glow * (1 - k) };
}
