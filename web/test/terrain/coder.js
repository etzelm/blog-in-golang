// The writing half of rangecoder.js, for building small files in the tests:
// the same coder as dev/ground/rc.py and dev/terrain/pack.go.
import { flat } from "../../../blog/public/js/terrain/rangecoder.js";

export function encoder(start) {
  const p = Uint16Array.from(start);
  const out = [];
  let low = 0, range = 0xffffffff, cache = 0, pending = 1;
  const shift = () => {
    if (low < 0xff000000 || low > 0xffffffff) {
      const carry = low > 0xffffffff ? 1 : 0;
      for (let b = cache; pending > 0; pending--) {
        out.push((b + carry) & 255);
        b = 255;
      }
      cache = Math.floor(low / 0x1000000) & 255;
    }
    pending++;
    low = (low % 0x1000000) * 256;
  };
  const fill = () => {
    while (range < 0x1000000) {
      range *= 256;
      shift();
    }
  };
  const bit = (c, b) => {
    const q = p[c], r = (range >>> 12) * q;
    if (b) {
      low += r;
      range -= r;
      p[c] = q - (q >> 5);
    } else {
      range = r;
      p[c] = q + ((4096 - q) >> 5);
    }
    fill();
  };
  const raw = (v, k) => {
    for (let i = k - 1; i >= 0; i--) {
      range = Math.floor(range / 2);
      if ((v >> i) & 1) low += range;
      fill();
    }
  };
  const pick = (v, n) => {
    range = Math.floor(range / n);
    low += v * range;
    fill();
  };
  const tree = (c, v, k) => {
    let m = 1;
    for (let i = k - 1; i >= 0; i--) {
      const b = (v >> i) & 1;
      bit(c + m, b);
      m = m * 2 + b;
    }
  };
  const end = () => {
    for (let i = 0; i < 5; i++) shift();
    return Uint8Array.from(out.slice(1));
  };
  return { bit, raw, pick, tree, end };
}
export { flat };
