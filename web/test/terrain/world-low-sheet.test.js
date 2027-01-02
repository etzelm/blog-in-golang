import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { build, MARKUP } from "./harness.js";
import { gridBody } from "./cloudgrid.js";

afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse("2026-08-04T13:55:00Z");
const iso = (ms) => new Date(ms).toISOString();
// Aug 4, 2026: KBDN reported overcast at 2,035 m that GOES-18 did not see
const snap = (o = {}) => ({ v: 1, status: "live", now: iso(NOW), bend: { name: "Bend", station: "KBDN", time: iso(NOW - 240000), text: "Overcast" }, clouds: { cover: 1, baseM: 2035, source: "KBDN" }, ...o });
const page = () => MARKUP.replace('data-world-animate="0"', 'data-world-animate="1" data-world-weather="1"').replace("<p data-world-hud></p>", '<p data-world-hud></p><p data-world-wx-text hidden></p>');

async function boot({ tier = 1, grid = {}, hold, body = snap() } = {}) {
  const asked = [];
  let answer;
  const t = build({
    html: page(), store: { "terrain-freeze": JSON.stringify({ y: 1, animate: true }), "terrain-quality": tier > 1 ? "high" : "low" },
    fetchOver: {
      "/api/weather": () => Promise.resolve({ ok: true, json: async () => body }),
      "/api/clouds": () => { asked.push(1); const r = grid ? { ok: true, status: 200, arrayBuffer: async () => gridBody({ n: 16, time: iso(NOW - 360000), ...grid }) } : { ok: true, status: 204 }; return hold ? new Promise((ok) => { answer = () => ok(r); }) : Promise.resolve(r); },
    },
  });
  const short = t.win.setTimeout;
  t.win.setTimeout = (f, ms) => (ms < 9000 ? short(f, ms) : 0);
  t.win.clearTimeout = () => {};
  t.win.Date = { now: () => NOW };
  t.win.AbortController = AbortController;
  const w = await start(t.root, t.win);
  const go = async (n = 6) => {
    for (let i = 0; i < n; i++) {
      t.fire("scroll");
      t.run(4);
      await t.settle();
    }
  };
  await go();
  return { ...t, w, asked, go, answer: () => answer() };
}
const lastOf = (t, name) => t.calls("uniform1f").filter((c) => c[1] && c[1].name === name).map((c) => c[2]);
const under = (t) => t.w.state.anchors.some((a) => a.shot.under);

describe("the lowest tier's sheet from the cloud grid", () => {
  it("shows the first picture without waiting for the grid, then places the sheet by it", async () => {
    const t = await boot({ hold: true, grid: { low: [1.8, 2.6, 30] } });
    expect(t.asked).toHaveLength(1);
    expect(t.root.dataset.world).toBe("live");
    expect(t.root.dataset.worldCloudSheet).toBeUndefined();
    t.answer();
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudSheet).toBe("live"); });
    await t.go(2);
    expect(lastOf(t, "uGrid")).toContain(1);
    // no volumes: nothing of theirs is asked for or drawn
    expect(t.root.dataset.worldCloudVolumes).toBeUndefined();
    expect(lastOf(t, "uShadeOn").at(-1)).toBe(0);
    expect(t.w.state.sheet.cover).toBeGreaterThan(0.9);
    expect(t.w.state.wxFrame).toMatchObject({ cover: t.w.state.sheet.cover, deckKm: t.w.state.sheet.baseKm, floor: false });
    t.w.stop("test");
  });
  it("draws no sheet and keeps the high shots where the satellite sees no cloud (Aug 4)", async () => {
    const t = await boot({ grid: {} });
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudSheet).toBe("live"); });
    await t.go(2);
    expect(t.w.state.sheet.cover).toBe(0);
    expect(under(t)).toBe(false);
    expect(lastOf(t, "uGrid")).toHaveLength(0);
    // and the light is that of a clear sky, not the airport's overcast
    expect(t.w.state.sheetWx.cover).toBe(0);
    t.w.stop("test");
  });
  it("keeps to the airport's layer where there is no grid, and goes under it", async () => {
    const t = await boot({ grid: null });
    await t.go(3);
    expect(t.asked.length).toBeGreaterThan(0);
    expect(t.w.state.sheet).toBeNull();
    expect(t.w.state.sheetWx).toBeNull();
    expect(lastOf(t, "uGrid")).toHaveLength(0);
    expect(under(t)).toBe(true);
    t.w.stop("test");
  });
  it("hands over to the volumes when the quality comes up, and back", async () => {
    const t = await boot({ grid: { low: [1.8, 2.6, 30] } });
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudSheet).toBe("live"); });
    t.w.state.setTier(3, "test");
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudVolumes).toBe("live"); });
    expect(t.w.state.sheet).toBeNull();
    t.w.state.setTier(1, "test");
    await vi.waitFor(async () => { await t.go(1); expect(t.w.state.sheet).toBeTruthy(); });
    t.w.stop("test");
  });
  it("a valley's fog leaves the camera where it is", async () => {
    const fog = { kind: "fog", topM: 1200, density: 1, strengthC: 5, visKm: 0.2, time: iso(NOW - 600000) };
    const t = await boot({ grid: { low: [1.8, 2.6, 30] }, body: snap({ inversion: fog }) });
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudSheet).toBe("live"); });
    expect(t.w.state.sheet).toBeTruthy();
    expect(t.w.state.lowSky).toBeNull();
    const clear = await boot({ grid: { low: [1.8, 2.6, 30] } });
    await vi.waitFor(async () => { await clear.go(1); expect(typeof clear.w.state.lowSky).toBe("function"); });
    clear.w.stop("test");
    t.w.stop("test");
  });
});
