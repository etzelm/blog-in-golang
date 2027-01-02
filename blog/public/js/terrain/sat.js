// Where the clouds are, from the `satellite` field of our /api/weather
// snapshot (NOAA GOES-18 infrared via NASA GIBS; the server turns it into a
// cover grid over the box). The sheet is drawn where the satellite shows
// cloud, at the base the stations report, or at a height estimated from the
// cloud top temperature. Anything missing, old or unusable leaves the
// station and forecast sheet as before. Pure.

// an image older than this is not shown (the server already stops at 75 min;
// this covers a snapshot kept in a cache)
export const MAX_SAT_MS = 90 * 60000;
export const MAX_SAT_CELLS = 1 << 16;
const SKEW_MS = 5 * 60000;

export const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
export const fin = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;

// milliseconds of an ISO time in 2000..2099, else NaN
export function when(x) {
  const ms = typeof x === "string" && x.length < 40 ? Date.parse(x) : NaN;
  return ms > Date.UTC(2000, 0, 1) && ms < Date.UTC(2100, 0, 1) ? ms : NaN;
}

function decode(s, n) {
  if (typeof s !== "string" || s.length > n * 2) return null;
  let bin;
  try {
    bin = atob(s);
  } catch (e) {
    return null;
  }
  if (bin.length !== n) return null;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// validSat: the snapshot's satellite field checked, or null
export function validSat(raw, serverMs, fixture) {
  if (!isObj(raw) || raw.source !== "goes-18" || typeof raw.used !== "boolean") return null;
  const t = when(raw.time);
  if (!(t <= serverMs + SKEW_MS) || (!fixture && serverMs - t > MAX_SAT_MS)) return null;
  const out = { source: "goes-18", time: new Date(t).toISOString(), used: raw.used, stale: raw.stale === true };
  if (typeof raw.note === "string" && raw.note.length <= 200) out.note = raw.note;
  if (!raw.used) return out;
  const { rows, cols, north, south, west, east } = raw;
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || !(rows > 0 && cols > 0 && rows * cols <= MAX_SAT_CELLS)) return null;
  if (!(fin(north, -90, 90) && fin(south, -90, 90) && fin(west, -180, 180) && fin(east, -180, 180) && north > south && east > west)) return null;
  if (!fin(raw.mean, 0, 1) || !decode(raw.cover, rows * cols)) return null;
  return Object.assign(out, { rows, cols, north, south, west, east, mean: raw.mean, cover: raw.cover, baseM: fin(raw.baseM, -500, 20000) ? raw.baseM : null, baseSrc: typeof raw.baseSrc === "string" && raw.baseSrc.length <= 20 ? raw.baseSrc : "" });
}

// an RGBA texture of a validated, used field: R = cover, north row first
const TEXTURES = new WeakMap();
export function satTexture(s) {
  if (!TEXTURES.has(s)) {
    const n = s.rows * s.cols;
    const cover = decode(s.cover, n);
    const px = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      px[i * 4] = cover[i];
      px[i * 4 + 3] = 255;
    }
    TEXTURES.set(s, { w: s.cols, h: s.rows, px });
  }
  return TEXTURES.get(s);
}

// where the box sits in grid km (x east, n north of lon0, lat0):
// [west, south, east, north]
export function satBox(s, lon0, lat0) {
  if (!Number.isFinite(lon0) || !Number.isFinite(lat0)) return null;
  const k = (Math.PI / 180) * 6371.0088;
  const x = (lon) => (lon - lon0) * k * Math.cos((lat0 * Math.PI) / 180);
  return [x(s.west), (s.south - lat0) * k, x(s.east), (s.north - lat0) * k];
}

// the share of the sky covered over a grid point (km), from the satellite's
// field; nothing is known outside its box
export function satOver(s, box) {
  const { w, h, px } = satTexture(s);
  return (x, n) => {
    const i = Math.floor(((x - box[0]) / (box[2] - box[0])) * w), j = Math.floor(((box[3] - n) / (box[3] - box[1])) * h);
    return i >= 0 && i < w && j >= 0 && j < h ? px[(j * w + i) * 4] / 255 : 0;
  };
}

// the readout's words about the satellite; ageMs is the image's age
export function satLine(s, ageMs, ago) {
  const age = `${ago(ageMs)}${s.stale ? " (stale)" : ""}`;
  if (!s.used) return `GOES-18 ${age}, not used${s.note ? ": " + s.note : ""}`;
  if (s.mean === 0) return `clouds: GOES-18 infrared ${age}, none seen`;
  const base = s.baseM == null ? "height unknown" : s.baseSrc === "estimate" ? "height estimated from cloud temperature" : `base from ${s.baseSrc}`;
  return `clouds: GOES-18 infrared ${age}, ${base}`;
}
