// makes the body /api/clouds answers with (blog/src/weather/clouds/encode.go)
import { DEPTH_K, HEIGHT_KM } from "../../../blog/public/js/terrain/clouds.js";

export const code = { h: (km) => Math.round((km / HEIGHT_KM) * 255), tau: (t) => (t > 0 ? Math.max(1, Math.round(DEPTH_K * Math.log2(1 + t / 0.1))) : 0) };
const expectOf = (l, a, c) => (c >= Math.max(l, a) ? Math.min(l, a) : c <= Math.min(l, a) ? Math.max(l, a) : l + a - c);
const plane = (n, f) => {
  const p = new Uint8Array(n * n).map((_, i) => f(i % n, Math.floor(i / n)));
  const at = (x, y) => (x < 0 || y < 0 ? 0 : p[y * n + x]);
  return p.map((v, i) => v - expectOf(at((i % n) - 1, Math.floor(i / n)), at(i % n, Math.floor(i / n) - 1), at((i % n) - 1, Math.floor(i / n) - 1)));
};
export const layer = (o = {}) => ({ ice: 0, broken: 0, wave: 0, wind: [10, 5], any: true, ...o });
// up, low: [base km, top km, optical depth] or a function of the cell (x, y), or null
export function gridBody({ n = 8, up = null, low = null, head = {}, time = "2026-12-28T22:46:00Z", cut = 0 } = {}) {
  const get = (l) => (typeof l === "function" ? l : () => l);
  const h = new TextEncoder().encode(JSON.stringify({ v: 1, time, n, half: 224, warp: 2.6, mid: [6, 0], cover: 0.5, night: false, wave: 0.2, upper: layer({ ice: 1, any: !!up }), lower: layer({ any: !!low, from: low ? "KBDN" : undefined }), ...head }));
  const parts = [];
  for (const l of [get(up), get(low)]) {
    parts.push(plane(n / 2, (x, y) => { const c = l(x * 2, y * 2); return c ? code.h(c[1]) : 0; }));
    parts.push(plane(n / 2, (x, y) => { const c = l(x * 2, y * 2); return c ? code.h(c[0]) : 0; }));
    parts.push(plane(n, (x, y) => { const c = l(x, y); return c ? code.tau(c[2]) : 0; }));
  }
  const size = 8 + h.length + parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(size);
  out.set([0x43, 0x4c, 0x44, 0x31]);
  new DataView(out.buffer).setUint32(4, h.length, true);
  out.set(h, 8);
  let at = 8 + h.length;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out.buffer.slice(0, size - cut);
}
