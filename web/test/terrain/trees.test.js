// Standing trees (trees.js): where the bands lie for a camera, how the
// renderer draws them, and when the page asks for them.
import { afterEach, describe, expect, it, vi } from "vitest";
import { BANDS, MAX_ABOVE_KM, MIN_PX, TREE_KM, treeBands, treeSource, viewRay } from "../../../blog/public/js/terrain/trees.js";
import { compose, start } from "../../../blog/public/js/terrain/world.js";
import { EXAG, toWorld } from "../../../blog/public/js/terrain/shots.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { vertices, triangles } from "../../../blog/public/js/terrain/mesh.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { build, MARKUP } from "./harness.js";
import { mockGL, called } from "./mockgl.js";
import { trn } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const SIZE = { w: 1440, h: 900 };
// an eye `up` km over ground at 1 km, looking north and a little down
const shot = (o = {}) => ({ eye: [0, 0, 1.6], look: [0, 30, 1.2], fov: 26, center: true, ...o });
const cam = (o) => compose(shot(o), SIZE, {});
const project = (c, p) => {
  const v = [...toWorld(p, EXAG), 1];
  const r = [0, 1, 2, 3].map((k) => c.mvp[k] * v[0] + c.mvp[4 + k] * v[1] + c.mvp[8 + k] * v[2] + c.mvp[12 + k] * v[3]);
  return [r[0] / r[3], r[1] / r[3]];
};

describe("where the trees stand", () => {
  it("reads the picture's edges back from the camera", () => {
    const c = cam();
    const v = viewRay(c.inv, c.eye, 0.4, -0.3);
    const k = 5 / Math.hypot(...v);
    const p = c.eye.map((e, i) => e + v[i] * k);
    const [x, y] = project(c, [p[0], -p[2], p[1] / EXAG]);
    expect(x).toBeCloseTo(0.4, 4);
    expect(y).toBeCloseTo(-0.3, 4);
  });
  it("starts at the first ground in the picture and runs on without a gap", () => {
    for (const o of [{}, { eye: [3, 2, 1.7], look: [-20, 5, 1.2] }, { center: false, look: [12, -18, 1] }]) {
      const c = cam(o);
      for (const tier of [2, 3]) {
        const bands = treeBands(c, 1, tier, 900);
        expect(bands).toHaveLength(2);
        expect(bands[1].from).toBe(bands[0].to);
        const { dir, from } = bands[0];
        const e = o.eye ?? [0, 0];
        // the near end is just under the bottom edge
        const y = project(c, [e[0] + dir[0] * from, e[1] + dir[1] * from, 1])[1];
        expect(y).toBeLessThan(-0.95);
        expect(y).toBeGreaterThan(-1.3);
        for (const [i, b] of bands.entries()) {
          expect(b.nx * b.ny).toBeLessThanOrEqual(BANDS[tier][i].max);
          expect(b.nx * b.ny).toBeGreaterThan(BANDS[tier][i].max * 0.9);
          // ground anywhere in the picture between the band's ends is inside its block
          for (const x of [-0.98, 0, 0.98]) for (const t of [0.02, 0.5, 0.98]) {
            const v = viewRay(c.inv, c.eye, x, -0.9);
            const f = Math.hypot(v[0], v[2]);
            const along = (v[0] * dir[0] - v[2] * dir[1]) / f;
            const d = (b.from + (b.to - b.from) * t) / along;
            const ci = (e[0] + (v[0] / f) * d) / b.s - b.i0, cj = (e[1] - (v[2] / f) * d) / b.s - b.j0;
            expect(ci > -1 && ci < b.nx + 1 && cj > -1 && cj < b.ny + 1).toBe(true);
          }
        }
      }
    }
  });
  it("stops where a tree would be too small to see", () => {
    const b = treeBands(cam({ fov: 60 }), 1, 3, 300);
    for (const { to } of b) expect((TREE_KM * EXAG * 300) / (to * 2 * Math.tan((60 * Math.PI) / 360))).toBeGreaterThan(MIN_PX * 0.9);
    expect(treeBands(cam({ fov: 60 }), 1, 3, 40)).toEqual([]);
  });
  it("has none on the lowest tier, high up, underground, or with no ground at the bottom of the picture", () => {
    expect(treeBands(cam(), 1, 1, 900)).toEqual([]);
    expect(treeBands(cam({ eye: [0, 0, 1.1 + MAX_ABOVE_KM] }), 1, 3, 900)).toEqual([]);
    expect(treeBands(cam(), 2, 3, 900)).toEqual([]);
    expect(treeBands(cam({ look: [0, 3, 3] }), 1, 3, 900)).toEqual([]);
    // straight down there is no way ahead
    const c = cam();
    const down = new Float32Array(16);
    down[13] = -1; down[15] = 1;
    expect(treeBands({ ...c, eye: [0, 1.5, 0], inv: down }, 0, 3, 900)).toEqual([]);
    // the corners look opposite ways: the eye looks almost straight down
    const wide = new Float32Array([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0.01, 1]);
    expect(treeBands({ ...c, eye: [0, 1.5, 0], inv: wide }, 0, 3, 900)).toEqual([]);
  });
  it("is one WebGL2 program", () => {
    const { vs, fs } = treeSource();
    expect(vs.startsWith("#version 300 es")).toBe(true);
    expect(vs).toContain("gl_InstanceID");
    expect(fs).toContain("vec3 shine(");
  });
});

describe("drawing the trees", () => {
  const grid = () => decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
  const land = { w: 2, h: 2, px: new Uint8Array(16), wide: { geo: [0, 0, 1], size: [2, 1], off: 0 }, core: null };
  const bands = [{ s: 0.02, wide: 1, dir: [0, 1], from: 1, to: 2, i0: 3, j0: 4, nx: 10, ny: 20 }, { s: 0.04, wide: 1.4, dir: [0, 1], from: 2, to: 5, i0: 5, j0: 6, nx: 7, ny: 8 }];
  const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 3, 0], exag: 1.25, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, trees: bands, ...o });
  const setup = (samples = 0) => {
    const gl = mockGL();
    const was = gl.getParameter;
    gl.getParameter = (p) => (p === "SAMPLES" ? samples : was(p));
    const r = createRenderer(gl);
    const t = grid();
    r.setGrid("wide", t, vertices(t), triangles(t.w, t.h), 1.25);
    r.setLand(land);
    gl.calls.length = 0;
    return { gl, r };
  };
  const trees = (gl) => called(gl, "drawArraysInstanced").map((c) => c[4]);
  const u = (gl, name) => called(gl, "uniform1f").filter((c) => c[1] && c[1].name === name).map((c) => c[2]);

  it("draws the shadows, then the trees, band by band, and compiles once", () => {
    for (const samples of [0, 4]) {
      const { gl, r } = setup(samples);
      r.draw(frame(), resolve(1));
      expect(trees(gl)).toEqual([200, 56, 200, 56]);
      expect(u(gl, "uCast")).toEqual([1, 0]);
      expect(u(gl, "uCut")).toEqual([0.02, samples ? 0.05 : 0.5]);
      expect(u(gl, "uLast")).toEqual([0, 1, 0, 1]);
      expect(called(gl, "enable").some((c) => c[1] === "SAMPLE_ALPHA_TO_COVERAGE")).toBe(samples > 0);
      const linked = called(gl, "linkProgram").length;
      r.draw(frame(), resolve(1));
      expect(called(gl, "linkProgram")).toHaveLength(linked);
      r.dispose();
    }
  });
  it("casts no shadows without direct light", () => {
    const { gl, r } = setup();
    r.draw(frame(), { ...resolve(1), sunK: 0 });
    expect(trees(gl)).toEqual([200, 56]);
  });
  it("draws none without bands or before the land cover is in", () => {
    const { gl, r } = setup();
    r.draw(frame({ trees: [] }), resolve(1));
    r.draw(frame({ trees: null }), resolve(1));
    r.setLand(null);
    r.draw(frame(), resolve(1));
    expect(trees(gl)).toEqual([]);
  });
});

describe("trees in the world", () => {
  const boot = async (quality, off) => {
    const html = MARKUP.replace('data-world-animate="0"', `data-world-animate="1"${off ? ' data-world-trees="0"' : ""}`);
    const t = build({ html, store: { "terrain-freeze": JSON.stringify({ y: 1, animate: true }), "terrain-quality": quality } });
    await start(t.root, t.win);
    for (let i = 0; i < 2; i++) await t.settle();
    t.fire("scroll");
    t.run(3);
    return t.root.dataset.worldTreeCells;
  };
  it("asks for bands above the lowest tier only, and not when switched off", async () => {
    expect(await boot("high")).toMatch(/^\d+$/);
    expect(await boot("low")).toBeUndefined();
    expect(await boot("high", true)).toBeUndefined();
  });
});
