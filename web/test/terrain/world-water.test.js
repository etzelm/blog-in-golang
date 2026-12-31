// Lakes and rivers in the world: asked for once after the probe, drawn after
// the terrain, rivers draped again when a finer grid lands; any failure leaves
// a live scene without water.
import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { decodeWater } from "../../../blog/public/js/terrain/water.js";
import { mockGL } from "./mockgl.js";
import { build, MARKUP } from "./harness.js";
import { bin } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const HTML = MARKUP.replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-water="/t/water.bin"');
const FINE = HTML.replace('data-world-animate="0"', 'data-world-animate="1"').replace('data-world-water="/t/water.bin"', 'data-world-water="/t/water.bin" data-world-core-fine="/t/core-fine.bin" data-world-detail-t3="/d/t3.jpg" data-world-detail-t2="/d/t2.jpg"');
const file = (name) => () => Promise.resolve({ arrayBuffer: async () => bin(name) });
const OVER = { "/t/water.bin": file("water.bin"), "/t/core.bin": file("terrain-core.bin") };
const W = decodeWater(bin("water.bin"));
const LAKE_IDX = W.idx.length;

async function boot(o = {}) {
  const t = build({ html: HTML, ...o, fetchOver: { ...OVER, ...o.fetchOver } });
  const w = await start(t.root, t.win);
  return { ...t, w, st: w ? w.state : null };
}
const warm = async (t) => {
  t.frame(700);
  t.run(9);
  for (let i = 0; i < 4; i++) await t.settle();
  t.fire("scroll");
  t.run(1);
};
const waterReqs = (t) => t.requests.filter((r) => r[0] === "/t/water.bin");
const lakeDraws = (t) => t.calls("drawElements").filter((c) => c[2] === LAKE_IDX);

describe("water in the world", () => {
  it("asks for the asset once after the probe, draws the lakes and reports the counts", async () => {
    const t = await boot();
    t.frame(700);
    expect(waterReqs(t)).toHaveLength(0);
    await warm(t);
    expect(waterReqs(t)).toHaveLength(1);
    expect(waterReqs(t)[0][1].priority).toBe("low");
    expect([t.root.dataset.worldLakes, t.root.dataset.worldRivers]).toEqual(["117", "344"]);
    expect(t.doc.documentElement.dataset.worldLakes).toBe("117");
    // the asset address is left alone
    expect(t.root.dataset.worldWater).toBe("/t/water.bin");
    expect(lakeDraws(t).length).toBeGreaterThan(0);
    // pulled forward in depth, never lifted
    expect(t.calls("polygonOffset")[0].slice(1)).toEqual([-1, -4]);
    t.fire("scroll");
    t.run(3);
    expect(waterReqs(t)).toHaveLength(1);
  });

  it("drapes the rivers on the core grid once it lands", async () => {
    const t = await boot({ fetchOver: { "/t/core.bin": () => new Promise(() => {}) } });
    await warm(t);
    const before = t.calls("bufferData").length;
    expect(t.root.dataset.worldLakes).toBe("117");
    // a second build of the rivers comes with a core grid
    const u = await boot();
    await warm(u);
    expect(u.calls("bufferData").length).toBeGreaterThan(before);
  });

  it("drapes the rivers again on the 30 m mesh at tier 3", async () => {
    const t = build({ html: FINE, store: { "terrain-quality": "high" }, fetchOver: { ...OVER, "/t/core-fine.bin": file("terrain-core-fine.bin"), "/d/t3.jpg": () => Promise.resolve({ blob: async () => ({ size: 1 }) }) } });
    t.win.AbortController = AbortController;
    t.win.createImageBitmap = async () => ({ close() {} });
    const base = t.gl.getParameter;
    t.gl.getParameter = (p) => (p === "MAX_TEXTURE_SIZE" ? 4096 : base(p));
    await start(t.root, t.win);
    t.fire("focus", { type: "focus" });
    await warm(t);
    for (let i = 0; i < 4; i++) await t.settle();
    expect(t.root.dataset.worldFine).toBe("1");
    expect(t.root.dataset.worldLakes).toBe("117");
    // three river builds: wide, core, fine (each a vertex and an index buffer)
    const rivers = t.calls("bufferData").filter((c) => c[2] instanceof Float32Array && c[2].length % 28 === 0 && c[2].length > 28 * 1000);
    expect(rivers.length).toBeGreaterThanOrEqual(3);
  });

  it("shows no water, and stays live, when the asset fails, is corrupt or arrives late", async () => {
    for (const over of [() => Promise.reject(new Error("offline")), () => Promise.resolve({ ok: false, status: 404 }), () => Promise.resolve({ arrayBuffer: async () => new ArrayBuffer(5) })]) {
      const t = await boot({ fetchOver: { "/t/water.bin": over } });
      await warm(t);
      expect(waterReqs(t)).toHaveLength(1);
      expect(t.root.dataset.worldLakes).toBeUndefined();
      expect(t.root.dataset.world).toBe("live");
      expect(lakeDraws(t)).toHaveLength(0);
    }
    let done;
    const late = new Promise((r) => { done = r; });
    const t = await boot({ fetchOver: { "/t/water.bin": () => late } });
    await warm(t);
    t.w.stop("pagehide");
    done({ arrayBuffer: async () => bin("water.bin") });
    await t.settle();
    expect(t.root.dataset.worldLakes).toBeUndefined();
  });

  describe("the banks of the Deschutes round Bend", () => {
    const BANKS = HTML.replace("data-world-water", 'data-world-river="/t/river.bin" data-world-water');
    const river = (over, o = {}) => boot({ html: BANKS, ...o, fetchOver: { "/t/river.bin": over } });
    it("come after the lakes, once, and not on a small screen", async () => {
      const t = await river(file("river.bin"));
      await warm(t);
      expect(Number(t.root.dataset.worldBanks)).toBeGreaterThan(30);
      expect(t.requests.filter((r) => r[0] === "/t/river.bin")).toHaveLength(1);
      const phone = await river(file("river.bin"), { width: 390 });
      await warm(phone);
      expect(phone.root.dataset.worldLakes).toBe("117");
      expect(phone.requests.filter((r) => r[0] === "/t/river.bin")).toHaveLength(0);
    });
    it("are left out when the file fails or comes too late", async () => {
      const bad = await river(() => Promise.reject(new Error("offline")));
      await warm(bad);
      expect([bad.root.dataset.world, bad.root.dataset.worldLakes, bad.root.dataset.worldBanks]).toEqual(["live", "117", undefined]);
      let done;
      const t = await river(() => new Promise((r) => { done = r; }));
      await warm(t);
      t.w.stop("pagehide");
      done({ arrayBuffer: async () => bin("river.bin") });
      await t.settle();
      expect(t.root.dataset.worldBanks).toBeUndefined();
    });
    it("end in the still when the GPU runs out of memory on them", async () => {
      let done;
      const t = await river(() => new Promise((r) => { done = r; }));
      await warm(t);
      t.gl.getError = () => "OUT_OF_MEMORY";
      done({ arrayBuffer: async () => bin("river.bin") });
      await t.settle();
      expect(t.root.dataset.worldReason).toBe("gpu-oom");
    });
  });

  it("stays on the coarse ground round Bend when the finer one does not come", async () => {
    const t = await boot({ html: HTML.replace("data-world-water", 'data-world-town-ground="/t/town.bin" data-world-water'), fetchOver: { "/t/town.bin": () => Promise.reject(new Error("offline")) } });
    await warm(t);
    expect([t.root.dataset.world, t.root.dataset.worldLakes]).toEqual(["live", "117"]);
  });

  it("asks for nothing without an asset address", async () => {
    const t = await boot({ html: MARKUP });
    await warm(t);
    expect(waterReqs(t)).toHaveLength(0);
    expect(t.root.dataset.worldLakes).toBeUndefined();
  });

  it("ends in the still when the GPU runs out of memory on the water upload", async () => {
    const t = build({ html: HTML, fetchOver: { ...OVER, "/t/core.bin": () => new Promise(() => {}) } });
    // base grid fine; the water upload runs out
    let n = 0;
    t.gl.getError = () => (++n === 2 ? "OUT_OF_MEMORY" : "NO_ERROR");
    const w = await start(t.root, t.win);
    await warm(t);
    expect(w.state.lost).toBe(true);
    expect(t.root.dataset.worldReason).toBe("gpu-oom");
  });
});

describe("water in the renderer", () => {
  const lakes = { verts: new Float32Array(9), idx: new Uint32Array([0, 1, 2]), count: 3 };
  const rivers = { verts: new Float32Array(28 * 4), idx: new Uint32Array([0, 1, 2, 0, 2, 3]), count: 6 };
  const L = { zenith: [0, 0, 1], horizon: [0, 0, 1], dir: [0, 1, 0], sunDisc: [1, 1, 1], sunK: 1, sun: [1, 1, 1], amb: [0.1, 0.1, 0.1], fog: [0.5, 0.5, 0.5], ink: [0, 0, 0], inkK: 0, shadowW: [1, 0, 0], glow: 0, glowCol: [0, 0, 0], route: [1, 0, 0] };
  const frame = { mvp: new Float32Array(16), inv: new Float32Array(16), eye: [0, 0, 0], exag: 1.25, fogK: [12, 0.014], snowKm: 2, contour: 100, route: 1, routeProgress: 0 };
  const called = (gl, fn) => gl.calls.filter((c) => c[0] === fn);
  function setup() {
    const gl = mockGL();
    const r = createRenderer(gl);
    const t = { w: 2, h: 2, cell: 1000, x0: 0, y0: 1000, minM: 0, stepM: 1, maxM: 1, heights: new Float32Array(4) };
    const part = { first: 0, lo: 0, hi: 1, x: 0, z: 0, hx: 1, hz: 1, lods: [0, 0, 0, 0].map(() => ({ off: 0, count: 3 })), err: [0, 0, 0, 0] };
    r.setGrid("wide", t, { verts: new Float32Array(9), idx: new Uint16Array(3), list: [part] }, 1.25);
    return { gl, r };
  }

  it("draws the lakes after the terrain with a depth offset, then the rivers blended without depth writes, then the route", () => {
    const { gl, r } = setup();
    r.setRoute(new Float32Array(24));
    r.draw(frame, L);
    expect(called(gl, "polygonOffset")).toHaveLength(0);
    r.setWater("lakes", lakes);
    r.setWater("rivers", rivers);
    gl.calls.length = 0;
    r.draw(frame, L);
    const order = gl.calls.map((c) => (c[0] === "drawElements" ? "elements:" + c[2] : c[0] === "drawArrays" ? "arrays:" + c[1] : c[0]));
    const terrain = order.indexOf("elements:3");
    const lake = order.lastIndexOf("elements:3");
    const river = order.indexOf("elements:6");
    expect(terrain).toBeLessThan(lake);
    expect(lake).toBeLessThan(river);
    expect(river).toBeLessThan(order.indexOf("arrays:TRIANGLE_STRIP"));
    expect(order.indexOf("polygonOffset")).toBeLessThan(lake);
    // once for the rivers, once for the part of the route behind a ridge
    expect(called(gl, "depthMask").map((c) => c[1])).toEqual([false, true, false, true]);
    expect(called(gl, "blendFunc")[0].slice(1)).toEqual(["ONE", "ONE_MINUS_SRC_ALPHA"]);
    // 800 px tall: the rivers are 1.1 px either side of the line
    expect(called(gl, "uniform1f").filter((c) => c[1].name === "uWidth").map((c) => c[2])).toEqual([1.1]);
    expect(called(gl, "uniform2f").filter((c) => c[1].name === "uView").map((c) => c.slice(2))).toEqual([[640, 400]]);
    expect(called(gl, "uniform1f").filter((c) => c[1].name === "uRiver").map((c) => c[2])).toEqual([0, 1]);
  });

  it("widens the rivers with the drawing buffer, up to 2.4 px", () => {
    const { gl, r } = setup();
    r.setWater("rivers", rivers);
    gl.drawingBufferHeight = 5000;
    gl.calls.length = 0;
    r.draw(frame, L);
    expect(called(gl, "uniform1f").filter((c) => c[1].name === "uWidth").map((c) => c[2])).toEqual([2.4]);
    expect(called(gl, "drawElements").filter((c) => c[2] === 3)).toHaveLength(1);
  });

  it("compiles the programs once, replaces a mesh, drops an empty one and frees all on dispose", () => {
    const { gl, r } = setup();
    gl.calls.length = 0;
    r.setWater("rivers", rivers);
    expect(called(gl, "linkProgram")).toHaveLength(2);
    r.setWater("rivers", rivers);
    expect(called(gl, "linkProgram")).toHaveLength(2);
    expect(called(gl, "deleteBuffer")).toHaveLength(2);
    r.setWater("rivers", { ...rivers, count: 0 });
    expect(called(gl, "deleteBuffer")).toHaveLength(4);
    r.setWater("lakes", null);
    gl.calls.length = 0;
    r.draw(frame, L);
    expect(called(gl, "drawElements")).toHaveLength(1);
    r.setWater("lakes", lakes);
    gl.calls.length = 0;
    r.dispose();
    expect(called(gl, "deleteProgram").length).toBe(6);
  });

  it("throws when a water program does not link", () => {
    const gl = mockGL({ link: false });
    const r = createRenderer(gl, { surface: {}, sky: {}, route: {}, bake: {} });
    expect(() => r.setWater("lakes", lakes)).toThrow("link:");
  });
});
