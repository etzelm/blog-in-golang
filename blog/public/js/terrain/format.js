// Decoder for the TRN1 height grid written by blog/dev/cmd/terrain.
// Layout (little-endian): "TRN1", u16 version, u16 w, u16 h, u16 reserved,
// f32 cellM, f32 minM, f32 stepM, f32 maxM, u32 pad, f64 lon0, f64 lat0,
// f32 x0M, f32 y0M (56 bytes), then w*h int16 deltas: cell (0,0) absolute, column 0 against the
// cell above, every other cell against its left neighbour. Rows run north
// to south. Height = minM + q * stepM.

export const HEADER_BYTES = 56;

export function decode(buf) {
  const v = new DataView(buf);
  if (buf.byteLength < HEADER_BYTES || v.getUint32(0, false) !== 0x54524e31) throw new Error("terrain: bad magic");
  if (v.getUint16(4, true) !== 1) throw new Error("terrain: unsupported version");
  const w = v.getUint16(6, true);
  const h = v.getUint16(8, true);
  if (buf.byteLength < HEADER_BYTES + w * h * 2) throw new Error("terrain: truncated");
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
  const q = new Uint16Array(w * h);
  let o = HEADER_BYTES;
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const d = v.getInt16(o, true);
      o += 2;
      const i = r * w + c;
      if (c > 0) q[i] = q[i - 1] + d;
      else if (r > 0) q[i] = q[i - w] + d;
      else q[i] = d;
    }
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
