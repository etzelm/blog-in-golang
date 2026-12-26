// Builds GPU-ready arrays from a decoded terrain grid. Units are kilometres:
// x east, y up (metres / 1000, exaggerated in the shader), z south.

// vertices fills rows r0..r1 of `out` (all rows by default), so callers can
// build a large grid in slices between other work.
export function vertices(t, out = new Float32Array(t.w * t.h * 6), r0 = 0, r1 = t.h) {
  const { w, h, cell, heights, x0, y0 } = t;
  const k = cell / 1000;
  const at = (c, r) => heights[Math.min(h - 1, Math.max(0, r)) * w + Math.min(w - 1, Math.max(0, c))];
  for (let r = r0; r < r1; r++) {
    for (let c = 0; c < w; c++) {
      const i = (r * w + c) * 6;
      out[i] = (x0 + c * cell) / 1000;
      out[i + 1] = at(c, r) / 1000;
      out[i + 2] = (r * cell - y0) / 1000;
      // normal from central differences (z grows southward with r)
      const dx = (at(c + 1, r) - at(c - 1, r)) / 1000 / (2 * k);
      const dz = (at(c, r + 1) - at(c, r - 1)) / 1000 / (2 * k);
      const l = Math.hypot(dx, 1, dz);
      out[i + 3] = -dx / l;
      out[i + 4] = 1 / l;
      out[i + 5] = -dz / l;
    }
  }
  return out;
}

export function triangles(w, h) {
  const out = new Uint32Array((w - 1) * (h - 1) * 6);
  let o = 0;
  for (let r = 0; r < h - 1; r++) {
    for (let c = 0; c < w - 1; c++) {
      const a = r * w + c, b = a + 1, d = a + w, e = d + 1;
      out[o++] = a; out[o++] = d; out[o++] = b;
      out[o++] = b; out[o++] = d; out[o++] = e;
    }
  }
  return out;
}

// ridgeLines returns LINES index pairs along grid columns (north-south
// profiles, which face a camera looking west) every `every` columns.
export function ridgeLines(w, h, every) {
  const cols = Math.floor((w - 1) / every) + 1;
  const out = new Uint32Array(cols * (h - 1) * 2);
  let o = 0;
  for (let c = 0; c < w; c += every) {
    for (let r = 0; r < h - 1; r++) {
      out[o++] = r * w + c;
      out[o++] = (r + 1) * w + c;
    }
  }
  return out;
}

// pointIndices picks every `every`-th vertex in both directions.
export function pointIndices(w, h, every) {
  const out = [];
  for (let r = 0; r < h; r += every) for (let c = 0; c < w; c += every) out.push(r * w + c);
  return Uint32Array.from(out);
}
