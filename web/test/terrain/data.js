// Reads the committed terrain data for the tests.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// vitest runs from web/
const dir = resolve(process.cwd(), "../blog/public/terrain") + "/";

export function bin(name) {
  const b = readFileSync(dir + name);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

export const peaksDoc = () => JSON.parse(readFileSync(dir + "peaks.json", "utf8"));

// trn builds a TRN1 buffer from per-row deltas (see format.js for the layout)
export function trn(w, h, deltas, o = {}) {
  const buf = new ArrayBuffer(56 + w * h * 2);
  const v = new DataView(buf);
  v.setUint32(0, 0x54524e31, false);
  v.setUint16(4, o.version ?? 1, true);
  v.setUint16(6, w, true);
  v.setUint16(8, h, true);
  v.setFloat32(12, o.cell ?? 100, true);
  v.setFloat32(16, o.minM ?? 1000, true);
  v.setFloat32(20, o.stepM ?? 0.5, true);
  v.setFloat32(24, o.maxM ?? 2000, true);
  v.setFloat64(32, o.lon0 ?? -121.3, true);
  v.setFloat64(40, o.lat0 ?? 44.05, true);
  v.setFloat32(48, o.x0 ?? 0, true);
  v.setFloat32(52, o.y0 ?? 100, true);
  deltas.forEach((d, i) => v.setInt16(56 + i * 2, d, true));
  return buf;
}
