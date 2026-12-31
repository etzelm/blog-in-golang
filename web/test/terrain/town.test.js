// The towns by day (town.js): the streets, the measured buildings, how the
// renderer draws both, and when the page asks for them.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as T from "../../../blog/public/js/terrain/town.js";
import { decodeLamps, lampPoints } from "../../../blog/public/js/terrain/lights.js";
import { LAND_SIZE } from "../../../blog/public/js/terrain/shaders.js";
import { TILE_KM } from "../../../blog/public/js/terrain/trees.js";
import { start } from "../../../blog/public/js/terrain/world.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { meshOf } from "../../../blog/public/js/terrain/mesh.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { build, MARKUP } from "./harness.js";
import { mockGL, called } from "./mockgl.js";
import { bin, trn } from "./data.js";

afterEach(() => vi.restoreAllMocks());

// runs a generator to its end, and keeps how many steps it took
const steps = { n: 0 };
const all = (it) => {
  let s = it.next();
  for (steps.n = 1; !s.done; s = it.next()) steps.n++;
  return s.value;
};
const cut = (roads) => all(T.cut(roads));

// one line of a road file: class, then points in 2 m steps
const zig = (n) => {
  let v = n < 0 ? -2 * n - 1 : 2 * n;
  const out = [];
  while (v > 127) {
    out.push((v & 127) | 128);
    v = Math.floor(v / 128);
  }
  return [...out, v];
};
const rds = (lines, o = {}) => {
  const body = [];
  let start = [0, 0], points = 0;
  for (const [cls, ...p] of lines) {
    body.push(cls, p.length);
    let at = start;
    p.forEach((q, i) => {
      body.push(...zig(q[0] - at[0]), ...zig(q[1] - at[1]));
      at = q;
      if (!i) start = q;
      points++;
    });
  }
  const b = new Uint8Array(12 + body.length);
  b.set([82, 68, 83, 49]);
  new DataView(b.buffer).setUint32(4, o.lines ?? lines.length, true);
  new DataView(b.buffer).setUint32(8, o.points ?? points, true);
  b.set(body, 12);
  return b;
};

describe("the road file", () => {
  it("reads lines in kilometres, each from the start of the one before", () => {
    const got = T.decodeRoads(rds([[0, [500, -500], [1500, -500]], [1, [510, -400], [510, -40000], [0, 0]]]).buffer);
    expect(got.map((r) => r.cls)).toEqual([T.HIGHWAY, T.STREET]);
    expect(Array.from(got[0].xy)).toEqual([1, -1, 3, -1]);
    expect(Array.from(got[1].xy).map((v) => +v.toFixed(3))).toEqual([1.02, -0.8, 1.02, -80, 0, 0]);
  });
  it("refuses anything else", () => {
    const ok = rds([[1, [1, 1], [2, 2]]]);
    const bad = (b) => expect(() => T.decodeRoads(b.buffer)).toThrow();
    bad(new Uint8Array(4));
    bad(new Uint8Array(40));
    bad(ok.slice(0, -1)); // cut short
    bad(Uint8Array.from([...ok, 0])); // more than it says
    bad(rds([[1, [1, 1], [2, 2]]], { points: 900 }));
    bad(rds([[1, [1, 1], [2, 2]]], { lines: 3 }));
    bad(rds([[1, [1, 1], [2, 2], [3, 3]]], { points: 2 }));
    bad(rds([[1, [1, 1], [2, 2]]], { points: 3 }));
    bad(rds([[7, [1, 1], [2, 2]]]));
    bad(rds([[1, [1, 1]]]));
    bad(rds([[1, [1, 1], [50001, 1]]])); // off the map
    bad(rds([[1, ...Array.from({ length: 200 }, (_, i) => [0, i % 2 ? 50000 : -50000])]])); // no map has so many roads
    expect(() => T.decodeRoads(undefined)).toThrow("not a buffer");
    bad(Uint8Array.from([...ok.slice(0, 14), 255, 255, 255, 255, 255, 255, 1])); // no end to a number
  });
  it("is cut into short pieces that lie on the ground, none off the map", () => {
    const P = cut(T.decodeRoads(rds([[0, [0, 0], [500, 0], [500, 0]]]).buffer));
    const n = P.length / T.PIECE;
    expect(n).toBe(Math.ceil(1 / T.PIECE_KM));
    const d = all(T.roadData(P, (x) => 1000 + x * 100));
    expect(d).toHaveLength(n * T.ROAD_FLOATS);
    for (let i = 0; i < n; i++) {
      const [ax, ay, az, bx, by, bz, half] = d.slice(i * T.ROAD_FLOATS);
      expect(bx - ax).toBeCloseTo(1 / n, 5);
      expect([az, bz].map((v) => v + 0)).toEqual([0, 0]);
      expect(half).toBeCloseTo(T.ROAD_KM[T.HIGHWAY] / 2, 6);
      expect([ay, by][0]).toBeCloseTo(1 + ax / 10, 5);
      expect(by).toBeCloseTo(1 + bx / 10, 5);
    }
    expect(all(T.roadData(P, (x) => (x > 0.5 ? null : 1000))).length / T.ROAD_FLOATS).toBe(4);
    expect(all(T.roadData(P, (x) => (x < 0.5 ? null : 1000))).length / T.ROAD_FLOATS).toBe(4);
  });
  it("is worked through in steps, so no frame waits for it", () => {
    const roads = T.decodeRoads(bin("roads.bin"));
    const P = cut(roads);
    expect(steps.n).toBeGreaterThan(20);
    all(T.roadData(P, () => 0));
    expect(steps.n).toBeGreaterThan(20);
  });
});

describe("the buildings", () => {
  const FILE = bin("homes.bin");
  const read = async (a, b) => FILE.slice(a, b);
  const head = T.decodeHomesHead(FILE.slice(0, T.HOMES_HEAD));
  const flat = () => 1000;
  // Bend's middle: every building of the tiles around it
  const at = (t, i) => {
    const v = new DataView(t.data.buffer, t.data.byteOffset + i * T.HOUSE_STRIDE), b = (k) => v.getUint8(12 + k);
    return { x: v.getFloat32(0, true), y: v.getFloat32(4, true), n: -v.getFloat32(8, true), long: b(0) / 2.5, deep: b(1) / 2.5, wall: b(2) / 4, rise: b(3) / 20, rank: b(6), roof: b(7) };
  };
  const wait = () => new Promise((r) => setTimeout(r, 0));
  async function tile(town, ti, tj, keep = 1, height = flat) {
    await town.open;
    let was = null;
    for (let i = 0; i < 50; i++) {
      const got = town.houses(ti, tj, keep, height, was);
      was = got.homes;
      if (!got.asked) return was;
      while (!town.idle()) await wait();
    }
    throw new Error("the buildings never came");
  }
  const BEND = [Math.floor(24.4 / TILE_KM), Math.floor(-1.3 / TILE_KM)];

  it("have a header that fits in the first request and accounts for every byte", () => {
    expect(head.size).toBe(FILE.byteLength);
    expect(() => T.decodeHomesHead(new ArrayBuffer(3))).toThrow("not a file of HOM1");
    expect(() => T.decodeHomesHead(bin("roads.bin"))).toThrow("not a file of HOM1");
    expect(() => T.decodeHomesHead(FILE.slice(0, 40))).toThrow("cut short");
  });
  it("lie inside their block with sizes that buildings have", () => {
    for (const [key, [a, b]] of [...head.at].slice(0, 60)) {
      const list = T.decodeHomes(new Uint8Array(FILE.slice(a, b)), head.start, Number(key[0]));
      expect(list.length).toBeGreaterThan(0);
      for (const h of list) {
        expect(h.x > 0 && h.x < 2048 && h.y > 0 && h.y < 2048).toBe(true);
        expect(h.deep).toBeLessThanOrEqual(h.long);
        expect(h.wall).toBeGreaterThanOrEqual(2);
        expect(h.roof).toBeLessThan(T.ROOFS.length);
      }
    }
  });
  it("refuse a block that counts more buildings than it holds", () => {
    expect(() => {
      for (let s = 1; s < 400; s++) T.decodeHomes(Uint8Array.from({ length: 3000 }, (_, i) => (i * i * 31 + s * 89 + (i >> 3) * 57) & 255), head.start, s % 3);
    }).toThrow("buildings: count");
  });
  it("stand in the middle of Bend: many, on the ground, the large ones first", async () => {
    const t = await tile(T.createTown(read, TILE_KM), ...BEND, 1, (x, n) => 1000 + n);
    expect(t.n).toBeGreaterThan(500);
    const got = Array.from({ length: t.n }, (_, i) => at(t, i));
    for (const g of got) {
      expect(Math.floor(g.x / TILE_KM)).toBe(BEND[0]);
      expect(Math.floor(g.n / TILE_KM)).toBe(BEND[1]);
      expect(g.y).toBeCloseTo((1000 + g.n) / 1000, 4);
    }
    expect(got.every((g, i) => !i || g.rank >= got[i - 1].rank)).toBe(true);
    const mean = (l) => l.reduce((s, g) => s + g.long * g.deep, 0) / l.length;
    expect(mean(got.filter((g) => g.rank < 85))).toBeGreaterThan(4 * mean(got.filter((g) => g.rank > 170)));
  });
  it("come class by class as the eye comes closer, and stay when nothing more is wanted", async () => {
    const town = T.createTown(read, TILE_KM);
    const large = await tile(town, ...BEND, 0.2), whole = await tile(town, ...BEND, 1);
    expect(large.have).toBe(1);
    expect(whole.have).toBe(3);
    expect(whole.n).toBeGreaterThan(large.n);
    expect(town.houses(...BEND, 0.5, flat, whole)).toEqual({ homes: whole, asked: false });
    expect([0.0001, 40, 1e4].map(T.houseKeep)).toEqual([0, expect.closeTo(0.0444, 3), 1]);
  });
  it("are asked for together, up to a limit, and only once the header is in", async () => {
    let most = 0, on = 0;
    const slow = async (a, b) => { most = Math.max(most, ++on); await wait(); on--; return read(a, b); };
    const arrived = vi.fn();
    const town = T.createTown(slow, TILE_KM, arrived);
    expect(town.houses(...BEND, 1, flat, null)).toEqual({ homes: null, asked: true });
    expect(town.houses(...BEND, 0, flat, null)).toEqual({ homes: null, asked: false });
    await town.open;
    for (let k = 0; k < 400; k++) town.houses(BEND[0] - 10 + (k % 20), BEND[1] - 10 + Math.floor(k / 20), 1, flat, null);
    expect(town.idle()).toBe(false);
    while (!town.idle()) await wait();
    expect(most).toBeGreaterThan(10);
    expect(most).toBeLessThanOrEqual(T.ROOM);
    expect(arrived.mock.calls.length).toBeGreaterThan(2);
  });
  it("are none off the map, where nobody built, or when their bytes do not come", async () => {
    const town = T.createTown(read, TILE_KM);
    expect((await tile(town, 200, 0)).n).toBe(0);
    expect((await tile(town, -200, 0)).n).toBe(0);
    expect((await tile(town, 0, 200)).n).toBe(0);
    expect((await tile(town, 0, -200)).n).toBe(0);
    let n = 0;
    const broken = T.createTown((a, b) => (n++ ? Promise.reject(new Error("offline")) : read(a, b)), TILE_KM);
    expect((await tile(broken, ...BEND)).n).toBe(0);
    // off the ground's own map a building stands at sea level rather than nowhere
    expect(at(await tile(T.createTown(read, TILE_KM), ...BEND, 1, () => null), 0).y).toBe(0);
  });
  it("include the three stacks of the Old Mill, bare metal and taller than anything near", async () => {
    const [x, n] = T.STACKS[0];
    const t = await tile(T.createTown(read, TILE_KM), Math.floor(x / TILE_KM), Math.floor(n / TILE_KM), 0.3);
    const got = Array.from({ length: t.n }, (_, i) => at(t, i)).filter((g) => g.roof === T.METAL);
    expect(got).toHaveLength(3);
    for (const g of got) {
      expect(g.wall).toBeGreaterThan(60);
      expect(g.rank).toBe(0);
    }
    expect(T.houseSource().vs).toContain("bool metal = roofing == 8;");
  });
});

describe("lights along the streets", () => {
  // one street 1 km long, running east at 0.1 km north
  const P = cut(T.decodeRoads(rds([[1, [0, 50], [500, 50]]]).buffer));
  const some = (n) => Array.from({ length: n }, (_, i) => [T.hash(i, 1, 1), T.hash(i, 2, 2)]);
  it("puts street lamps beside it at even steps, one to a post, and all the others at the houses", () => {
    const place = all(T.streetLights(P));
    const got = some(400).map(([a, b]) => place(0.5, 0.15, a, b));
    const post = ([, n]) => n > 0.1 && n < 0.106;
    const lamps = got.filter(post);
    expect(new Set(lamps.map(String)).size).toBe(lamps.length);
    // no more than fit on what is near
    expect(lamps.length).toBeGreaterThan(8);
    expect(lamps.length).toBeLessThan(1 / T.LAMP_STEP_KM + 2);
    expect(got.every(([x]) => x > 0.2 && x < 0.8)).toBe(true);
    const homes = got.filter((g) => !post(g));
    expect(homes.every(([, n]) => Math.abs(Math.abs(n - 0.1) - 0.018) < 1e-6)).toBe(true);
    const north = homes.filter(([, n]) => n > 0.1).length / homes.length;
    expect(Math.abs(north - 0.5)).toBeLessThan(0.1);
  });
  it("leaves a light where no street is near", () => {
    const place = all(T.streetLights(P));
    expect(place(0.5, 0.1 + T.LAMP_KM + 0.01, 0.5, 0.1)).toEqual([0.5, 0.1 + T.LAMP_KM + 0.01]);
    expect(place(9, 9, 0.5, 0.1)).toEqual([9, 9]);
  });
  it("keeps the light the satellite measured, place by place, on the real streets", () => {
    const g = decodeLamps(bin("lights.bin")), wide = decode(bin("terrain-wide.bin"));
    const roads = cut(T.decodeRoads(bin("roads.bin")));
    const before = lampPoints(g, () => 1000, wide.lon0, wide.lat0), after = lampPoints(g, () => 1000, wide.lon0, wide.lat0, 40, all(T.streetLights(roads)));
    expect(after.length).toBe(before.length);
    let moved = 0;
    for (let i = 0; i < before.length; i += 5) {
      const d = Math.hypot(after[i] - before[i], after[i + 2] - before[i + 2]);
      expect(d).toBeLessThan(0.35);
      expect(after[i + 3]).toBe(before[i + 3]);
      moved += d > 1e-6;
    }
    // most lights are in Bend and Redmond; the streets of the other towns are not in the file
    expect(moved / (before.length / 5)).toBeGreaterThan(0.5);
  });
});

describe("drawing the town", () => {
  const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 3, 0], exag: 1.25, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, roads: true, ...o });
  const setup = () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    const t = decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
    r.setGrid("wide", t, meshOf(t), 1.25);
    return { gl, r };
  };
  const drawn = (gl) => called(gl, "drawArraysInstanced").map((c) => [c[1], c[3], c[4]]);
  const u = (gl, name) => called(gl, "uniform1f").filter((c) => c[1] && c[1].name === name).map((c) => c[2]);

  it("draws one strip a road piece, compiles once, and none when dropped or not asked", () => {
    const { gl, r } = setup();
    r.setRoads(null);
    r.setRoads(new Float32Array(0));
    r.draw(frame(), resolve(1));
    expect(drawn(gl)).toEqual([]);
    r.setRoads(new Float32Array(3 * T.ROAD_FLOATS));
    r.draw(frame(), resolve(1));
    // what was set per instance is per vertex again for the passes that follow
    expect(called(gl, "vertexAttribDivisor").map((c) => c[2])).toEqual([1, 1, 1, 0, 0, 0]);
    const linked = called(gl, "linkProgram").length, freed = called(gl, "deleteBuffer").length;
    r.setRoads(new Float32Array(2 * T.ROAD_FLOATS));
    r.draw(frame(), { ...resolve(1), lin: 1 });
    expect(drawn(gl)).toEqual([["TRIANGLE_STRIP", 4, 3], ["TRIANGLE_STRIP", 4, 2]]);
    expect(called(gl, "linkProgram")).toHaveLength(linked);
    expect(called(gl, "deleteBuffer")).toHaveLength(freed + 1);
    r.draw(frame({ roads: false }), resolve(1));
    r.setRoads(null);
    r.draw(frame(), resolve(1));
    expect(drawn(gl)).toHaveLength(2);
    r.dispose();
  });
  it("draws the houses of each tile, whole when near, two faces when far", () => {
    const { gl, r } = setup();
    r.setLand({ img: { width: 1, height: 1 }, season: [1, 1, 1] });
    const tile = (n) => ({ n: 0, data: new Uint8Array(0), homes: { n, data: new Uint8Array(n * T.HOUSE_STRIDE) } });
    const a = tile(5), b = tile(7), c = tile(1);
    const of = (t, homes, whole) => ({ tile: t, count: 0, keep: 1, wide: 0, near: 0, homes, homesKeep: 1, whole });
    const trees = { list: [of(a, 5, true), of(b, 4, false), of(c, 0, false)], gone: [], pxKm: 900, homes: 9 };
    r.draw(frame({ trees }), resolve(1));
    expect(drawn(gl)).toEqual([["TRIANGLES", T.HOUSE_VERTS.length / 4, 5], ["TRIANGLES", T.HOUSE_FAR, 4]]);
    expect(u(gl, "uRoofSnow")).toEqual([0]);
    const linked = called(gl, "linkProgram").length, buffers = called(gl, "createBuffer").length;
    r.draw(frame({ trees, roofSnow: 0.5 }), resolve(1));
    expect(u(gl, "uRoofSnow")).toEqual([0, 0.5]);
    expect(called(gl, "linkProgram")).toHaveLength(linked);
    expect(called(gl, "createBuffer")).toHaveLength(buffers);
    // a tile that goes frees its houses; one with none has nothing to free
    const freed = called(gl, "deleteBuffer").length;
    r.dropTiles([a, c, { homes: null }, { homes: b.homes }]);
    expect(called(gl, "deleteBuffer")).toHaveLength(freed + 2);
    expect([a.homes.gpu, b.homes.gpu]).toEqual([null, null]);
    r.dispose();
  });
  it("puts every face of a house in the vertices, the two seen from afar first", () => {
    const faces = Array.from({ length: T.HOUSE_VERTS.length / 4 }, (_, i) => T.HOUSE_VERTS[i * 4 + 3]);
    expect([...new Set(faces)]).toEqual([0, 1, 2, 3]);
    expect(Math.max(...faces.slice(0, T.HOUSE_FAR))).toBe(1);
    expect(T.houseSource().vs).toContain("aPart.w == 1.0 || aPart.w == 3.0");
    // a road thinner than a pixel is fainter by as much
    expect(T.roadSource().vs).toContain("vShare = min(1.0, half_ / 0.5);");
  });
});

describe("the town in the world", () => {
  const file = (name) => () => Promise.resolve({ arrayBuffer: async () => bin(name) });
  const boot = async (quality, { off, roads = file("roads.bin"), core = file("terrain-core.bin"), homes = file("homes.bin"), attr = "", before } = {}) => {
    const html = MARKUP.replace('data-world-peaks="/t/peaks.json"', `data-world-peaks="/t/peaks.json" data-world-land-src="/t/ground.webp" ${off ? attr : 'data-world-roads="/t/roads.bin" data-world-homes="/t/homes.bin" ' + attr}`);
    const t = build({ html, store: { "terrain-quality": quality }, fetchOver: { "/t/ground.webp": () => Promise.resolve({ blob: async () => ({}) }), "/t/homes.bin": homes, "/t/roads.bin": roads, "/t/core.bin": core } });
    t.win.createImageBitmap = async () => ({ width: LAND_SIZE[0], height: LAND_SIZE[1] });
    if (before) before(t);
    const w = await start(t.root, t.win);
    t.frame(700);
    t.run(9);
    // the streets are worked out in steps, one a timer
    t.wait = async (n = 60) => { for (let i = 0; i < n; i++) await t.settle(); };
    t.asked = (name) => t.requests.filter((r) => r[0].includes(name)).length;
    await t.wait();
    t.fire("scroll");
    t.run(3);
    return { ...t, st: w.state };
  };
  it("has streets above the lowest tier only, asked for once", async () => {
    const low = await boot("low");
    expect(low.root.dataset.worldStreets).toBeUndefined();
    expect(low.asked("roads.bin")).toBe(0);
    low.st.setTier(2, "test", false);
    await low.wait();
    const n = low.root.dataset.worldStreets;
    expect(Number(n)).toBeGreaterThan(20_000);
    low.st.setTier(1, "test", false);
    low.st.setTier(2, "test", false);
    await low.wait(5);
    expect(low.root.dataset.worldStreets).toBe(n);
    expect(low.asked("roads.bin")).toBe(1);
  });
  it("gives the page room between steps when they take long", async () => {
    let send;
    const t = await boot("high", { roads: () => new Promise((ok) => { send = () => ok({ arrayBuffer: async () => bin("roads.bin") }); }) });
    let now = 1e6, timers = 0;
    t.win.performance.now = () => (now += 3);
    const later = t.win.setTimeout;
    t.win.setTimeout = (f, ms) => { timers++; return later(f, ms); };
    send();
    await t.wait();
    expect(t.root.dataset.worldStreets).toMatch(/^\d{5}$/);
    // two or so of the hundred steps to a pause
    expect(timers).toBeGreaterThan(20);
    expect(timers).toBeLessThan(90);
  });
  it("counts the houses it draws", async () => {
    const t = await boot("high");
    const drawn = () => t.calls("drawArraysInstanced").filter((c) => c[1] === t.gl.TRIANGLES || c[1] === "TRIANGLES").map((c) => c[4]);
    for (let i = 0; i < 60; i++) { t.fire("scroll"); t.run(1); await t.settle(); }
    const n = Number(t.root.dataset.worldHouses);
    expect(n).toBeGreaterThan(100);
    const all = drawn();
    let sum = 0;
    while (sum < n) sum += all.pop();
    expect(sum).toBe(n);
  });
  it("lays the streets on each finer ground, but not twice on the same", async () => {
    let land;
    const t = await boot("high", { core: () => new Promise((ok) => { land = () => ok({ arrayBuffer: async () => bin("terrain-core.bin") }); }) });
    const lays = () => t.calls("bufferData").filter((c) => c[2] && c[2].length === Number(t.root.dataset.worldStreets) * T.ROAD_FLOATS).length;
    expect(lays()).toBe(1);
    t.st.setTier(2, "test", false);
    await t.wait(5);
    expect(lays()).toBe(1);
    land();
    for (let i = 0; i < 20 && lays() < 2; i++) await t.wait();
    expect(lays()).toBe(2);
  });
  it("ends in the still when the GPU runs out of memory on the streets", async () => {
    let send;
    const t = await boot("high", { roads: () => new Promise((ok) => { send = () => ok({ arrayBuffer: async () => bin("roads.bin") }); }) });
    expect(t.st.lost).toBeFalsy();
    t.gl.getError = vi.fn().mockReturnValueOnce("OUT_OF_MEMORY").mockReturnValue("NO_ERROR");
    send();
    await t.wait();
    expect(t.root.dataset.worldReason).toBe("gpu-oom");
  });
  it("carries on without streets when their program does not compile", async () => {
    let failed = 0;
    const t = await boot("high", { before: ({ gl }) => {
      const param = gl.getProgramParameter;
      gl.getProgramParameter = (p, k) => (k === "LINK_STATUS" && p.shaders.some((x) => /float aHalf/.test(x.src)) ? (failed++, false) : param(p, k));
    } });
    await t.wait();
    expect(t.asked("roads.bin")).toBe(1);
    expect(failed).toBeGreaterThan(0);
    expect(t.root.dataset.worldStreets).toBeUndefined();
    expect(t.st.lost).toBeFalsy();
  });
  it("gives up quietly when the scene stops while they are on the way or being laid", async () => {
    let send;
    const late = await boot("high", { roads: () => new Promise((ok) => { send = () => ok({ arrayBuffer: async () => bin("roads.bin") }); }) });
    late.st.lost = true;
    send();
    await late.wait();
    expect(late.root.dataset.worldStreets).toBeUndefined();
    const mid = await boot("high", { roads: () => new Promise((ok) => { send = () => ok({ arrayBuffer: async () => bin("roads.bin") }); }) });
    let roads = null;
    Object.defineProperty(mid.st, "roads", { get: () => roads, set: (v) => { roads = v; mid.st.lost = true; } });
    send();
    await mid.wait();
    expect(roads).not.toBeNull();
    expect(mid.root.dataset.worldStreets).toBeUndefined();
  });
  it("has its streets when the file of buildings does not come", async () => {
    const t = await boot("high", { homes: () => Promise.reject(new Error("offline")) });
    expect(Number(t.root.dataset.worldStreets)).toBeGreaterThan(20_000);
    expect(t.st.lost).toBeFalsy();
  });
  it("has none when switched off, without the file or with a bad one", async () => {
    for (const o of [{ attr: 'data-world-town="0"' }, { off: true }, { roads: () => Promise.resolve({ arrayBuffer: async () => new ArrayBuffer(3) }) }]) {
      const t = await boot("high", o);
      expect(t.root.dataset.worldLand).toBe("full");
      expect(t.root.dataset.worldStreets).toBeUndefined();
    }
  });
});
