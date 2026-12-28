// The towns by day (town.js): where the houses stand, how the renderer draws
// them, and when the page places them.
import { afterEach, describe, expect, it, vi } from "vitest";
import { townPoints, townSource, hash, FLOATS, MIN_NEAR, PER_CELL, SETBACK, STREETS, URBAN } from "../../../blog/public/js/terrain/town.js";
import { decodeLandCover } from "../../../blog/public/js/terrain/landcover.js";
import { start } from "../../../blog/public/js/terrain/world.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { vertices, triangles } from "../../../blog/public/js/terrain/mesh.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { build, MARKUP } from "./harness.js";
import { mockGL, called } from "./mockgl.js";
import { bin, trn } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const points = (p) => Array.from({ length: p.length / FLOATS }, (_, i) => Array.from(p.slice(i * FLOATS, (i + 1) * FLOATS)));
// a layer with the given cells urban
const layer = (w, h, on) => ({ w, h, cell: 250, x0: 1000, y0: 5000, data: Uint8Array.from({ length: w * h }, (_, i) => (on(i % w, Math.floor(i / w)) ? URBAN : 6)) });

describe("where the houses stand", () => {
  it("is on built-up ground, with fewer at the edge and none along a road", () => {
    const block = points(townPoints(layer(9, 9, () => true), () => 1100));
    // the middle cell has all its neighbours, a corner cell nine of 25
    const inCell = (c, r) => block.filter(([x, , z]) => Math.round((x * 1000 - 1000) / 250) === c && Math.round((5000 + z * 1000) / 250) === r).length;
    expect(inCell(4, 4)).toBe(PER_CELL);
    expect(inCell(0, 0)).toBe(Math.round((PER_CELL * 9) / 25));
    expect(block.every(([, h]) => Math.abs(h - 1.1) < 1e-6)).toBe(true);
    // a road: one cell wide, five urban cells in any 25
    expect(MIN_NEAR).toBeGreaterThan(5);
    expect(townPoints(layer(20, 9, (c, r) => r === 4), () => 1100)).toHaveLength(0);
  });
  it("stays inside its cell, lines streets and leaves trees where they fall", () => {
    const l = layer(1, 1, () => true);
    const big = { ...layer(24, 24, () => true) };
    let off = 0, houses = 0, trees = 0;
    for (const [x, , z, kind] of points(townPoints(big, () => null))) {
      const u = (x * 1000 - 1000) / 250 + 0.5, v = (5000 + z * 1000) / 250 + 0.5;
      expect(u).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(24);
      const toStreet = (t) => Math.abs(((t * STREETS) % 1) - 0.5) / STREETS;
      if (kind === 2) trees++;
      else {
        houses++;
        // a set distance from a street on one axis or the other
        if (![u, v].some((t) => Math.abs(toStreet(t) - SETBACK) < 0.0125)) off++;
      }
    }
    expect(off).toBe(0);
    expect(trees / (trees + houses)).toBeGreaterThan(0.35);
    expect(trees / (trees + houses)).toBeLessThan(0.5);
    // alone, a cell is no town
    expect(townPoints(l, () => 0)).toHaveLength(0);
  });
  it("is the same every time, and puts Bend and Redmond on the map", () => {
    expect([hash(3, 4, 5), hash(3, 4, 5)]).toEqual([hash(3, 4, 5), hash(3, 4, 5)]);
    const wide = decodeLandCover(bin("landcover.bin")).layers[0];
    const all = points(townPoints(wide, () => 1100));
    expect(all.length).toBeGreaterThan(40_000);
    expect(all.length).toBeLessThan(80_000);
    const near = (x, n, r) => all.filter((p) => Math.hypot(p[0] - x, -p[2] - n) < r).length;
    // km from the map's middle: downtown Bend and Redmond, and the Three Sisters
    expect(near(24.3, -1.3, 3)).toBeGreaterThan(5_000);
    expect(near(35, 22, 3)).toBeGreaterThan(3_000);
    expect(near(-9, 0, 12)).toBe(0);
  });
});

describe("drawing the town", () => {
  const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 3, 0], exag: 1.25, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, houses: true, ...o });
  const setup = () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    const t = decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
    r.setGrid("wide", t, vertices(t), triangles(t.w, t.h), 1.25);
    return { gl, r };
  };
  const drawn = (gl) => called(gl, "drawArrays").filter((c) => c[1] === "POINTS").map((c) => c[3]);
  const u = (gl, name) => called(gl, "uniform1f").filter((c) => c[1] && c[1].name === name).map((c) => c[2]);
  const pts = new Float32Array(3 * FLOATS);

  it("draws one point a house, tells the shader about snow, and compiles once", () => {
    const { gl, r } = setup();
    r.setTown(pts);
    r.draw(frame(), resolve(1));
    expect(drawn(gl)).toEqual([3]);
    expect(u(gl, "uRoofSnow")).toEqual([0]);
    const linked = called(gl, "linkProgram").length;
    r.setTown(new Float32Array(2 * FLOATS));
    r.draw(frame({ roofSnow: 0.5 }), { ...resolve(1), lin: 1 });
    expect(drawn(gl)).toEqual([3, 2]);
    expect(u(gl, "uRoofSnow")).toEqual([0, 0.5]);
    expect(called(gl, "linkProgram")).toHaveLength(linked);
    r.dispose();
  });
  it("draws none before they arrive, when dropped or when not asked", () => {
    const { gl, r } = setup();
    r.setTown(null);
    r.setTown(new Float32Array(0));
    r.draw(frame(), resolve(1));
    r.setTown(pts);
    r.draw(frame({ houses: false }), resolve(1));
    r.setTown(null);
    r.draw(frame(), resolve(1));
    expect(drawn(gl)).toEqual([]);
    r.dispose();
  });
  it("sizes each by its true size and fades what is thinner than a pixel", () => {
    const { vs, fs } = townSource();
    expect(vs).toContain("vShare = min(1.0, wh.x / 1.0) * min(1.0, wh.y / 1.0);");
    expect(fs).toContain("vec4(col * vShare, vShare)");
  });
});

describe("houses in the world", () => {
  const HTML = (off) => MARKUP.replace('data-world-peaks="/t/peaks.json"', `data-world-peaks="/t/peaks.json" data-world-land-src="/t/landcover.bin"${off ? ' data-world-town="0"' : ""}`);
  const file = (name) => () => Promise.resolve({ arrayBuffer: async () => bin(name) });
  const boot = async (quality, off) => {
    const t = build({ html: HTML(off), store: { "terrain-quality": quality }, fetchOver: { "/t/landcover.bin": file("landcover.bin"), "/t/core.bin": file("terrain-core.bin") } });
    const w = await start(t.root, t.win);
    t.frame(700);
    t.run(9);
    for (let i = 0; i < 4; i++) await t.settle();
    t.fire("scroll");
    t.run(1);
    return { ...t, st: w.state };
  };
  it("are placed once above the lowest tier, and not when switched off", async () => {
    const low = await boot("low");
    expect(low.root.dataset.worldHouses).toBeUndefined();
    low.st.setTier(2, "test", false);
    const n = low.root.dataset.worldHouses;
    expect(Number(n)).toBeGreaterThan(40_000);
    low.st.setTier(1, "test", false);
    low.st.setTier(2, "test", false);
    expect(low.root.dataset.worldHouses).toBe(n);
    const off = await boot("high", true);
    expect(off.root.dataset.worldLand).toBe("full");
    expect(off.root.dataset.worldHouses).toBeUndefined();
  });
});
