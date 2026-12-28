// Decoder for the measured trees and buildings (dev/ground): an adaptive
// binary range coder as in LZMA. Every bit is read with a probability that
// follows the bits read before it in the same context; the encoder is
// dev/ground/rc.py. Pure.

const HALF = 2048;

// u8: the coded bytes. start: the first probabilities (0..4095), one a context
export function decoder(u8, start) {
  const p = Uint16Array.from(start);
  let at = 0, code = 0, range = 0xffffffff;
  const next = () => (at < u8.length ? u8[at++] : 0);
  for (let i = 0; i < 4; i++) code = ((code << 8) | next()) >>> 0;
  const fill = () => {
    while (range < 0x1000000) {
      range = (range << 8) >>> 0;
      code = ((code << 8) | next()) >>> 0;
    }
  };
  const bit = (c) => {
    const q = p[c], r = (range >>> 12) * q;
    const b = code < r ? 0 : 1;
    if (b) {
      code -= r;
      range -= r;
      p[c] = q - (q >> 5);
    } else {
      range = r;
      p[c] = q + ((4096 - q) >> 5);
    }
    fill();
    return b;
  };
  // k bits without a guess, highest first
  const raw = (k) => {
    let v = 0;
    for (; k > 0; k--) {
      range >>>= 1;
      const b = code < range ? 0 : 1;
      if (b) code -= range;
      v = v * 2 + b;
      fill();
    }
    return v;
  };
  // one of n values, all as likely
  const pick = (n) => {
    range = Math.floor(range / n);
    const v = Math.min(n - 1, Math.floor(code / range));
    code -= v * range;
    fill();
    return v;
  };
  // a number of k bits, each bit in the context of the ones above it
  const tree = (c, k) => {
    let m = 1;
    for (let i = 0; i < k; i++) m = m * 2 + bit(c + m);
    return m - (1 << k);
  };
  return { bit, raw, pick, tree };
}

export const flat = (n) => new Uint16Array(n).fill(HALF);
