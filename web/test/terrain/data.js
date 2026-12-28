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

// trn builds a TRN1 buffer (see format.js for the layout) from plain deltas:
// column 0 against the cell above, every other cell against its left neighbour
export function trn(w, h, deltas, o = {}) {
  const buf = new ArrayBuffer(56 + w * h * 2);
  const v = new DataView(buf);
  v.setUint32(0, 0x54524e31, false);
  v.setUint16(4, o.version ?? 2, true);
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
  const q = new Uint16Array(w * h);
  deltas.forEach((d, i) => { q[i] = (i % w ? q[i - 1] : i ? q[i - w] : 0) + d; });
  q.forEach((x, i) => {
    const left = i % w ? q[i - 1] : 0, up = i >= w ? q[i - w] : 0, corner = i % w && i >= w ? q[i - w - 1] : 0;
    const d = ((x - left - up + corner) << 16) >> 16;
    const z = (d << 1) ^ (d >> 15);
    v.setUint8(56 + i, z & 255);
    v.setUint8(56 + w * h + i, (z >> 8) & 255);
  });
  return buf;
}
