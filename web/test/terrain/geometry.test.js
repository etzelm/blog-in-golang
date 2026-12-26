import { describe, expect, it } from "vitest";
import { perspective, lookAt, multiply, project } from "../../../blog/public/js/terrain/mat.js";
import { vertices, triangles, ridgeLines, pointIndices } from "../../../blog/public/js/terrain/mesh.js";
import { rng, stars } from "../../../blog/public/js/terrain/stars.js";

const IDENT = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

describe("mat", () => {
  it("builds a perspective matrix", () => {
    const m = perspective(Math.PI / 2, 2, 1, 11);
    expect(m[0]).toBeCloseTo(0.5);
    expect(m[5]).toBeCloseTo(1);
    expect(m[10]).toBeCloseTo(-1.2);
    expect(m[11]).toBe(-1);
    expect(m[14]).toBeCloseTo(-2.2);
    expect(m[9]).toBeCloseTo(0);
  });

  it("shiftY moves the view axis", () => {
    const m = perspective(Math.PI / 2, 1, 1, 11, 0.25);
    expect(m[9]).toBeCloseTo(-0.5);
  });

  it("lookAt gives an orthonormal basis and puts the target on -z", () => {
    const m = lookAt([3, 2, 5], [0, 0, 0]);
    const col = (c) => [m[c], m[4 + c], m[8 + c]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const [x, y, z] = [col(0), col(1), col(2)];
    for (const v of [x, y, z]) expect(dot(v, v)).toBeCloseTo(1);
    expect(dot(x, y)).toBeCloseTo(0);
    expect(dot(x, z)).toBeCloseTo(0);
    expect(dot(y, z)).toBeCloseTo(0);
    const p = [0, 0, 0];
    const vx = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
    const vy = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
    const vz = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
    expect(vx).toBeCloseTo(0);
    expect(vy).toBeCloseTo(0);
    expect(vz).toBeCloseTo(-Math.hypot(3, 2, 5));
  });

  it("lookAt accepts an explicit up vector", () => {
    const m = lookAt([0, 0, 5], [0, 0, 0], [0, 1, 0]);
    expect(m[0]).toBeCloseTo(1);
    expect(m[5]).toBeCloseTo(1);
  });

  it("multiplies with the identity and in order", () => {
    const t = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1]);
    expect(Array.from(multiply(IDENT, t))).toEqual(Array.from(t));
    expect(Array.from(multiply(t, IDENT))).toEqual(Array.from(t));
    const s = new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1]);
    // translate after scale: x' = 2x + 5
    const ts = multiply(t, s);
    expect(ts[0]).toBe(2);
    expect(ts[12]).toBe(5);
  });

  it("projects to CSS pixels and returns null behind the camera", () => {
    const mvp = multiply(perspective(Math.PI / 2, 2, 0.1, 100), lookAt([0, 0, 0], [0, 0, -1]));
    const c = project(mvp, [0, 0, -5], 200, 100);
    expect(c.x).toBeCloseTo(100);
    expect(c.y).toBeCloseTo(50);
    expect(c.depth).toBeCloseTo(5);
    const up = project(mvp, [0, 5, -5], 200, 100);
    expect(up.y).toBeCloseTo(0);
    expect(project(mvp, [0, 0, 5], 200, 100)).toBeNull();
  });
});

describe("mesh", () => {
  const flat = { w: 3, h: 3, cell: 10, heights: new Float32Array(9).fill(500), x0: -10, y0: 10 };

  it("lays out position and normal per vertex", () => {
    const v = vertices(flat);
    expect(v).toHaveLength(9 * 6);
    // vertex (c=1, r=2)
    const i = (2 * 3 + 1) * 6;
    expect(v[i]).toBeCloseTo(0);
    expect(v[i + 1]).toBeCloseTo(0.5);
    expect(v[i + 2]).toBeCloseTo((20 - 10) / 1000);
  });

  it("has an upward unit normal on a flat plane", () => {
    const v = vertices(flat);
    for (let n = 0; n < 9; n++) {
      expect(v[n * 6 + 3]).toBeCloseTo(0);
      expect(v[n * 6 + 4]).toBeCloseTo(1);
      expect(v[n * 6 + 5]).toBeCloseTo(0);
    }
  });

  it("tilts the normal against the slope", () => {
    // height rises 10 m per 10 m cell going east: slope 1
    const heights = new Float32Array([0, 10, 20, 0, 10, 20, 0, 10, 20]);
    const v = vertices({ ...flat, heights });
    const i = 4 * 6;
    expect(v[i + 3]).toBeCloseTo(-Math.SQRT1_2);
    expect(v[i + 4]).toBeCloseTo(Math.SQRT1_2);
    expect(v[i + 5]).toBeCloseTo(0);
  });

  it("tilts the normal for a southward slope", () => {
    const heights = new Float32Array([0, 0, 0, 10, 10, 10, 20, 20, 20]);
    const v = vertices({ ...flat, heights });
    expect(v[4 * 6 + 5]).toBeCloseTo(-Math.SQRT1_2);
  });

  it("builds two triangles per cell", () => {
    expect(Array.from(triangles(3, 2))).toEqual([0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5]);
    expect(triangles(2, 2)).toHaveLength(6);
  });

  it("builds ridge lines along every Nth column", () => {
    expect(Array.from(ridgeLines(3, 3, 2))).toEqual([0, 3, 3, 6, 2, 5, 5, 8]);
    expect(ridgeLines(5, 3, 1)).toHaveLength(5 * 2 * 2);
    expect(ridgeLines(4, 2, 2)).toHaveLength(2 * 1 * 2);
  });

  it("picks every Nth vertex as a point", () => {
    expect(Array.from(pointIndices(3, 3, 1))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(Array.from(pointIndices(5, 5, 2))).toEqual([0, 2, 4, 10, 12, 14, 20, 22, 24]);
  });
});

describe("stars", () => {
  it("rng is deterministic and within [0, 1)", () => {
    const a = rng(1), b = rng(1), c = rng(2);
    const xs = Array.from({ length: 50 }, a);
    expect(Array.from({ length: 50 }, b)).toEqual(xs);
    expect(Array.from({ length: 50 }, c)).not.toEqual(xs);
    for (const x of xs) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it("lays out x, y, brightness triples", () => {
    const s = stars(200);
    expect(s).toHaveLength(600);
    for (let i = 0; i < 200; i++) {
      expect(Math.abs(s[i * 3])).toBeLessThanOrEqual(1);
      expect(Math.abs(s[i * 3 + 1])).toBeLessThanOrEqual(1);
      expect(s[i * 3 + 2]).toBeGreaterThanOrEqual(0);
      expect(s[i * 3 + 2]).toBeLessThanOrEqual(1);
    }
    expect(Array.from(stars(200))).toEqual(Array.from(s));
    expect(Array.from(stars(200, 1))).not.toEqual(Array.from(s));
    expect(Array.from(stars(10, 4417))).toEqual(Array.from(s.slice(0, 30)));
  });
});
