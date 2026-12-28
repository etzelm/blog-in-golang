// Live water in the world: river looks and lake ice from the snapshot,
// plain water when switched off, on the lowest tier, or with no data.
import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { mockGL } from "./mockgl.js";
import { build, fakePast, withPast, MARKUP } from "./harness.js";
import { bin } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse("2026-12-27T00:47:00Z");
const flow = { gauges: [{ id: "14064500", name: "Deschutes at Benham Falls", river: "Deschutes River", agency: "owrd", lat: 43.93, lon: -121.41, cfs: 1200, median: 555, pct: 92, time: "2026-12-27T00:30:00Z" }] };
const lakeTemp = { from: "2026-10-01", refM: 1500, c: new Array(86).fill(-3) };
const snap = (o = {}) => ({ v: 1, status: "partial", now: new Date(NOW).toISOString(), bend: { name: "Bend", station: "KBDN", time: new Date(NOW - 60000).toISOString(), text: "Clear", tempF: 30, stale: false }, precipSource: "none", localPrecip: [], fixture: "", flow, lakeTemp, ...o });
const HTML = withPast(MARKUP).replace('data-world-animate="0"', 'data-world-animate="1" data-world-weather="1"')
  .replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-water="/t/water.bin"')
  .replace("<p data-world-hud></p>", '<p data-world-hud></p><p data-world-wx-text hidden></p><button data-world-time-mode hidden>Time machine</button>');

async function boot(o = {}) {
  const t = build({ html: o.html || HTML, store: { ...o.store }, fetchOver: { "/t/water.bin": () => Promise.resolve({ arrayBuffer: async () => bin("water.bin") }), "/t/core.bin": () => Promise.resolve({ arrayBuffer: async () => bin("terrain-core.bin") }), "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o.snap) }) } });
  t.win.Date = { now: () => NOW };
  // the five minute refresh never fires here
  const short = t.win.setTimeout;
  t.win.setTimeout = (fn, ms) => (ms < 60000 ? short(fn, ms) : 0);
  t.win.clearTimeout = () => {};
  t.win.AbortController = AbortController;
  const past = fakePast();
  const w = await start(t.root, t.win, past.load);
  t.frame(700);
  t.run(9);
  for (let i = 0; i < 5; i++) await t.settle();
  t.fire("scroll");
  t.run(2);
  return { ...t, w, past };
}
const lines = (t) => [...t.doc.querySelector("[data-world-wx-text]").children].map((c) => c.textContent);
const looks = (t) => t.calls("vertexAttribPointer").filter((c) => c[2] === 2 && c[5] === 8);

describe("live water in the world", () => {
  it("uploads river looks and lake ice and says both in the readout", async () => {
    const t = await boot();
    const d = t.root.dataset;
    expect([d.worldFlowState, d.worldIceState]).toEqual(["on", "frozen"]);
    expect(Number(d.worldIceLakes)).toBeGreaterThan(20);
    expect(lines(t).some((l) => l.startsWith("river flow: Deschutes at Benham Falls 1200 cfs, much above normal"))).toBe(true);
    expect(lines(t).some((l) => /^lake ice: \d+ of 117 lakes frozen/.test(l))).toBe(true);
    expect(looks(t).length).toBeGreaterThan(0);
  });

  it("puts snow on the ice where the snow field has it", async () => {
    const t = await boot({ snap: { snow: { source: "snotel", time: new Date(NOW - 3600000).toISOString(), fit: { n: 9, mmPerM: 1, zeroM: 900 } } } });
    expect(t.root.dataset.worldIceState).toBe("frozen");
    const ice = t.calls("bufferData").map((c) => c[2]).filter((a) => a instanceof Float32Array).find((a) => a.length > 1000 && a.every((v) => v >= 0 && v <= 1) && a.some((v, i) => i % 2 && v === 1));
    expect(ice).toBeDefined();
  });

  it("goes back to plain water at another moment of today, and has the live water again with the present", async () => {
    const t = await boot();
    const before = looks(t).length;
    const o = await t.past.open(t);
    o.travel(NOW - 6 * 3600000, null);
    t.calls("vertexAttrib2f").length = 0;
    t.fire("scroll");
    t.run(3);
    expect([t.root.dataset.worldFlowState, t.root.dataset.worldIceState, t.root.dataset.worldIceLakes]).toEqual(["moment", "moment", "0"]);
    expect(before).toBeGreaterThan(0);
    expect(lines(t).some((l) => /river|lake/.test(l))).toBe(false);
    t.doc.querySelector("[data-world-time-mode]").click();
    expect([t.root.dataset.worldFlowState, t.root.dataset.worldIceState]).toEqual(["on", "frozen"]);
  });

  it("says open water when nothing has frozen", async () => {
    const t = await boot({ snap: { lakeTemp: { ...lakeTemp, c: new Array(86).fill(8) } } });
    expect([t.root.dataset.worldIceState, t.root.dataset.worldIceLakes]).toEqual(["open", "0"]);
    expect(lines(t).some((l) => l.startsWith("lakes: open water"))).toBe(true);
  });

  it("keeps plain water with no data", async () => {
    const t = await boot({ snap: { flow: undefined, lakeTemp: undefined } });
    expect([t.root.dataset.worldFlowState, t.root.dataset.worldIceState]).toEqual(["missing", "missing"]);
    expect(looks(t)).toHaveLength(0);
    expect(t.calls("vertexAttrib2f").map((c) => c.slice(2))).toEqual(expect.arrayContaining([[0, 0], [1, 0]]));
    expect(lines(t).some((l) => /river|lake/.test(l))).toBe(false);
  });

  it("keeps plain water when switched off", async () => {
    const t = await boot({ html: HTML.replace('data-world-weather="1"', 'data-world-weather="1" data-world-flow="0" data-world-ice="0"') });
    expect([t.root.dataset.worldFlowState, t.root.dataset.worldIceState]).toEqual(["off", "off"]);
    expect(looks(t)).toHaveLength(0);
  });

  it("keeps static water on the lowest tier", async () => {
    const t = await boot({ store: { "terrain-quality": "low" } });
    expect(t.root.dataset.worldTier).toBe("1");
    expect([t.root.dataset.worldFlowState, t.root.dataset.worldIceState]).toEqual(["low", "low"]);
    expect(looks(t)).toHaveLength(0);
  });
});

describe("water looks in the renderer", () => {
  it("replaces and frees a look, and ignores one without a mesh", () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    const count = (fn) => gl.calls.filter((c) => c[0] === fn).length;
    r.setWaterLook("lakes", new Float32Array(6));
    r.setWater("lakes", { verts: new Float32Array(9), idx: new Uint32Array([0, 1, 2]), count: 3 });
    gl.calls.length = 0;
    r.setWaterLook("rivers", new Float32Array(2));
    expect(count("createBuffer")).toBe(0);
    r.setWaterLook("lakes", new Float32Array(6));
    r.setWaterLook("lakes", new Float32Array(6));
    expect([count("createBuffer"), count("deleteBuffer")]).toEqual([2, 1]);
    r.setWaterLook("lakes", null);
    expect(count("deleteBuffer")).toBe(2);
    r.setWaterLook("lakes", new Float32Array(6));
    r.dispose();
    expect(count("deleteBuffer")).toBeGreaterThanOrEqual(6);
  });
});
