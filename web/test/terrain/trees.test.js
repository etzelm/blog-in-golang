// Standing trees (trees.js): what grows where, which patches of ground are
// drawn for a camera, how the renderer draws them, and when the page asks.
import { afterEach, describe, expect, it, vi } from "vitest";
import { count, createForest, FADE_PX, FAR_PX, FAR_WIDE, FOREST, KEEP_TILES, KINDS, OPEN, MAX_ABOVE_KM, THIN_ABOVE_KM, plant, SIDE, STRIDE, TILE_KM, TREE_LINE_M, TREE_KM, treeSource, vhash, vnoise, wideAt } from "../../../blog/public/js/terrain/trees.js";
import { classAt, CONIFER, decodeLandCover, DRY_GRASS, JUNIPER, PONDEROSA, SAGE, SHRUB, URBAN } from "../../../blog/public/js/terrain/landcover.js";
import { compose, start } from "../../../blog/public/js/terrain/world.js";
import { EXAG } from "../../../blog/public/js/terrain/shots.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { meshOf } from "../../../blog/public/js/terrain/mesh.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { build, MARKUP } from "./harness.js";
import { mockGL, called } from "./mockgl.js";
import { bin, trn } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const SIZE = { w: 1440, h: 900 };
const real = decodeLandCover(bin("landcover.bin"));
// a land of one class, 120 km across, with an optional finer layer in the middle
const landOf = (k, core = k) => ({
  palette: real.palette,
  layers: [{ w: 120, h: 120, x0: -60000, y0: 60000, cell: 1000, data: new Uint8Array(14400).fill(k) }, { w: 4, h: 4, x0: -1500, y0: 1500, cell: 1000, data: new Uint8Array(16).fill(core) }],
});
const flat = () => 1000;
// an eye 0.6 km over ground at 1 km, looking north and a little down
const cam = (o = {}, size = SIZE) => compose({ eye: [0, 0, 1.6], look: [0, 30, 1.2], fov: 26, center: true, ...o }, size, {});
const trees = (t) => Array.from({ length: t.n }, (_, i) => {
  const v = new DataView(t.data.buffer, i * STRIDE);
  return { x: v.getFloat32(0, true), y: v.getFloat32(4, true), n: -v.getFloat32(8, true), rank: v.getUint8(12), tall: v.getUint8(13) / 5000, spire: v.getUint8(15) / 255, rgb: [16, 17, 18].map((k) => v.getUint8(k)) };
});
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

describe("what grows where", () => {
  it("has a few trees on open ground, far fewer than in any woodland", () => {
    const n = (k) => plant(landOf(k), flat, 13, 4, 1).n / (SIDE * SIDE);
    for (const k of [SAGE, SHRUB, DRY_GRASS]) {
      expect(n(k)).toBeGreaterThan(0.4 * OPEN[k].share);
      expect(n(k)).toBeLessThan(1.6 * OPEN[k].share);
      expect(n(k)).toBeLessThan(0.7 * n(JUNIPER));
    }
    // young pines among the junipers in the brush
    expect(new Set(trees(plant(landOf(SHRUB), flat, 13, 4, 1)).map((t) => t.spire > 0.4)).size).toBe(2);
  });
  it("has no juniper in the mountains or west of them, and nothing above the tree line", () => {
    const on = (h, ti) => trees(plant(landOf(SHRUB), () => h, ti, 4, 1));
    const round = (l) => l.filter((t) => t.spire < 0.4).length;
    expect(round(on(1100, 13))).toBeGreaterThan(20);
    for (const l of [on(1700, 13), on(1100, -20)]) {
      expect(l.length).toBeGreaterThan(100);
      expect(round(l)).toBe(0);
    }
    expect(on(2150, 13).length).toBeLessThan(0.7 * on(1700, 13).length);
    expect(on(TREE_LINE_M[1], 13)).toHaveLength(0);
    expect(plant(landOf(SHRUB), () => null, 13, 4, 1).n).toBe(0);
  });
  it("has a hash and noise in 0..1 that repeat", () => {
    const h = Array.from({ length: 400 }, (_, i) => vhash(i, 3 * i + 1));
    expect(Math.min(...h)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...h)).toBeLessThan(1);
    expect(mean(h)).toBeCloseTo(0.5, 1);
    expect(vnoise(3, 4)).toBeCloseTo(vhash(3, 4), 12);
    expect(vnoise(3.5, 4)).toBeCloseTo((vhash(3, 4) + vhash(4, 4)) / 2, 12);
  });
  it("reads the fine land cover where it reaches, else the wide one, else none", () => {
    const l = landOf(CONIFER, JUNIPER);
    expect(classAt(l, 0, 0)).toBe(JUNIPER);
    expect(classAt(l, 20, 0)).toBe(CONIFER);
    expect(classAt(l, 500, 0)).toBe(0);
  });
  it("plants more and taller trees in closed forest than in open woodland, in random order", () => {
    const [fir, pine, jun] = [CONIFER, PONDEROSA, JUNIPER].map((k) => plant(landOf(k), flat, 3, 4, 1));
    expect(fir.n).toBeGreaterThan(pine.n);
    expect(pine.n).toBeGreaterThan(2 * jun.n);
    expect(jun.n).toBeGreaterThan(20);
    const [f, p, j] = [fir, pine, jun].map(trees);
    expect(mean(p.map((t) => t.tall))).toBeGreaterThan(2 * mean(j.map((t) => t.tall)));
    expect(mean(f.map((t) => t.spire))).toBeGreaterThan(mean(p.map((t) => t.spire)));
    for (const t of p) {
      expect(t.x).toBeGreaterThan(3 * TILE_KM - 1e-6);
      expect(t.x).toBeLessThan(4 * TILE_KM + 1e-6);
      expect(t.n).toBeGreaterThan(4 * TILE_KM - 1e-6);
      expect(t.n).toBeLessThan(5 * TILE_KM + 1e-6);
      expect(t.y).toBeCloseTo(1, 6);
    }
    for (let i = 1; i < p.length; i++) expect(p[i].rank).toBeGreaterThanOrEqual(p[i - 1].rank);
    // no two alike: young trees and old ones, lighter and darker
    const h = p.map((t) => t.tall).sort((a, b) => a - b);
    expect(h.at(-1) / h[0]).toBeGreaterThan(3);
    expect(h.at(-1)).toBeLessThan(0.05);
    const g = p.map((t) => t.rgb[1]).sort((a, b) => a - b);
    expect(g.at(-1) / g[0]).toBeGreaterThan(1.5);
  });
  it("plants the same trees every time, and only the first of them at a lower level", () => {
    const l = landOf(PONDEROSA);
    const all = plant(l, flat, -2, 7, 1), some = plant(l, flat, -2, 7, 0.5);
    expect(some.n).toBeGreaterThan(all.n * 0.4);
    expect(some.n).toBeLessThan(all.n * 0.6);
    expect(Array.from(all.data.slice(0, some.data.length))).toEqual(Array.from(some.data));
  });
  it("leaves water, rock and ground off the map bare", () => {
    expect(plant(landOf(1), flat, 0, 0, 1)).toMatchObject({ n: 0, lo: 0, hi: 0 });
    expect(plant(landOf(CONIFER), () => null, 0, 0, 1).n).toBe(0);
    const hill = plant(landOf(CONIFER), (x) => 1000 + 100 * x, 0, 0, 1);
    expect(hill.hi).toBeGreaterThan(hill.lo);
  });
  it("counts the trees under a share of the ranks", () => {
    const t = plant(landOf(CONIFER), flat, 0, 0, 1);
    expect(count(t, 1)).toBe(t.n);
    expect(count(t, 0)).toBe(0);
    const n = count(t, 0.3);
    expect(t.data[(n - 1) * STRIDE + 12]).toBeLessThan(0.3 * 255);
    expect(t.data[n * STRIDE + 12]).toBeGreaterThanOrEqual(0.3 * 255);
  });
  it("lets one tree stand for a clump far away", () => {
    expect(wideAt(FAR_PX)).toBe(1);
    expect(wideAt(100)).toBe(1);
    expect(wideAt(FADE_PX[0])).toBeCloseTo(1 + FAR_WIDE);
    expect(wideAt(0)).toBeCloseTo(1 + FAR_WIDE);
  });
  it("is one WebGL2 program", () => {
    const { vs, fs } = treeSource();
    expect(vs.startsWith("#version 300 es")).toBe(true);
    expect(vs).toContain("attribute vec4 aTree");
    expect(fs).toContain("vec3 shine(");
  });
});

describe("the tiles a camera needs", () => {
  const pick = (f, c, o = {}) => f.pick(c, o.ground ?? 1, o.tier ?? 3, o.h ?? 900, o.now ?? 1000, o.all ?? true);

  it("runs from the first ground in the picture to where trees are too small to see, nearest first and thinner with distance", () => {
    const f = createForest(landOf(CONIFER), flat, () => 0);
    const c = cam();
    pick(f, c);
    const got = pick(f, c); // the second time the tiles' own numbers are known
    expect(got.pending).toBe(0);
    const { list, total, pxKm } = got;
    expect(list.length).toBeGreaterThan(50);
    expect(list[0].near).toBeLessThan(3);
    const reach = (TREE_KM * EXAG * pxKm) / FADE_PX[0];
    expect(list.at(-1).near).toBeGreaterThan(reach - 4 * TILE_KM);
    expect(list.at(-1).near).toBeLessThan(reach + TILE_KM);
    expect(list.at(-1).keep).toBeLessThan(list[0].keep / 3);
    for (let i = 1; i < list.length; i++) expect(list[i].near).toBeGreaterThan(list[i - 1].near - 0.7);
    expect(total).toBe(list.reduce((n, t) => n + t.count, 0));
    // closed forest everywhere asks for more than the tier may draw: all of it
    // is thinned, none cut off
    expect(total).toBeLessThan(FOREST[3].max * 1.15);
    expect(total).toBeGreaterThan(FOREST[3].max * 0.6);
    expect(pick(f, c, { tier: 2 }).total).toBeLessThan(FOREST[2].max * 1.15);
  });
  it("sees more of a slope that faces the eye", () => {
    // ground rising northward 10 km ahead, as seen from the south
    const f = createForest(landOf(CONIFER), (x, n) => 1000 + Math.max(0, n - 10) * 120, () => 0);
    const c = cam({ look: [0, 30, 1.6] });
    pick(f, c);
    const { list } = pick(f, c);
    const keep = (d) => mean(list.filter((t) => Math.abs(t.near - d) < 1).map((t) => t.keep));
    expect(keep(14)).toBeGreaterThan(keep(8));
  });
  it("skips tiles hidden behind nearer ground", () => {
    const ridge = (x, n) => (n > 6 && n < 9 ? 1500 : 1000);
    const open = createForest(landOf(CONIFER), flat, () => 0), shut = createForest(landOf(CONIFER), ridge, () => 0);
    const far = (f) => pick(f, cam()).list.filter((t) => t.near > 11).length;
    expect(far(open)).toBeGreaterThan(50);
    expect(far(shut)).toBe(0);
    expect(pick(shut, cam()).list.some((t) => t.near > 5 && t.near < 9)).toBe(true);
  });
  it("has none on the lowest tier, high up, underground, or past the map", () => {
    const f = createForest(landOf(CONIFER), flat, () => 0);
    const none = { list: [], pending: 0, total: 0, homes: 0 };
    expect(pick(f, cam(), { tier: 1 })).toEqual(none);
    expect(pick(f, cam({ eye: [0, 0, 1.1 + MAX_ABOVE_KM] }))).toEqual(none);
    expect(pick(f, cam(), { ground: 2 })).toEqual(none);
    expect(pick(createForest(landOf(CONIFER), () => null, () => 0), cam()).list).toEqual([]);
    // bare ground keeps its tiles but draws nothing
    expect(pick(createForest(landOf(1), flat, () => 0), cam())).toMatchObject({ list: [], total: 0 });
    // the map's edge runs through a tile: the ground beside it counts as level
    expect(pick(createForest(landOf(CONIFER), (x) => (x > 0.6 ? null : 1000), () => 0), cam()).list.length).toBeGreaterThan(10);
  });
  it("plants only for a few milliseconds a frame, then grows the new trees in", () => {
    let t = 0;
    const f = createForest(landOf(CONIFER), flat, () => (t += 0.9));
    const c = cam();
    const first = pick(f, c, { all: false, now: 0 });
    expect(first.pending).toBeGreaterThan(20);
    expect(first.list.length).toBeLessThan(8);
    expect(first.list.every((x) => x.grow === 0)).toBe(true);
    let n = 0, got = first;
    while (got.pending && n < 400) got = pick(f, c, { all: false, now: 16 * ++n });
    expect(n).toBeGreaterThan(20);
    expect(n).toBeLessThan(400);
    expect(got.list.every((x) => x.grow === 1)).toBe(true);
    expect(got.list.length).toBeGreaterThan(50);
    // coming closer asks for more trees of a tile already there: it is planted
    // again when there is time, and drawn as it is until then
    const near = cam({ eye: [0, 8, 1.6] });
    t = 0;
    const slow = createForest(landOf(CONIFER), flat, () => (t += 0.9));
    pick(slow, c);
    const again = pick(slow, near, { all: false, now: 5000 });
    expect(again.pending).toBeGreaterThan(0);
    expect(again.list.length).toBeGreaterThan(20);
  });
  it("hands back the tiles it lets go of, and all of them when asked", () => {
    const f = createForest(landOf(CONIFER), flat, () => 0);
    let gone = 0, planted = 0;
    for (let i = 0; i < 6; i++) {
      const got = pick(f, cam({ eye: [i * 9 - 24, -30 + i * 6, 1.6], look: [i * 9 - 24, 30, 1.2] }));
      gone += got.gone.length;
      planted = got.tiles;
      expect(got.tiles).toBeLessThanOrEqual(Math.max(KEEP_TILES, got.list.length));
    }
    expect(gone).toBeGreaterThan(0);
    expect(f.clear()).toHaveLength(planted);
    expect(f.clear()).toEqual([]);
  });
});

describe("a town in the forest", () => {
  // a stand-in for createTown: five houses on every tile, nothing grows east of 0
  const homes = () => ({ n: 5, data: new Uint8Array(5 * 20), room: new Float64Array(3) });
  const busy = vi.fn(() => (x) => x > 0);
  it("has trees in its yards, none where a house or a road is", () => {
    const all = trees(plant(landOf(URBAN), flat, 0, 0, 1));
    expect(all.length).toBeGreaterThan(1000);
    // street trees, junipers and pines
    expect(all.some((t) => t.spire < 0.2) && all.some((t) => t.spire > 0.5)).toBe(true);
    expect(plant(landOf(URBAN), flat, 0, 0, 1, () => true).n).toBe(0);
  });
  it("keeps its houses when only more trees are wanted, and builds again on new ground", () => {
    const f = createForest(landOf(CONIFER), flat, () => 0);
    const built = vi.fn(homes);
    const c = cam();
    pick0(f, c);
    f.setTown({ houses: built, busy });
    const got = pick0(f, c);
    expect(got.homes).toBeGreaterThan(20);
    expect(got.list.every((t) => t.tile.homes)).toBe(true);
    // no tree where the town says there is no room
    expect(got.list.filter((t) => t.count).every((t) => new Float32Array(t.tile.data.buffer.slice(0, 4))[0] <= 0)).toBe(true);
    const n = built.mock.calls.length;
    // closer: more trees on the same tiles, the same houses
    const before = new Map(got.list.map((t) => [t.tile.data, t.tile.homes]));
    pick0(f, cam({ eye: [0, 6, 1.3] }));
    expect(before.size).toBeGreaterThan(10);
    const seen = built.mock.calls.map((k) => k.slice(0, 2).join());
    expect(new Set(seen).size).toBe(seen.length);
    f.reground();
    const again = pick0(f, c);
    expect(built.mock.calls.length).toBeGreaterThan(n);
    // the old houses are handed back to be freed
    expect(again.gone.filter((t) => t.homes).length).toBeGreaterThan(10);
  });
  it("stays in sight from higher up, where the trees thin out and stop", () => {
    const f = createForest(landOf(CONIFER), flat, () => 0);
    f.setTown({ houses: homes, busy });
    const from = (up) => pick0(f, cam({ eye: [0, 0, 1 + up], look: [0, 12, 1] }));
    pick0(f, cam({ eye: [0, 0, 1 + THIN_ABOVE_KM], look: [0, 12, 1] }));
    const [low, mid, high] = [THIN_ABOVE_KM, (THIN_ABOVE_KM + MAX_ABOVE_KM) / 2, MAX_ABOVE_KM + 0.1].map(from);
    expect(mid.total).toBeLessThan(0.7 * low.total);
    expect(mid.total).toBeGreaterThan(0.3 * low.total);
    expect(high.total).toBe(0);
    expect(high.homes).toBeGreaterThan(0.8 * mid.homes);
    // two faces of a house do where it is small
    expect(low.list.some((t) => t.whole) && low.list.some((t) => t.homes && !t.whole)).toBe(true);
  });
  it("stands without a forest too", () => {
    const f = createForest(landOf(CONIFER), flat, () => 0, false);
    busy.mockClear();
    f.setTown({ houses: (i, j) => (i < 0 ? null : homes(i, j)), busy });
    const got = pick0(f, cam());
    expect(busy).not.toHaveBeenCalled();
    expect(got.total).toBe(0);
    expect(got.homes).toBeGreaterThan(20);
    expect(got.list.every((t) => t.tile.homes && t.count === 0)).toBe(true);
  });
});
const pick0 = (f, c) => f.pick(c, 1, 3, 900, 1000, true);

describe("the forest over time", () => {
  it("answers a still view from the last frame, and works again when anything changes", () => {
    const height = vi.fn(flat);
    const f = createForest(landOf(CONIFER), height, () => 0);
    const go = (c, now = 9000) => f.pick(c, 1, 3, 900, now, false);
    const c = cam();
    for (let i = 0; i < 3; i++) go(c, i * 5000);
    const n = height.mock.calls.length;
    const a = go(c);
    expect(height.mock.calls.length).toBe(n);
    expect(a.gone).toEqual([]);
    expect(go(cam({ eye: [0.01, 0, 1.6] })).list.length).toBeGreaterThan(50);
    expect(height.mock.calls.length).toBeGreaterThan(n);
  });
  it("moves onto new ground tile by tile, drawing the old trees until then", () => {
    let base = 1000, t = 0;
    const f = createForest(landOf(CONIFER), () => base, () => (t += 0.9));
    const c = cam();
    const settle = () => { let got, n = 0; do got = f.pick(c, 1, 3, 900, 1e5 + 16 * n, false); while (got.pending && ++n < 900); return got; };
    const was = settle();
    was.list.forEach((x) => { x.tile.gpu = {}; });
    base = 1010;
    f.reground();
    const mid = f.pick(c, 1, 3, 900, 2e5, false);
    expect(mid.pending).toBeGreaterThan(20);
    expect(mid.list.length).toBeGreaterThan(was.list.length * 0.9);
    expect(mid.list.every((x) => x.grow === 1)).toBe(true);
    const now = settle();
    expect(now.list.every((x) => x.tile.lo > 1.009 && x.tile.old)).toBe(true);
  });
});

describe("drawing the trees", () => {
  const grid = () => decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
  const land = { w: 2, h: 2, px: new Uint8Array(16), wide: { geo: [0, 0, 1], size: [2, 1], off: 0 }, core: null };
  const tile = () => ({ n: 9, data: new Uint8Array(9 * STRIDE) });
  const set = (o = {}) => ({ list: [{ tile: tile(), count: 7, keep: 1, grow: 1, near: 0.5 }, { tile: tile(), count: 5, keep: 0.4, grow: 0.2, near: 30 }], gone: [], pxKm: 2000, ...o });
  const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 3, 0], exag: 1.25, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, trees: set(), ...o });
  const setup = (samples = 0) => {
    const gl = mockGL();
    const was = gl.getParameter;
    gl.getParameter = (p) => (p === "SAMPLES" ? samples : was(p));
    const r = createRenderer(gl);
    const t = grid();
    r.setGrid("wide", t, meshOf(t), 1.25);
    r.setLand(land);
    gl.calls.length = 0;
    return { gl, r };
  };
  const drawn = (gl) => called(gl, "drawArraysInstanced").map((c) => c[4]);
  const u = (gl, name) => called(gl, "uniform1f").filter((c) => c[1] && c[1].name === name).map((c) => c[2]);

  it("draws the trees before the ground and the shadows of the near ones after it, and uploads a tile once", () => {
    for (const samples of [0, 4]) {
      const { gl, r } = setup(samples);
      const f = frame();
      r.draw(f, resolve(1));
      expect(drawn(gl)).toEqual([7, 5, 7]);
      expect(u(gl, "uCast")).toEqual([0, 1]);
      expect(u(gl, "uCut")).toEqual([samples ? 0.05 : 0.5, 0.02]);
      const order = gl.calls.map((c) => c[0]).filter((n) => /^draw(Elements|ArraysInstanced)$/.test(n));
      expect(order).toEqual(["drawArraysInstanced", "drawArraysInstanced", "drawElements", "drawArraysInstanced"]);
      expect(called(gl, "enable").some((c) => c[1] === "SAMPLE_ALPHA_TO_COVERAGE")).toBe(samples > 0);
      const linked = called(gl, "linkProgram").length, up = called(gl, "bufferData").length;
      r.draw(f, resolve(1));
      expect(called(gl, "linkProgram")).toHaveLength(linked);
      expect(called(gl, "bufferData")).toHaveLength(up);
      r.dispose();
    }
  });
  it("frees the buffer of a tile planted again or let go", () => {
    const { gl, r } = setup();
    const f = frame();
    r.draw(f, resolve(1));
    const [a, b] = f.trees.list.map((t) => t.tile);
    gl.calls.length = 0;
    r.draw(frame({ trees: set({ list: [{ tile: { ...tile(), old: a.gpu }, count: 3, keep: 1, grow: 1, near: 1 }], gone: [b] }) }), resolve(1));
    expect(called(gl, "deleteBuffer").map((c) => c[1])).toHaveLength(2);
    expect(b.gpu).toBeNull();
  });
  it("casts no shadows without direct light", () => {
    const { gl, r } = setup();
    r.draw(frame(), { ...resolve(1), sunK: 0 });
    expect(drawn(gl)).toEqual([7, 5]);
  });
  it("draws none without tiles or before the land cover is in", () => {
    const { gl, r } = setup();
    r.draw(frame({ trees: { list: [], pending: 0 } }), resolve(1));
    r.draw(frame({ trees: null }), resolve(1));
    r.setLand(null);
    r.draw(frame(), resolve(1));
    expect(drawn(gl)).toEqual([]);
  });
});

describe("trees in the world", () => {
  const boot = async (quality, o = {}) => {
    const html = MARKUP.replace('data-world-animate="0"', `data-world-animate="1"${o.off ? ' data-world-trees="0"' : ""}`)
      .replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-land-src="/t/landcover.bin"');
    const file = (name) => () => Promise.resolve({ arrayBuffer: async () => bin(name) });
    const t = build({ html, store: { "terrain-quality": quality, "terrain-freeze": JSON.stringify({ y: 1, animate: true }) }, fetchOver: { "/t/landcover.bin": file("landcover.bin"), "/t/core.bin": file("terrain-core.bin") } });
    const w = await start(t.root, t.win);
    t.frame(700);
    // a pinned page draws when asked: the probe frames, then one with the trees
    const draw = (n) => { for (let i = 0; i < n; i++) { t.fire("scroll"); t.run(1); } };
    draw(12);
    for (let i = 0; i < 4; i++) await t.settle();
    draw(4);
    return { ...t, w, trees: () => t.root.dataset.worldTreeCount };
  };
  it("plants them above the lowest tier only, and not when switched off", async () => {
    expect(Number((await boot("high")).trees())).toBeGreaterThan(1000);
    expect((await boot("low")).trees()).toBeUndefined();
    expect((await boot("high", { off: true })).trees()).toBe("0");
  });
  it("does not keep a page busy that dropped to the lowest tier while planting", async () => {
    const t = await boot("high");
    expect(t.calls("drawArraysInstanced").length).toBeGreaterThan(10);
    const before = t.calls("deleteBuffer").length;
    t.root.__world.planting = true;
    t.root.__world.setTier(1, "test", false);
    t.fire("scroll");
    t.run(1);
    expect(t.root.__world.planting).toBe(false);
    expect(t.calls("deleteBuffer").length).toBeGreaterThan(before + 10);
  });
  it("frees their buffers when the scene stops", async () => {
    const t = await boot("high");
    const up = t.calls("drawArraysInstanced").length;
    expect(up).toBeGreaterThan(10);
    const before = t.calls("deleteBuffer").length;
    t.doc.querySelector("canvas").dispatchEvent(new window.Event("webglcontextlost"));
    expect(t.root.dataset.world).toBe("static");
    expect(t.calls("deleteBuffer").length).toBeGreaterThan(before + 10);
  });
});
