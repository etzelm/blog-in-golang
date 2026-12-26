// Deterministic star field (fixed seed) in clip space: x -1..1, y from the
// horizon up, z = brightness 0..1. Same sky on every load and in every test.

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function stars(count, seed = 4417) {
  const r = rng(seed);
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    out[i * 3] = r() * 2 - 1;
    out[i * 3 + 1] = r() * 2 - 1;
    // most stars faint, a few bright
    out[i * 3 + 2] = Math.pow(r(), 3);
  }
  return out;
}
