// Reads the committed terrain data for the tests.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { encoder, flat } from "./coder.js";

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

// packed turns a TRN1 buffer into TRN2 (dev/terrain/pack.go, format.js)
const STEPS = [0, 1, 2, 3, 5, 7, 10, 14, 20, 28, 40, 60, 90, 140, 260];
export function packed(trn1) {
  const t = decode(trn1), { w, h } = t;
  const q = Array.from(t.heights, (v) => Math.round((v - t.minM) / t.stepM)), off = [];
  const at = (a, x, y, or) => (x < 0 || x >= w || y < 0 ? or : a[y * w + x]);
  const e = encoder(flat(512 + 16 * 20 * 16));
  q.forEach((v, i) => {
    const x = i % w, y = Math.floor(i / w);
    const west = at(q, x - 1, y, at(q, x, y - 1, 0)), n = at(q, x, y - 1, west);
    const nw = at(q, x - 1, y - 1, n), ne = at(q, x + 1, y - 1, n), ww = at(q, x - 2, y, west), nne = at(q, x + 1, y - 2, ne);
    const guess = (4 * (west + n - nw) + 2 * (west + ne - n) + 2 * west - ww + n + ne - nne + 4) >> 3;
    const up = at(off, x, y - 1, 0), far = Math.abs;
    const s = 2 * far(at(off, x - 1, y, 0)) + 2 * far(up) + far(at(off, x + 1, y - 1, up)) + far(at(off, x - 1, y - 1, up));
    const c = STEPS.findIndex((k) => s <= k), ctx = c < 0 ? 15 : c;
    const d = (off[i] = v - guess), z = (d < 0 ? -2 * d - 1 : 2 * d) + 1;
    const k = 31 - Math.clz32(z), top = Math.min(k, 3), low = z - 2 ** k;
    e.tree(ctx * 32, k, 5);
    e.tree(512 + (ctx * 20 + k) * 16, low >> (k - top), top);
    e.raw(low % 2 ** (k - top), k - top);
  });
  const out = new Uint8Array([...new Uint8Array(trn1, 0, 56), ...e.end()]);
  out[3] = 0x32;
  return out.buffer;
}
