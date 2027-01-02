import { describe, expect, it } from "vitest";
import { decode, decoding, heightAt, HEADER_BYTES, withTown } from "../../../blog/public/js/terrain/format.js";
import { buildMesh, chunksFor, frustum, inView, meshOf, CHUNK, ERROR_PX, STRIDES } from "../../../blog/public/js/terrain/mesh.js";
import { lookAt, multiply, perspective } from "../../../blog/public/js/terrain/mat.js";
import { bin, packed, trn } from "./data.js";

describe("the ground round Bend under the mountains' grid", () => {
  it("shares a texture with it only where the cells are the same size", () => {
    const core = decode(bin("terrain-core.bin")), town = decode(bin("terrain-town.bin"));
    expect(withTown(core, town).h).toBeGreaterThan(core.h);
    // where each one lies in it, so their normals never mix (gl.js packHeights)
    expect(withTown(core, town)).toMatchObject({ cell: core.cell, parts: [[0, core.h, core.w], [core.h, town.h, town.w]] });
    expect(() => withTown(core, { ...town, cell: town.cell * 2 })).toThrow("town cells");
  });
});

describe("format.decode", () => {
  it("decodes deltas: first cell absolute, column 0 against the cell above, others against the left", () => {
    const t = decode(trn(3, 2, [100, 5, -2, 3, 1, 1]));
    expect(HEADER_BYTES).toBe(56);
    expect([t.w, t.h, t.cell, t.minM, t.stepM, t.maxM, t.lon0, t.lat0, t.x0, t.y0]).toEqual([3, 2, 100, 1000, 0.5, 2000, -121.3, 44.05, 0, 100]);
    expect(Array.from(t.heights)).toEqual([1050, 1052.5, 1051.5, 1051.5, 1052, 1052.5]);
  });

  it("rejects bad input", () => {
    expect(() => decode(new ArrayBuffer(10))).toThrow("bad magic");
    const wrong = trn(1, 1, [0]);
    new DataView(wrong).setUint32(0, 1, false);
    expect(() => decode(wrong)).toThrow("bad magic");
    expect(() => decode(trn(1, 1, [0], { version: 1 }))).toThrow("unsupported version");
    expect(() => decode(trn(3, 2, [0, 0, 0, 0, 0, 0]).slice(0, 60))).toThrow("truncated");
  });

  it("decodes the committed grids", () => {
    for (const [name, w, h] of [["terrain-wide-small.bin", 0, 0], ["terrain-core-small.bin", 0, 0]]) {
      const t = decode(bin(name));
      expect(t.w).toBeGreaterThan(w);
      expect(t.h).toBeGreaterThan(h);
      expect(t.heights.length).toBe(t.w * t.h);
      expect(Math.min(...t.heights)).toBeGreaterThanOrEqual(t.minM - 1);
      expect(Math.max(...t.heights)).toBeLessThanOrEqual(t.maxM + t.stepM);
    }
  });
});

describe("packed grids", () => {
  const bumps = (n, wild) => Array.from({ length: n }, (_, i) => ((i * 7919) % 13) - 6 + (i % 97 === 0 ? wild : i % 97 === 1 ? -wild : 0));

  it("give the heights of the plain ones, whatever the shape", () => {
    for (const [w, h, wild] of [[1, 1, 0], [9, 1, 3], [1, 9, 3], [2, 2, 9], [40, 31, 0], [40, 31, 3000]]) {
      const plain = trn(w, h, [500, ...bumps(w * h - 1, wild)]);
      const small = packed(plain);
      expect(decode(small), `${w}x${h}`).toEqual(decode(plain));
      if (w * h > 1000) expect(small.byteLength).toBeLessThan(plain.byteLength);
    }
  });

  it("can be read a few rows at a time", () => {
    const small = packed(trn(3, 60, [500, ...bumps(179, 0)]));
    const it = decoding(small);
    let n = 0, s = it.next();
    for (; !s.done; s = it.next()) n++;
    expect(n).toBe(2);
    expect(s.value).toEqual(decode(small));
  });

  it("refuse a cell no writer makes, and a grid without cells", () => {
    const bad = new Uint8Array(packed(trn(3, 3, [500, ...bumps(8, 0)])));
    expect(() => decode(new Uint8Array([...bad.slice(0, 56), ...new Array(60).fill(255)]).buffer)).toThrow("bad cell");
    bad[6] = 0;
    expect(() => decode(bad.buffer)).toThrow("bad size");
  });
});

describe("format.heightAt", () => {
  const t = decode(trn(3, 2, [100, 5, -2, 3, 1, 1]));
  // cell 100 m, x0 0, y0 100: column = x km * 10, row = 1 - n km * 10

  it("samples bilinearly", () => {
    expect(heightAt(t, 0, 0.1)).toBeCloseTo(1050);
    expect(heightAt(t, 0.1, 0)).toBeCloseTo(1052);
    expect(heightAt(t, 0.05, 0.05)).toBeCloseTo((1050 + 1052.5 + 1051.5 + 1052) / 4);
  });

  it("clamps to the last cell on the far edges", () => {
    expect(heightAt(t, 0.2, 0)).toBeCloseTo(1052.5);
  });

  it("is null outside the grid", () => {
    expect(heightAt(t, -0.01, 0.05)).toBeNull();
    expect(heightAt(t, 0.05, 0.2)).toBeNull();
    expect(heightAt(t, 0.3, 0.05)).toBeNull();
    expect(heightAt(t, 0.05, -0.01)).toBeNull();
  });

  it("finds the peaks in the real grid", () => {
    const w = decode(bin("terrain-wide-small.bin"));
    const h = heightAt(w, -11.9284, 3.7219);
    expect(h).toBeGreaterThan(2800);
    expect(h).toBeLessThan(3400);
  });
});

describe("mesh", () => {
  const flat = decode(trn(3, 3, [0, 0, 0, 0, 0, 0, 0, 0, 0], { x0: 200, y0: 300 }));
  // a grid of w x h cells' corners from a height function (m)
  const made = (w, h, f, cell = 100) => {
    const heights = new Float32Array(w * h);
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) heights[r * w + c] = f(c, r);
    return { w, h, cell, x0: -1000, y0: 2000, heights };
  };

  it("lays out positions in km and two triangles per cell", () => {
    const m = meshOf(flat);
    expect(m.verts.length).toBe((9 + 12) * 3); // and the skirt along the four edges
    [0.2, 1, -0.3].forEach((v, i) => expect(m.verts[i]).toBeCloseTo(v));
    [0.4, 1, (2 * 100 - 300) / 1000].forEach((v, i) => expect(m.verts[24 + i]).toBeCloseTo(v));
    expect(m.list).toHaveLength(1);
    const { off, count } = m.list[0].lods[0];
    expect([off, count]).toEqual([0, 24 + 4 * 2 * 6]);
    expect(Array.from(m.idx.slice(0, 6))).toEqual([0, 3, 1, 1, 3, 4]);
  });

  it("covers every cell of every chunk once at each stride, sharing indices between chunks of one size", () => {
    const t = made(2 * CHUNK + 6, CHUNK + 4, (c, r) => c + r);
    const steps = [...buildMesh(t)];
    expect(steps).toHaveLength(2); // one per row of chunks
    const m = meshOf(t);
    expect(m.list).toHaveLength(6);
    expect(m.list[0].lods).toBe(m.list[1].lods);
    for (const c of m.list) {
      for (const { off, count } of c.lods) {
        let area = 0;
        const own = (Math.round((2 * c.hx) / 0.1) + 1) * (Math.round((2 * c.hz) / 0.1) + 1);
        for (let i = 0; i < count; i += 3) {
          if ([0, 1, 2].some((k) => m.idx[off / 2 + i + k] >= own)) continue; // the skirt
          const [a, b, d] = [0, 1, 2].map((k) => { const v = (c.first + m.idx[off / 2 + i + k]) * 3; return [m.verts[v], m.verts[v + 2]]; });
          const cross = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
          expect(cross).toBeLessThan(0); // all wound the same way
          area -= cross / 2;
        }
        expect(area).toBeCloseTo(4 * c.hx * c.hz, 4);
      }
      expect(c.err[0]).toBe(0);
      c.err.forEach((e) => expect(e).toBeLessThan(1e-4)); // a plane: no error
    }
  });

  it("measures how far the coarser triangles lie from the ground", () => {
    // one spike of 40 m that only the finest stride meets
    const t = made(17, 17, (c, r) => (c === 5 && r === 7 ? 40 : 0));
    const [c] = meshOf(t).list;
    expect(c.err[0]).toBe(0);
    for (let k = 1; k < STRIDES.length; k++) expect(c.err[k]).toBeCloseTo(0.04, 6);
    expect(c.hi).toBeCloseTo(0.04, 6);
  });

  it("closes the gap between neighbours at different strides with a skirt", () => {
    const t = made(2 * CHUNK + 1, CHUNK + 1, (c, r) => 25 * Math.sin(c * 1.3 + r * 0.8), 30);
    const m = meshOf(t);
    const [a, b] = m.list;
    // the shared edge: the lowest and highest y a chunk's triangles reach at
    // each vertex of it, at a stride
    const span = (c, k, x) => {
      const out = new Map();
      const tri = m.idx.subarray(c.lods[k].off / 2, c.lods[k].off / 2 + c.lods[k].count);
      for (let i = 0; i < tri.length; i += 3) {
        const p = [0, 1, 2].map((q) => Array.from(m.verts.slice((c.first + tri[i + q]) * 3, (c.first + tri[i + q]) * 3 + 3)));
        const on = p.filter((v) => Math.abs(v[0] - x) < 1e-5).sort((u, v) => u[2] - v[2]);
        if (on.length < 2) continue;
        for (let r = 0; r <= CHUNK; r++) {
          const z = (r * 30 - 2000) / 1000;
          for (let j = 0; j < on.length; j++) for (let l = j + 1; l < on.length; l++) {
            const [u, v] = [on[j], on[l]];
            if (v[2] - u[2] < 1e-6 || z < u[2] - 1e-6 || z > v[2] + 1e-6) continue;
            const y = u[1] + ((v[1] - u[1]) * (z - u[2])) / (v[2] - u[2]);
            const was = out.get(r) || [y, y];
            out.set(r, [Math.min(was[0], y), Math.max(was[1], y)]);
          }
        }
      }
      return out;
    };
    const x = a.x + a.hx;
    for (const [i, j] of [[0, 3], [3, 0], [1, 2]]) {
      const l = span(a, i, x), r = span(b, j, x);
      expect(l.size).toBe(CHUNK + 1);
      // the two walls overlap all along the edge
      for (const [k, [lo, hi]] of l) expect(Math.min(hi, r.get(k)[1])).toBeGreaterThanOrEqual(Math.max(lo, r.get(k)[0]));
    }
  });

  describe("chunksFor", () => {
    const t = made(4 * CHUNK + 1, 4 * CHUNK + 1, (c, r) => 30 * Math.sin(c * 0.9) * Math.cos(r * 0.7), 30);
    const { list } = meshOf(t);
    const cam = (eye, target, fovY = 0.5) => ({ mvp: multiply(perspective(fovY, 1.6, 0.05, 220), lookAt(eye, target)), eye, exag: 1.25, fovY });
    // the chunk with this place in it
    const at = (x, z) => list.find((c) => Math.abs(x - c.x) <= c.hx && Math.abs(z - c.z) <= c.hz).first;

    it("draws what the camera sees, nearest first, and nothing behind it", () => {
      const f = cam([0, 0.5, 6], [0, 0, 0]);
      const got = chunksFor(list, f, 900);
      expect(got.length).toBeGreaterThan(4);
      expect(got.length).toBeLessThan(list.length);
      for (let i = 1; i < got.length; i++) expect(got[i].d).toBeGreaterThanOrEqual(got[i - 1].d);
      expect(chunksFor(list, cam([0, 0.5, 8], [0, 0, 60]), 900)).toEqual([]);
      const planes = frustum(f.mvp);
      expect(inView(planes, 0, 0, 0, 0)).toBe(true);
      expect(inView(planes, 0, 0, 7, 0.1)).toBe(false);
      expect(inView(planes, 0, 0, 7, 2)).toBe(true);
    });

    it("uses the finest triangles close by and coarser ones where the error is too small to see", () => {
      const near = chunksFor(list, cam([0, 0.5, 2], [0, 0, 0]), 900)[0];
      expect(near.count).toBe(CHUNK * CHUNK * 6 + 4 * CHUNK * 6);
      const far = chunksFor(list, cam([0, 2, 60], [0, 0, 0]), 900);
      const c = list.find((q) => q.first === far[0].first);
      const k = c.lods.findIndex((l) => l.off === far[0].off);
      expect(k).toBeGreaterThan(0);
      const pxKm = 900 / (2 * Math.tan(0.25));
      expect((c.err[k] * 1.25 * pxKm) / far[0].d).toBeLessThanOrEqual(ERROR_PX);
      // without a stated angle the frame still draws
      expect(chunksFor(list, { ...cam([0, 2, 60], [0, 0, 0]), fovY: 0 }, 900).length).toBeGreaterThan(0);
    });

    it("leaves out the chunks a finer mesh hides, and only those", () => {
      const f = cam([1, 9, 1.9], [1, 0, 1.8], 1.5);
      const all = chunksFor(list, f, 900).map((c) => c.first);
      const c = list.find((q) => q.first === at(1, 1.8));
      const box = [c.x - c.hx - 0.01, c.x + c.hx + 0.01, c.z - c.hz - 0.01, c.z + c.hz + 0.01];
      const left = chunksFor(list, f, 900, box).map((q) => q.first);
      expect(all).toContain(c.first);
      expect(all.filter((q) => !left.includes(q))).toEqual([c.first]);
    });
  });
});
