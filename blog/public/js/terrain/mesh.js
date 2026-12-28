// Builds GPU-ready arrays from a decoded terrain grid. Units are kilometres:
// x east, y up (metres / 1000, exaggerated in the shader), z south.
//
// The grid is cut into chunks of CHUNK x CHUNK cells. A frame draws only the
// chunks in the picture, each with the coarsest triangles that still lie
// within a fraction of a pixel of the real surface (chunksFor): a 30 m grid
// holds nearly two million triangles and a view needs a few in a hundred.

export const CHUNK = 64;
// cells per triangle side, finest first
export const STRIDES = [1, 2, 4, 8];
// how far (pixels) a coarser triangle may lie from the surface
export const ERROR_PX = 1;

// the triangles of a chunk of nc x nr cells, whose vertices are numbered row
// by row, at one stride; the last step is shorter where it does not divide.
// Neighbours at different strides do not meet exactly along their edge, so
// every edge has a skirt: a copy of its vertices a little lower (after the
// grid's own: north, south, west, east), which closes the gap
function pattern(nc, nr, s, out) {
  const from = out.length;
  const w = nc + 1;
  for (let r = 0; r < nr; r += s) {
    for (let c = 0; c < nc; c += s) {
      const c1 = Math.min(nc, c + s), r1 = Math.min(nr, r + s);
      const a = r * w + c, b = r * w + c1, d = r1 * w + c, e = r1 * w + c1;
      out.push(a, d, b, b, d, e);
    }
  }
  const skirt = (n, top, low) => {
    for (let i = 0; i < n; i += s) {
      const j = Math.min(n, i + s);
      out.push(top(i), low + i, top(j), top(j), low + i, low + j);
    }
  };
  const own = w * (nr + 1);
  skirt(nc, (i) => i, own);
  skirt(nc, (i) => nr * w + i, own + w);
  skirt(nr, (i) => i * w, own + 2 * w);
  skirt(nr, (i) => i * w + nc, own + 2 * w + nr + 1);
  return { off: from * 2, count: out.length - from };
}

// the largest height difference (km) between the grid and its triangles of
// stride s over a chunk
function errorOf(t, c0, r0, nc, nr, s) {
  const { w, heights: H } = t;
  let worst = 0;
  for (let r = 0; r <= nr; r++) {
    const ra = Math.min(nr - 1, r - (r % s)), rb = Math.min(nr, ra + s), fr = (r - ra) / (rb - ra);
    for (let c = 0; c <= nc; c++) {
      const ca = Math.min(nc - 1, c - (c % s)), cb = Math.min(nc, ca + s), fc = (c - ca) / (cb - ca);
      const at = (cc, rr) => H[(r0 + rr) * w + c0 + cc];
      const h = (at(ca, ra) * (1 - fc) + at(cb, ra) * fc) * (1 - fr) + (at(ca, rb) * (1 - fc) + at(cb, rb) * fc) * fr;
      worst = Math.max(worst, Math.abs(h - at(c, r)));
    }
  }
  return worst / 1000;
}

// buildMesh is a generator so a page can build a large grid between other
// work: each step finishes one row of chunks, the last returns { verts (three
// floats each, chunk by chunk), idx (shared by chunks of one size), list }.
export function* buildMesh(t) {
  const { w, h, cell, heights, x0, y0 } = t;
  const cols = Math.ceil((w - 1) / CHUNK), rows = Math.ceil((h - 1) / CHUNK);
  const verts = new Float32Array(((w - 1 + cols) * (h - 1 + rows) + 2 * rows * (w - 1 + cols) + 2 * cols * (h - 1 + rows)) * 3);
  const idx = [];
  const patterns = new Map();
  const list = [];
  let n = 0;
  for (let r0 = 0; r0 < h - 1; r0 += CHUNK) {
    for (let c0 = 0; c0 < w - 1; c0 += CHUNK) {
      const nc = Math.min(CHUNK, w - 1 - c0), nr = Math.min(CHUNK, h - 1 - r0);
      const key = nc + "," + nr;
      if (!patterns.has(key)) patterns.set(key, STRIDES.map((s) => pattern(nc, nr, s, idx)));
      const first = n / 3;
      let lo = Infinity, hi = -Infinity;
      const put = (c, r, drop) => {
        const y = heights[r * w + c] / 1000 - drop;
        verts[n++] = (x0 + c * cell) / 1000;
        verts[n++] = y;
        verts[n++] = (r * cell - y0) / 1000;
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      };
      for (let r = r0; r <= r0 + nr; r++) for (let c = c0; c <= c0 + nc; c++) put(c, r, 0);
      const err = STRIDES.map((s) => (s === 1 ? 0 : errorOf(t, c0, r0, nc, nr, s)));
      const drop = Math.max(...err) + 0.001;
      for (const r of [r0, r0 + nr]) for (let c = c0; c <= c0 + nc; c++) put(c, r, drop);
      for (const c of [c0, c0 + nc]) for (let r = r0; r <= r0 + nr; r++) put(c, r, drop);
      const km = cell / 1000;
      list.push({
        first, lo, hi,
        x: x0 / 1000 + (c0 + nc / 2) * km,
        z: -y0 / 1000 + (r0 + nr / 2) * km,
        hx: (nc / 2) * km,
        hz: (nr / 2) * km,
        lods: patterns.get(key),
        err,
      });
    }
    yield;
  }
  return { verts, idx: new Uint16Array(idx), list };
}

// the whole mesh at once
export function meshOf(t) {
  const it = buildMesh(t);
  let s = it.next();
  while (!s.done) s = it.next();
  return s.value;
}

// frustum: the four side planes of the picture and the eye's own plane, from
// the matrix that maps render space to clip space
export function frustum(m) {
  const row = (i) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
  const w = row(3);
  const planes = [w];
  for (const i of [0, 1]) for (const s of [1, -1]) planes.push(row(i).map((v, k) => w[k] + s * v));
  return planes.map((p) => [...p, Math.hypot(p[0], p[1], p[2])]);
}
// does a sphere touch the picture?
export const inView = (planes, x, y, z, r) => planes.every(([a, b, c, d, l]) => a * x + b * y + c * z + d >= -r * l);

// chunksFor: the chunks of a mesh to draw for a frame ({ mvp, eye, exag,
// fovY }), nearest first, as { first, off, count }. under: the half-open box
// (x0, x1, z0, z1 km) of a finer mesh that hides this one, or null.
export function chunksFor(list, f, screenH, under = null) {
  const planes = frustum(f.mvp);
  const pxKm = screenH / (2 * Math.tan((f.fovY || 1) / 2));
  const [ex, ey, ez] = f.eye;
  const out = [];
  for (const c of list) {
    if (under && c.x - c.hx > under[0] && c.x + c.hx < under[1] && c.z - c.hz > under[2] && c.z + c.hz < under[3]) continue;
    const y = ((c.lo + c.hi) / 2) * f.exag, hy = ((c.hi - c.lo) / 2) * f.exag + 0.1;
    if (!inView(planes, c.x, y, c.z, Math.hypot(c.hx, hy, c.hz))) continue;
    const d = Math.hypot(Math.max(0, Math.abs(ex - c.x) - c.hx), Math.max(0, Math.abs(ey - y) - hy), Math.max(0, Math.abs(ez - c.z) - c.hz));
    let k = STRIDES.length - 1;
    while (k > 0 && c.err[k] * f.exag * pxKm > ERROR_PX * d) k--;
    out.push({ first: c.first, d, ...c.lods[k] });
  }
  return out.sort((a, b) => a.d - b.d);
}
