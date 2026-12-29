// Decoder for the TRN1 height grid written by blog/dev/cmd/terrain.
// Layout (little-endian): "TRN1", u16 version, u16 w, u16 h, u16 reserved,
// f32 cellM, f32 minM, f32 stepM, f32 maxM, u32 pad, f64 lon0, f64 lat0,
// f32 x0M, f32 y0M (56 bytes), then the w*h low bytes and the w*h high bytes
// of the folded residuals: each cell against left + above - above left. Rows
// run north to south. Height = minM + q * stepM.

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
  const v = viewOf(buf);
  if (buf.byteLength < HEADER_BYTES || v.getUint32(0, false) !== 0x54524e31) throw new FormatError("terrain: bad magic");
  if (v.getUint16(4, true) !== 2) throw new FormatError("terrain: unsupported version");
  const w = v.getUint16(6, true);
  const h = v.getUint16(8, true);
  if (w < 1 || h < 1 || w * h > MAX_CELLS) throw new FormatError("terrain: bad size");
  if (buf.byteLength < HEADER_BYTES + w * h * 2) throw new FormatError("terrain: truncated");
  if (buf.byteLength > HEADER_BYTES + w * h * 2) throw new FormatError("terrain: wrong length");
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
  const n = w * h;
  const lo = new Uint8Array(buf, HEADER_BYTES, n);
  const hi = new Uint8Array(buf, HEADER_BYTES + n, n);
  // the Uint16Array wraps the sums as the writer did
  const q = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const z = lo[i] | (hi[i] << 8);
    const west = i % w > 0;
    q[i] = ((z >> 1) ^ -(z & 1)) + (west ? q[i - 1] : 0) + (i >= w ? q[i - w] - (west ? q[i - w - 1] : 0) : 0);
  }
  const heights = new Float32Array(w * h);
  for (let i = 0; i < q.length; i++) heights[i] = t.minM + q[i] * t.stepM;
  t.heights = heights;
  return t;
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
