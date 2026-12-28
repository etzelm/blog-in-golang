import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { build, MARKUP } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse("2026-12-28T05:05:00Z");
const MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
const enc = (a) => btoa(String.fromCharCode(...a));
const field = () => ({ source: "goes-18", time: iso(NOW - 30 * MIN), rows: 2, cols: 2, north: 44.45, south: 43.7, west: -122.4, east: -120.95, cover: enc([0, 255, 128, 64]), mean: 0.44, used: true, baseM: 2555, baseSrc: "KBDN" });
const snap = (o = {}) => ({ v: 1, status: "live", now: iso(NOW), bend: { name: "Bend", station: "KBDN", time: iso(NOW - 4 * MIN), text: "Clear" }, satellite: field(), ...o });
const HTML = MARKUP.replace('data-world-animate="0"', 'data-world-animate="1" data-world-weather="1"')
  .replace("<p data-world-hud></p>", '<p data-world-hud></p><p data-world-wx-text hidden></p>');

async function boot(body) {
  const api = { body };
  const t = build({ html: HTML, store: { "terrain-freeze": JSON.stringify({ y: 1, animate: true }) }, fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => api.body }) } });
  const timers = [];
  const short = t.win.setTimeout;
  t.win.setTimeout = (f, ms) => (ms < 60000 ? short(f, ms) : timers.push(f));
  t.win.clearTimeout = () => {};
  t.win.Date = { now: () => NOW };
  t.win.AbortController = AbortController;
  await start(t.root, t.win);
  for (let i = 0; i < 4; i++) {
    t.fire("scroll");
    t.run(4);
    await t.settle();
  }
  const refresh = async (b) => {
    api.body = b;
    timers.splice(0).forEach((f) => f());
    for (let i = 0; i < 3; i++) await t.settle();
    t.fire("scroll");
    t.run(4);
  };
  return { ...t, refresh };
}
const satBound = (t) => t.calls("activeTexture").filter((c) => c[1] === "TEXTURE10").length;

describe("satellite clouds in the world", () => {
  it("draws the satellite sheet without radar, then drops it when the image goes", async () => {
    const t = await boot(snap());
    expect(t.root.dataset.worldWxSky).toBe("satellite");
    expect(t.root.dataset.worldWxCloud).toBe("44% 2555 m");
    expect(t.doc.querySelector("[data-world-wx-text]").textContent).toContain("GOES-18 infrared 30 min ago");
    expect(satBound(t)).toBeGreaterThan(0);
    await t.refresh(snap({ satellite: undefined }));
    expect(t.root.dataset.worldWxSky).toBe("none");
    expect(t.root.dataset.worldWxCloud).toBe("none");
  });
  it("turns it off when the weather goes away", async () => {
    const t = await boot(snap());
    await t.refresh({ v: 1, status: "unavailable", now: iso(NOW) });
    expect(t.root.dataset.worldWxSky).toBe("none");
  });
});
