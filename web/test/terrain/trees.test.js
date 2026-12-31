// The measured trees (trees.js): which of them a camera gets, how they come in,
// how the renderer draws them, and when the page asks.
import { afterEach, describe, expect, it, vi } from "vitest";
import { count, createForest, join, CROWNS, crownOf, FOREST, instances, KEEP_TILES, KINDS, loose, MAKE, MAX_ABOVE_KM, REACH_KM, STRIDE, THIN_ABOVE_KM, tight, TILE_KM, treeSource } from "../../../blog/public/js/terrain/trees.js";
import { FADE_PX, LAND_SIZE, TREE_KM } from "../../../blog/public/js/terrain/shaders.js";
import { SOUTH, UNIT_KM, WEST } from "../../../blog/public/js/terrain/format.js";
import { compose, start } from "../../../blog/public/js/terrain/world.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { meshOf } from "../../../blog/public/js/terrain/mesh.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { build, MARKUP } from "./harness.js";
import { mockGL, called } from "./mockgl.js";
import { bin, trn } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const FILE = bin("forest.bin");
const read = async (a, b) => FILE.slice(a, b);
const flat = () => 1000;
// an eye 0.5 km over level ground west of Bend, looking south and a little down
const cam = (o = {}, size = { w: 1440, h: 900 }) => compose({ eye: [19, 1, 1.5], look: [21, -12, 1], fov: 40, center: true, ...o }, size, {});
const pick = (f, c, o = {}) => f.pick(c, o.ground ?? 1, o.tier ?? 3, o.h ?? 900, o.now ?? 1000, o.all ?? true);
const wait = () => new Promise((r) => setTimeout(r, 0));
// looks until every piece of the file that the view wants is in
async function full(f, c, o) {
  await f.open;
  let got = pick(f, c, o);
  for (let i = 0; i < 200 && got.asked; i++) {
    while (!f.idle()) await wait();
    got = pick(f, c, o);
  }
  expect(got.asked).toBe(0);
  return got;
}
const view = (t, i) => {
  const v = new DataView(t.data.buffer, t.data.byteOffset + i * STRIDE);
  return { x: v.getFloat32(0, true), y: v.getFloat32(4, true), n: -v.getFloat32(8, true), rank: v.getUint8(12), tall: v.getUint8(13) / 5, half: v.getUint8(14) / 400, spire: v.getUint8(15) / 255 };
};
const all = (t) => Array.from({ length: t.n }, (_, i) => view(t, i));

describe("one tree", () => {
  // level, x, y (units), height, kind, crown class, cover class
  const list = Uint16Array.of(0, 100, 200, 12, 0, 1, 0, 4, 900, 80, 31, 2, 3, 7, 2, 500, 500, 5, 1, 0, 3);
  it("stands where it was measured, on the ground there, as tall and as wide as measured", () => {
    const t = instances(list, (x, n) => 1000 + 10 * n);
    expect(t.n).toBe(3);
    const got = all(t);
    // the coarse levels first
    expect(got.map((g) => g.tall)).toEqual([31, 5, 12]);
    expect(got.every((g, i) => !i || g.rank >= got[i - 1].rank)).toBe(true);
    const a = got[2];
    expect(a.x).toBeCloseTo(WEST + 100.5 * UNIT_KM, 4);
    expect(a.n).toBeCloseTo(SOUTH + 200.5 * UNIT_KM, 4);
    expect(a.y).toBeCloseTo(1 + a.n / 100, 4);
    expect(Math.abs(a.half * 12 * 2 - crownOf(12) * CROWNS[1])).toBeLessThan(0.07);
    expect(got.map((g) => Math.abs(g.spire - [KINDS[2], KINDS[1], KINDS[0]][got.indexOf(g)].spire) < 0.07)).toEqual([true, true, true]);
    // and off the map it stands at sea level rather than nowhere
    expect(view(instances(list, () => null), 0).y).toBe(0);
  });
  it("is counted by its rank", () => {
    const n = 100, tile = { n, rank: Uint8Array.from({ length: n }, (_, i) => 2 * i) };
    expect([0, 40 / 255, 100 / 255, 1].map((k) => count(tile, k))).toEqual([0, 20, 50, 100]);
  });
  it("is drawn by one WebGL2 program", () => {
    const { vs, fs } = treeSource();
    expect(vs.startsWith("#version 300 es")).toBe(true);
    expect(vs).toContain("attribute vec4 aTree");
    expect(fs).toContain("vec3 shine(");
  });
});

describe("what a tile keeps of its trees", () => {
  it("gives every number back, the largest too", () => {
    const list = [4, 20479, 14079, 63, 2, 3, 7, 0, 0, 1, 3, 0, 0, 0, 2, 65535, 9, 40, 1, 2, 5];
    const raw = [Uint16Array.from(tight(list, 0)), new Uint16Array(0), Uint16Array.from([...tight(list, 7), ...tight(list, 14)])];
    expect(Array.from(loose(raw))).toEqual(list);
  });
});

describe("the trees a camera gets", () => {
  it("run from the first ground in the picture to where they are too small to see, thinner with distance", async () => {
    const { list, total, pxKm, stand, pending } = await full(createForest(read, flat), cam());
    expect([pending, stand]).toEqual([0, 1]);
    expect(list.length).toBeGreaterThan(20);
    const reach = Math.min(REACH_KM, (TREE_KM * pxKm) / FADE_PX[0]);
    expect(list.at(-1).near).toBeLessThan(reach + TILE_KM);
    expect(list.at(-1).keep).toBeLessThan(list[0].keep);
    for (let i = 1; i < list.length; i++) expect(list[i].near).toBeGreaterThan(list[i - 1].near - 0.7);
    expect(total).toBe(list.reduce((n, t) => n + t.count, 0));
    expect(total).toBeGreaterThan(5000);
    // a tree that stands for a cell knows how large the cell is; nearer ones for less
    expect(list.at(-1).wide).toBeGreaterThan(list[0].wide);
  });
  it("are never more than the tier may draw, and fewer on a lower one", async () => {
    const f = createForest(read, flat);
    const near = cam({ eye: [19, -1, 1.12], look: [20, -9, 1] });
    const high = (await full(f, near)).total, mid = (await full(f, near, { tier: 2 })).total;
    expect(high).toBeLessThanOrEqual(FOREST[3].max);
    expect(mid).toBeLessThanOrEqual(FOREST[2].max);
    expect(mid).toBeLessThan(high);
  });
  it("only ever get more company as the eye comes closer: none moves or goes", async () => {
    const f = createForest(read, flat);
    const at = (t) => new Set(all(t.tile).slice(0, t.count).map((g) => g.x + "," + g.n));
    const far = new Map((await full(f, cam({ eye: [19, 5, 2] }))).list.map((t) => [t.tile.ti + "," + t.tile.tj, at(t)]));
    let same = 0;
    for (const t of (await full(f, cam())).list) {
      const was = far.get(t.tile.ti + "," + t.tile.tj);
      if (!was) continue;
      const now = at(t);
      for (const k of was) expect(now.has(k)).toBe(true);
      same += was.size;
    }
    expect(same).toBeGreaterThan(500);
  });
  it("skip tiles hidden behind nearer ground", async () => {
    const ridge = (x, n) => (n > -6 && n < -3 ? 1500 : 1000);
    const far = (g) => g.list.filter((t) => (t.tile.tj + 1) * TILE_KM < -7.5).length;
    // all but a tile or two that a gap between two bearings lets through
    expect(far(await full(createForest(read, flat), cam()))).toBeGreaterThan(60);
    expect(far(await full(createForest(read, ridge), cam()))).toBeLessThan(4);
  });
  it("are none on the lowest tier, high up, underground, or past the map", async () => {
    const f = createForest(read, flat);
    await f.open;
    const none = { list: [], pending: 0, total: 0, homes: 0, asked: 0, stand: 0 };
    expect(pick(f, cam(), { tier: 1 })).toEqual(none);
    expect(pick(f, cam({ eye: [19, 1, 1.1 + MAX_ABOVE_KM] }))).toEqual(none);
    expect(pick(f, cam(), { ground: 2 })).toEqual(none);
    expect(pick(createForest(read, () => null), cam()).list).toEqual([]);
    // the map's edge runs through a tile: the ground beside it counts as level
    const edge = createForest(read, (x) => (x > 20.3 ? null : 1000));
    expect((await full(edge, cam())).list.length).toBeGreaterThan(3);
    // north of the trees' own map there is nothing to ask for
    expect((await full(createForest(read, flat), cam({ eye: [0, 40, 1.5], look: [0, 60, 1] }))).total).toBe(0);
  });
});

describe("the forest over time", () => {
  it("comes in a few pieces at a time, and later levels grow in", async () => {
    let on = 0, most = 0;
    const slow = async (a, b) => { most = Math.max(most, ++on); await wait(); on--; return read(a, b); };
    const arrived = vi.fn();
    const f = createForest(slow, flat, arrived);
    const c = cam();
    expect(pick(f, c).total).toBe(0); // the header is not in yet
    await f.open;
    let now = 0, grew = 0, got;
    for (let i = 0; i < 600; i++) {
      got = pick(f, c, { all: false, now: (now += 16) });
      grew += got.pending > 0;
      if (!got.asked && !got.pending) break;
      await wait();
    }
    expect([got.asked, got.pending]).toEqual([0, 0]);
    expect(most).toBeLessThanOrEqual(FOREST[3].ask);
    expect(grew).toBeGreaterThan(10);
    expect(arrived.mock.calls.length).toBeGreaterThan(3);
    expect(got.total).toBe((await full(createForest(read, flat), c)).total);
  });
  it("stand on new ground as they are: nothing is made, handed back or sent again", async () => {
    const f = createForest(read, flat), c = cam();
    const was = await full(f, c);
    was.list.forEach((x) => { x.tile.gpu = {}; });
    f.reground();
    const got = pick(f, c, { all: false, now: 1016 });
    expect([got.gone.length, got.pending, got.total]).toEqual([0, 0, was.total]);
    expect(got.list.every((x) => x.tile.gpu)).toBe(true);
  });
  it("are made ready a few thousand a frame when their levels come in, and keep what they show until then", async () => {
    const f = createForest(read, flat), c = cam();
    await f.open;
    let frames = 0, most = 0, got;
    do {
      got = pick(f, c, { all: false, now: 1000 + 16 * ++frames });
      most = Math.max(most, got.pending);
      while (!f.idle()) await wait();
    } while ((got.pending || got.asked) && frames < 600);
    expect(most).toBeGreaterThan(0);
    expect(got.total).toBe((await full(createForest(read, flat), c)).total);
    expect(MAKE).toBe(6000);
  });
  it.each([["drawn every frame", true], ["drawn once", false]])("add each level that comes in behind what a tile has, and end as a whole remake would (%s)", async (_, draws) => {
    const f = createForest(read, flat), c = cam();
    await f.open;
    let got, frames = 0, added = 0, made = 0;
    do {
      got = pick(f, c, { all: false, now: 1000 + 16 * ++frames });
      // what gl.js drawTrees does with a tile in the list
      for (const { tile: t } of got.list) {
        if (t.data) {
          t.gpu = { bytes: t.data };
          t.data = null;
          made++;
        } else if (t.add && draws) {
          t.gpu = { bytes: join(t.gpu.bytes, t.add) };
          t.add = null;
          added++;
        }
      }
      expect(got.gone).toEqual([]);
      while (!f.idle()) await wait();
    } while ((got.pending || got.asked) && frames < 600);
    expect(made).toBeGreaterThan(0);
    if (draws) expect(added).toBeGreaterThan(0);
    for (const { tile: t } of got.list) {
      const whole = instances(loose(t.raw), flat);
      expect([t.n, t.part]).toEqual([whole.n, t.raw.length]);
      expect(t.rank).toEqual(whole.rank);
      expect(t.add ? join(t.gpu.bytes, t.add) : t.gpu.bytes).toEqual(whole.data);
    }
  });
  it("answers a still view from the last frame, and works again when anything changes", async () => {
    const height = vi.fn(flat);
    const f = createForest(read, height);
    const c = cam();
    await full(f, c);
    pick(f, c);
    const n = height.mock.calls.length;
    expect(pick(f, c).gone).toEqual([]);
    expect(height.mock.calls.length).toBe(n);
    pick(f, cam({ eye: [19.01, 1, 1.5] }));
    expect(height.mock.calls.length).toBeGreaterThan(n);
  });
  it("leave their height on new ground to the shader, which reads the finest grid loaded", async () => {
    let base = 1000;
    const f = createForest(read, () => base);
    const was = await full(f, cam());
    was.list.forEach((x) => { x.tile.gpu = {}; });
    base = 1010;
    f.reground();
    const now = pick(f, cam());
    expect(now.gone).toEqual([]);
    expect(now.list.every((x) => Math.abs(x.tile.lo - 1) < 1e-9)).toBe(true);
    // a little nearer to the eye, so a few more or fewer of them count
    expect(Math.abs(now.total / was.total - 1)).toBeLessThan(0.01);
    const { vs } = treeSource();
    expect(vs).toContain("float h = ground(xn);");
    expect(vs).toContain("uHasFine > 0.5 && inF(xn, 1.0) ? hF(xn) : uHasCore > 0.5 && inC(xn, 1.0) ? hC(xn) : hW(xn)");
    expect(vs).not.toMatch(/aAt\.y \*/);
  });
  it("lives with pieces that do not come, showing the levels it has", async () => {
    let n = 0;
    const f = createForest((a, b) => (n++ > 6 ? Promise.reject(new Error("offline")) : read(a, b)), flat);
    const got = await full(f, cam());
    expect(f.failed()).toBeGreaterThan(0);
    expect(got.total).toBeGreaterThan(0);
  });
  it("hands back the tiles it lets go of, and all of them when asked", async () => {
    const f = createForest(read, flat);
    let gone = 0;
    // one after the other over the whole map
    for (let i = 0; i < 16 && !gone; i++) {
      const x = (i % 4) * 14 - 10, n = 14 - 8 * Math.floor(i / 4);
      const got = await full(f, cam({ eye: [x, n, 1.5], look: [x, -30, 1], fov: 110 }));
      got.list.forEach((x) => { x.tile.gpu ??= {}; });
      gone += got.gone.length;
      expect(got.gone.every((t) => t.gpu)).toBe(true);
      got.gone.forEach((t) => { t.gpu = null; });
    }
    expect(gone).toBeGreaterThan(0);
    const left = f.clear();
    expect(left.filter((t) => t.gpu).length).toBeGreaterThan(KEEP_TILES / 2);
    expect(f.clear().every((t) => !t.gpu && !t.homes)).toBe(true);
  });
});

describe("a town in the forest", () => {
  // a stand-in for createTown: five buildings on every tile
  const homes = (o = {}) => vi.fn((ti, tj, keep, height, was) => ({ homes: was && was.have ? was : { n: 5, have: 3, data: new Uint8Array(5 * 20), rank: new Uint8Array(5) }, asked: false, ...o }));
  it("keeps the buildings of a tile, and builds them again on new ground", async () => {
    const f = createForest(read, flat), houses = homes();
    await full(f, cam());
    f.setTown({ houses });
    const got = pick(f, cam());
    expect(got.homes).toBeGreaterThan(20);
    expect(got.list.every((t) => t.tile.homes)).toBe(true);
    const first = got.list[0].tile.homes;
    first.gpu = {};
    pick(f, cam({ eye: [19.02, 1, 1.5] }));
    expect(got.list[0].tile.homes).toBe(first);
    f.reground();
    const again = pick(f, cam());
    expect(again.gone).toContainEqual({ homes: first });
  });
  it("builds the buildings again once their tiles were let go of", async () => {
    const f = createForest(read, flat);
    await full(f, cam());
    f.setTown({ houses: homes() });
    const first = pick(f, cam()).list[0].tile.homes;
    expect(first.have).toBe(3);
    f.clear();
    expect(first.have).toBe(0);
  });
  it("stays in sight from higher up, where the trees thin out and stop", async () => {
    const f = createForest(read, flat);
    f.setTown({ houses: homes() });
    const from = (up) => full(f, cam({ eye: [19, 1, 1 + up], look: [20, -7, 1] }));
    const low = await from(THIN_ABOVE_KM), mid = await from((THIN_ABOVE_KM + MAX_ABOVE_KM) / 2), high = await from(MAX_ABOVE_KM + 0.1);
    expect(mid.total).toBeLessThan(0.8 * low.total);
    expect(mid.total).toBeGreaterThan(0);
    expect([low.stand, high.stand, high.total]).toEqual([1, 0, 0]);
    expect(mid.stand).toBeCloseTo(0.5, 1);
    expect(high.homes).toBeGreaterThan(0.5 * mid.homes);
  });
  it("is drawn beyond the last tree on a small screen, where a tree is less than a pixel", async () => {
    const f = createForest(read, flat);
    f.setTown({ houses: homes() });
    const c = cam();
    let got;
    for (let i = 0; i < 100; i++) {
      got = pick(f, c, { h: 160 });
      if (!got.asked) break;
      do await wait(); while (!f.idle());
    }
    const last = (l) => Math.max(...l.map((t) => t.near));
    expect(last(got.list.filter((t) => t.count))).toBeLessThan(last(got.list) - 1);
  });
  it("stands without a forest too, and says when more is on its way", async () => {
    const f = createForest(null, flat);
    f.setTown({ houses: homes({ asked: true }) });
    const got = pick(f, cam());
    expect(got.total).toBe(0);
    expect(got.homes).toBeGreaterThan(20);
    expect(got.asked).toBeGreaterThan(3);
    expect(got.list.some((t) => t.whole) && got.list.some((t) => !t.whole)).toBe(true);
    // a tile without buildings is not drawn
    const none = createForest(null, flat);
    none.setTown({ houses: () => ({ homes: null, asked: false }) });
    expect(pick(none, cam()).list).toEqual([]);
  });
});

describe("drawing the trees", () => {
  const grid = () => decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
  const land = { img: { width: 2, height: 2 }, season: [1, 1, 1] };
  const tile = () => ({ n: 9, data: new Uint8Array(9 * STRIDE) });
  const set = (o = {}) => ({ list: [{ tile: tile(), count: 7, keep: 1, wide: 0, near: 0.5 }, { tile: tile(), count: 5, keep: 0.4, wide: 0.05, near: 30 }], gone: [], pxKm: 2000, ...o });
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
  it("frees the buffer of a tile filled again or let go", () => {
    const { gl, r } = setup();
    const f = frame();
    r.draw(f, resolve(1));
    const [a, b] = f.trees.list.map((t) => t.tile);
    gl.calls.length = 0;
    r.draw(frame({ trees: set({ list: [{ tile: tile(), count: 3, keep: 1, wide: 0, near: 1 }], gone: [{ gpu: a.gpu }, b] }) }), resolve(1));
    expect(called(gl, "deleteBuffer").map((c) => c[1])).toHaveLength(2);
    expect(b.gpu).toBeNull();
  });
  it("stand on the fine heights once they are in, and on the coarser grids without them", () => {
    const { gl, r } = setup();
    const fineOn = () => u(gl, "uHasFine");
    r.draw(frame(), resolve(1));
    expect(fineOn()).toEqual([0, 0]);
    const t = grid();
    // a fine mesh without heights: the trees keep to the grids they have
    r.setFine(meshOf(t));
    gl.calls.length = 0;
    r.draw(frame(), resolve(1));
    expect(fineOn()).toEqual([0, 0]);
    r.setFine(meshOf(t), t);
    const up = called(gl, "texImage2D").at(-1);
    expect([up[3], up[4], up[5], up[7], up[9].length]).toEqual(["RG8", t.w, t.h, "RG", t.w * t.h * 2]);
    gl.calls.length = 0;
    r.draw(frame(), resolve(1));
    expect(fineOn()).toEqual([1, 1]);
    expect(called(gl, "uniform1i").filter((c) => c[1] && c[1].name === "uF").map((c) => c[2])).toEqual([12, 12]);
    // new heights free the old ones; none takes them away
    gl.calls.length = 0;
    r.setFine(meshOf(t), t);
    r.setFine(null);
    expect(called(gl, "deleteTexture")).toHaveLength(2);
    gl.calls.length = 0;
    r.draw(frame(), resolve(1));
    expect(fineOn()).toEqual([0, 0]);
  });
  it("grows a tile's buffer on the graphics card for levels that came in, and sends only them", () => {
    const { gl, r } = setup();
    const f = frame();
    r.draw(f, resolve(1));
    const t = f.trees.list[0].tile, was = t.gpu;
    t.n = 12;
    t.add = new Uint8Array(3 * STRIDE);
    gl.calls.length = 0;
    r.draw(f, resolve(1));
    expect(called(gl, "bufferData").map((c) => c[2])).toEqual([12 * STRIDE]);
    expect(called(gl, "copyBufferSubData").map((c) => c.slice(1))).toEqual([["COPY_READ_BUFFER", "ARRAY_BUFFER", 0, 0, 9 * STRIDE]]);
    expect(called(gl, "bufferSubData").map((c) => [c[2], c[3].length])).toEqual([[9 * STRIDE, 3 * STRIDE]]);
    expect(called(gl, "deleteBuffer").map((c) => c[1])).toEqual([was]);
    expect([t.add, t.gpu === was]).toEqual([null, false]);
    gl.calls.length = 0;
    r.draw(f, resolve(1));
    expect(called(gl, "bufferData").length + called(gl, "bufferSubData").length).toBe(0);
  });
  it("casts no shadows without direct light", () => {
    const { gl, r } = setup();
    r.draw(frame(), { ...resolve(1), sunK: 0 });
    expect(drawn(gl)).toEqual([7, 5]);
  });
  it("draws none without tiles or before the ground's colour is in", () => {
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
      .replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-land-src="/t/ground.webp" data-world-forest="/t/forest.bin"');
    const ground = () => Promise.resolve({ blob: async () => ({}) });
    const t = build({ html, store: { "terrain-quality": quality, "terrain-freeze": JSON.stringify({ y: 1, animate: true }) }, fetchOver: { "/t/ground.webp": ground, "/t/core.bin": () => Promise.resolve({ arrayBuffer: async () => bin("terrain-core.bin") }), "/t/forest.bin": o.forest ?? (() => Promise.resolve({ status: 200, arrayBuffer: async () => bin("forest.bin") })) } });
    t.win.createImageBitmap = async () => ({ width: LAND_SIZE[0], height: LAND_SIZE[1], close() {} });
    const w = await start(t.root, t.win);
    t.frame(700);
    // a pinned page draws when asked: the probe frames, then some with the trees
    const draw = async (n) => { for (let i = 0; i < n; i++) { t.fire("scroll"); t.run(1); await t.settle(); } };
    await draw(12);
    for (let i = 0; i < 4; i++) await t.settle();
    await draw(30);
    return { ...t, w, draw, trees: () => t.root.dataset.worldTreeCount };
  };
  it("draws them above the lowest tier only, and not when switched off", async () => {
    expect(Number((await boot("high")).trees())).toBeGreaterThan(1000);
    expect((await boot("low")).trees()).toBeUndefined();
    expect((await boot("high", { off: true })).trees()).toBe("0");
  });
  it("asks for pieces of the file, each once, and lives without it", async () => {
    const t = await boot("high");
    const asked = t.requests.filter((r) => r[0] === "/t/forest.bin").map((r) => r[1].headers.Range);
    // the double sends the whole file at the first request: nothing more is needed
    expect(asked).toEqual(["bytes=0-4095"]);
    for (const forest of [() => Promise.reject(new Error("offline")), () => Promise.resolve({ ok: false, status: 404 })]) {
      const bad = await boot("high", { forest });
      expect(bad.root.dataset.world).toBe("live");
      expect(bad.trees()).toBe("0");
    }
  });
  it("takes a piece from where the server says it starts", async () => {
    const forest = () => Promise.resolve({ status: 206, arrayBuffer: async () => bin("forest.bin").slice(0, 4096) });
    const t = await boot("high", { forest });
    expect(t.requests.filter((r) => r[0] === "/t/forest.bin").length).toBeGreaterThan(1);
  });
  it("does not keep a page busy that dropped to the lowest tier while the trees grow in", async () => {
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
    expect(t.calls("drawArraysInstanced").length).toBeGreaterThan(10);
    const before = t.calls("deleteBuffer").length;
    t.doc.querySelector("canvas").dispatchEvent(new window.Event("webglcontextlost"));
    expect(t.root.dataset.world).toBe("static");
    expect(t.calls("deleteBuffer").length).toBeGreaterThan(before + 10);
  });
});

describe("the shapes of the mixed conifer", () => {
  // the shader's own line, run as JS: how much of a spire and of a pine a tree is
  const line = /float (cone = [^\n]*pine = [^\n]*;)/.exec(treeSource().fs)[1];
  const shape = new Function("smoothstep", "fract", "vTree", "seed", `const ${line} return { cone, pine };`);
  const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const of = (spire) => Array.from({ length: 1000 }, (_, i) => shape(smoothstep, (v) => v - Math.floor(v), { x: spire }, (i + 0.5) / 1000));
  it("are spires (fir, hemlock) and round-topped lodgepole, about a third each, the rest between", () => {
    const got = of(KINDS[2].spire);
    const share = (f) => got.filter(f).length / got.length;
    expect(share((s) => s.cone > 0.95)).toBeGreaterThan(0.25);
    expect(share((s) => s.cone > 0.95)).toBeLessThan(0.45);
    expect(share((s) => s.cone < 0.05 && s.pine > 0.95)).toBeGreaterThan(0.25);
    expect(share((s) => s.cone < 0.05 && s.pine > 0.95)).toBeLessThan(0.45);
  });
  it("draw the lodgepole narrower, so a crown covers about as much ground as a spire of its size", () => {
    const fs = treeSource().fs;
    expect(fs).toContain("w *= 1.0 - 0.3 * smoothstep(0.62, 0.95, vTree.x) * (1.0 - cone);");
    expect(fs.indexOf("w *= 1.0 - 0.3")).toBeGreaterThan(fs.indexOf("float w = (mix(mix(round_, egg, pine), spire, cone))"));
  });
  it("leave the ponderosa and the juniper as they were", () => {
    for (const s of of(KINDS[0].spire)) expect([s.cone, s.pine]).toEqual([0, 1]);
    for (const s of of(KINDS[1].spire)) expect(s.cone + s.pine).toBe(0);
  });
});
