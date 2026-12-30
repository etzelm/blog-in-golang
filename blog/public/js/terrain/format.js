// Decoder for the height grids written by blog/dev/cmd/terrain. Layout
// (little-endian): "TRN2", u16 version, u16 w, u16 h, u16 reserved, f32 cellM,
// f32 minM, f32 stepM, f32 maxM, u32 pad, f64 lon0, f64 lat0, f32 x0M, f32 y0M
// (56 bytes), then the cells from north to south, range coded (dev/terrain/
// pack.go): what each differs from a guess made of the cells west and north of
// it. Height = minM + q * stepM. "TRN1" is the same grid before Pack: w*h low
// bytes, then w*h high bytes of the folded residuals against left + above -
// above left.

import { decoder, flat } from "./rangecoder.js";

export const HEADER_BYTES = 56;
// the largest grid a reader accepts (the finest shipped grid is under 1M cells)
export const MAX_CELLS = 1 << 21;

// every reader of fetched bytes or JSON throws this and nothing else
export class FormatError extends Error {
  constructor(message) {
    super(message);
    this.name = "FormatError";
  }
}

// a DataView over buf, or a FormatError when buf is not a buffer
export function viewOf(buf) {
  try {
    return new DataView(buf);
  } catch (e) {
    throw new FormatError("not a buffer");
  }
}

export function decode(buf) {
  const it = decoding(buf);
  let s = it.next();
  while (!s.done) s = it.next();
  return s.value;
}

// the same a few rows at a time (it yields in between), for a page that has
// something else to do
export function* decoding(buf) {
  const v = viewOf(buf);
  const kind = buf.byteLength < HEADER_BYTES ? 0 : v.getUint32(0, false);
  if (kind !== 0x54524e31 && kind !== 0x54524e32) throw new FormatError("terrain: bad magic");
  if (v.getUint16(4, true) !== 2) throw new FormatError("terrain: unsupported version");
  const w = v.getUint16(6, true);
  const h = v.getUint16(8, true);
  const n = w * h;
  if (n < 1 || n > MAX_CELLS) throw new FormatError("terrain: bad size");
  if (kind === 0x54524e31 && buf.byteLength < HEADER_BYTES + n * 2) throw new FormatError("terrain: truncated");
  if (kind === 0x54524e31 && buf.byteLength > HEADER_BYTES + n * 2) throw new FormatError("terrain: wrong length");
  const t = {
    w,
    h,
    cell: v.getFloat32(12, true),
    minM: v.getFloat32(16, true),
    stepM: v.getFloat32(20, true),
    maxM: v.getFloat32(24, true),
    lon0: v.getFloat64(32, true),
    lat0: v.getFloat64(40, true),
    x0: v.getFloat32(48, true),
    y0: v.getFloat32(52, true),
  };
  const inside = (x, lo, hi) => x >= lo && x <= hi;
  if (!(t.cell > 0 && t.cell <= 1e5 && t.stepM > 0 && t.stepM <= 1000 && inside(t.minM, -1e5, 1e5) && inside(t.maxM, -1e5, 1e5) && inside(t.lon0, -180, 180) && inside(t.lat0, -90, 90) && inside(t.x0, -1e8, 1e8) && inside(t.y0, -1e8, 1e8))) {
    throw new FormatError("terrain: bad header");
  }
  const q = kind === 0x54524e31 ? plain(buf, w, n) : yield* packed(new Uint8Array(buf, HEADER_BYTES), w, h);
  const heights = new Float32Array(n);
  for (let i = 0; i < n; i++) heights[i] = t.minM + q[i] * t.stepM;
  t.heights = heights;
  return t;
}

function plain(buf, w, n) {
  const lo = new Uint8Array(buf, HEADER_BYTES, n);
  const hi = new Uint8Array(buf, HEADER_BYTES + n, n);
  // the Uint16Array wraps the sums as the writer did
  const q = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const z = lo[i] | (hi[i] << 8);
    const west = i % w > 0;
    q[i] = ((z >> 1) ^ -(z & 1)) + (west ? q[i - 1] : 0) + (i >= w ? q[i - w] - (west ? q[i - w - 1] : 0) : 0);
  }
  return q;
}

// contexts as in pack.go: 16 classes of how far off the guesses beside a cell
// were, 32 for the number of bits, then 16 for each class and number
const CTX = 512 + 16 * 20 * 16;
const STEPS = [0, 1, 2, 3, 5, 7, 10, 14, 20, 28, 40, 60, 90, 140, 260];
const ROWS = 24;
function* packed(u8, w, h) {
  const d = decoder(u8, flat(CTX));
  const cls = new Uint8Array(262);
  for (let s = 0, k = 0; s < cls.length; s++) {
    while (k < 15 && s > STEPS[k]) k++;
    cls[s] = k;
  }
  // what lies outside the grid is filled in as the writer did
  const q = new Int32Array(w * h), off = new Int32Array(w * h);
  for (let y = 0; y < h; y++) {
    if (y % ROWS === ROWS - 1) yield;
    for (let x = 0; x < w; x++) {
      const i = y * w + x, up = i - w, last = x === w - 1;
      let n = y ? q[up] : 0;
      const west = x ? q[i - 1] : n;
      if (!y) n = west;
      const nw = x && y ? q[up - 1] : n, ne = y && !last ? q[up + 1] : n;
      const ww = x > 1 ? q[i - 2] : west, nne = y > 1 && !last ? q[up - w + 1] : ne;
      const guess = (4 * (west + n - nw) + 2 * (west + ne - n) + 2 * west - ww + n + ne - nne + 4) >> 3;
      const eu = y ? Math.abs(off[up]) : 0;
      const s = 2 * (x ? Math.abs(off[i - 1]) : 0) + 2 * eu + (y && !last ? Math.abs(off[up + 1]) : eu) + (x && y ? Math.abs(off[up - 1]) : eu);
      const c = cls[Math.min(s, 261)];
      const k = d.tree(c * 32, 5);
      if (k > 18) throw new FormatError("terrain: bad cell");
      const top = Math.min(k, 3);
      const z = (1 << k) + (d.tree(512 + (c * 20 + k) * 16, top) << (k - top)) + d.raw(k - top) - 1;
      off[i] = (z >> 1) ^ -(z & 1);
      q[i] = guess + off[i];
    }
  }
  return q;
}

// heightAt samples the grid bilinearly at local km (x east, north). Null
// outside the grid.
export function heightAt(t, xKm, nKm) {
  const c = (xKm * 1000 - t.x0) / t.cell;
  const r = (t.y0 - nKm * 1000) / t.cell;
  if (c < 0 || r < 0 || c > t.w - 1 || r > t.h - 1) return null;
  const c0 = Math.min(t.w - 2, Math.floor(c)), r0 = Math.min(t.h - 2, Math.floor(r));
  const fc = c - c0, fr = r - r0;
  const H = t.heights, i = r0 * t.w + c0;
  const top = H[i] * (1 - fc) + H[i + 1] * fc;
  const bot = H[i + t.w] * (1 - fc) + H[i + t.w + 1] * fc;
  return top * (1 - fr) + bot * fr;
}

// the peaks the page's shots are built from (shots.js sectionShots)
export const REQUIRED_PEAKS = ["South Sister", "Broken Top", "Mount Bachelor"];
const num = (x, lo, hi) => typeof x === "number" && x >= lo && x <= hi;

// parsePeaks: the peaks of a peaks.json document, each with the fields the
// scene reads checked; bad entries are dropped. FormatError when the document
// has no peaks array or lacks the place and the peaks the shots need.
export function parsePeaks(doc) {
  const list = doc && Array.isArray(doc.peaks) ? doc.peaks : null;
  if (!list || list.length > 1000) throw new FormatError("peaks: no list");
  const peaks = [];
  for (const p of list) {
    if (!p || typeof p !== "object") continue;
    const id = typeof p.id === "number" && Number.isFinite(p.id) ? String(p.id) : p.id;
    if (typeof id !== "string" || !id || typeof p.name !== "string" || !p.name || p.name.length > 200) continue;
    if (p.kind !== "summit" && p.kind !== "place") continue;
    if (!(num(p.lat, -90, 90) && num(p.lon, -180, 180) && num(p.elevM, -500, 9000) && num(p.x, -1e6, 1e6) && num(p.y, -1e6, 1e6))) continue;
    peaks.push({ ...p, id });
  }
  const named = (n) => peaks.some((p) => p.kind === "summit" && p.name === n);
  if (!peaks.some((p) => p.kind === "place") || !REQUIRED_PEAKS.every(named)) throw new FormatError("peaks: missing required entries");
  return peaks;
}

// withTown puts the ground around Bend (grid town) under the rows of grid core,
// for one texture: both must have the same cells. Heights keep their metres.
export function withTown(core, town) {
  if (Math.abs(core.cell - town.cell) > 1e-3) throw new FormatError("terrain: town cells");
  const w = Math.max(core.w, town.w), h = core.h + town.h;
  const heights = new Float32Array(w * h).fill(core.minM);
  for (let r = 0; r < core.h; r++) heights.set(core.heights.subarray(r * core.w, (r + 1) * core.w), r * w);
  for (let r = 0; r < town.h; r++) heights.set(town.heights.subarray(r * town.w, (r + 1) * town.w), (core.h + r) * w);
  return { w, h, heights, minM: Math.min(core.minM, town.minM), stepM: core.stepM };
}
