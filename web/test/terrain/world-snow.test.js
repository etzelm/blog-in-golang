import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { build, MARKUP } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse("2026-12-21T20:03:00Z");
const MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
const enc = (arr) => btoa(String.fromCharCode(...arr));

// a server snapshot at `at`: rain on the radar, overcast, wind from the west
function snap(over = {}, at = NOW) {
  return {
    v: 1,
    status: "live",
    now: iso(at),
    bend: { name: "Bend", station: "KBDN", time: iso(at - 4 * MIN), text: "Light Rain", tempF: 41, windMph: 6, windDir: "W", gustMph: 15, visMi: 10, stale: false },
    clouds: { cover: 1, baseM: 1955, source: "KBDN" },
    wind: { fromDeg: 270, kmh: 18 },
    fog: { density: 0.3 },
    snowLevel: { m: 1500, source: "forecast" },
    radar: { rows: 4, cols: 5, step: 0.01, west: -121.5, north: 44.2, echo: 3, time: iso(at - 4 * MIN), dbz: enc(new Array(20).fill(60)) },
    precipSource: "radar",
    localPrecip: [],
    fixture: "",
    ...over,
  };
}

const HTML = MARKUP.replace('data-world-animate="0"', 'data-world-animate="1" data-world-weather="1"')
  .replace("<p data-world-hud></p>", '<p data-world-hud></p><p data-world-wx-text hidden></p><button data-world-time-mode hidden>Time machine</button><button data-world-quality hidden>Auto</button>');
const CLOCKED = { "terrain-freeze": JSON.stringify({ y: 1, animate: true }) };

// the page with weather on and a pinned camera that still runs (the e2e setting);
// the clock is clk.ms, long timers wait in t.timers until the test fires them
async function boot(o = {}) {
  const clk = { ms: NOW };
  const api = { reply: () => Promise.resolve({ ok: true, json: async () => snap() }), n: 0 };
  const store = { ...(o.store ?? CLOCKED) };
  const t = build({ html: HTML, ...o, store, fetchOver: { "/api/weather": () => { api.n++; return api.reply(); }, ...o.fetchOver } });
  const timers = [];
  const short = t.win.setTimeout;
  t.win.setTimeout = (f, ms) => {
    if (ms < 60000) return short(f, ms);
    timers.push({ f, ms });
    return timers.length;
  };
  t.win.clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1].f = null; };
  t.win.Date = { now: () => clk.ms };
  t.win.AbortController = AbortController;
  t.win.localStorage.setItem = (k, v) => { store[k] = v; };
  const w = o.noStart ? null : await start(t.root, t.win);
  return { ...t, w, st: w ? w.state : null, clk, api, timers, pending: () => timers.filter((x) => x.f), reqs: () => t.requests.filter((r) => r[0] === "/api/weather") };
}
const flush = async (t, n = 2) => { for (let i = 0; i < n; i++) await t.settle(); };
const redraw = (t, n = 1) => { t.fire("scroll"); t.run(n); };
const last = (t, name) => t.calls("uniform1f").filter((c) => c[1] && c[1].name === name).pop()[2];
const lastV = (t, fn, name) => Array.from(t.calls(fn).filter((c) => c[1] && c[1].name === name).pop()[2]);
const hide = (t) => { t.visible("hidden"); t.doc.dispatchEvent(new Event("visibilitychange")); };
const show = (t) => { t.visible("visible"); t.doc.dispatchEvent(new Event("visibilitychange")); };
const ds = (t) => t.root.dataset;

const H = 3600000;
const SNOW = { source: "snodas", date: "2026-12-21", time: iso(NOW - 15 * H), rows: 2, cols: 3, north: 44.45, west: -122.4, step: 1 / 120, depth: enc([0, 3, 50, 254, 255, 1]), stale: false, credit: "x" };
const FIT = { source: "snotel", time: iso(NOW - H), fit: { zeroM: 900, mmPerM: 1.2, n: 9, lowM: 997, highM: 1731 }, stale: false, credit: "x" };
const reply = (o) => ({ "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o) }) });
const text = (t) => [...t.doc.querySelector("[data-world-wx-text]").children].map((c) => c.textContent);
const uploads = (t) => t.calls("texImage2D").filter((c) => c[4] === 3 && c[5] === 2);

describe("snow on the ground in the world", () => {
  it("draws the SNODAS grid, says so with the model day, and uploads it once", async () => {
    const t = await boot({ fetchOver: reply({ snow: SNOW }) });
    await flush(t);
    expect(t.root.dataset.worldSnowCover).toBe("snodas");
    expect(text(t).pop()).toBe("snow: NOAA SNODAS model, Dec 21");
    expect(uploads(t)).toHaveLength(1);
    expect(t.st.snowFrame).toMatchObject({ mode: 1, fit: null });
    redraw(t);
    expect(last(t, "uSnowMode")).toBe(1);
    // the same grid in the next answer: no new upload
    t.gl.calls.length = 0;
    t.timers[0].f();
    await flush(t);
    expect(uploads(t)).toHaveLength(0);
  });

  it("uses the station fit when the grid is missing", async () => {
    const t = await boot({ fetchOver: reply({ snow: FIT }) });
    await flush(t);
    expect(t.root.dataset.worldSnowCover).toBe("snotel");
    expect(text(t).pop()).toBe("snow: 9 NRCS SNOTEL stations (provisional), fitted to elevation");
    redraw(t);
    expect(last(t, "uSnowMode")).toBe(2);
    expect(t.calls("uniform3f").filter((c) => c[1] && c[1].name === "uSnowFit").pop().slice(2, 4)).toEqual([0.9, 1200]);
  });

  it("keeps the fixed line and says nothing about snow without data, with a broken field, or switched off", async () => {
    for (const [o, html] of [[{}, HTML], [{ snow: { ...SNOW, rows: 7 } }, HTML], [{ snow: SNOW }, HTML.replace('data-world-weather="1"', 'data-world-weather="1" data-world-snow="0"')]]) {
      const t = await boot({ html, fetchOver: reply(o) });
      await flush(t);
      expect(t.root.dataset.worldSnowCover).toBe(html === HTML ? "line" : "off");
      expect(text(t).some((l) => l.startsWith("snow:"))).toBe(false);
      expect(t.st.snowFrame).toBeNull();
      redraw(t);
      expect(last(t, "uSnowMode")).toBe(0);
    }
  });

  it("draws the snow but keeps the readout hidden when the weather itself is unavailable", async () => {
    const t = await boot({ fetchOver: reply({ status: "unavailable", bend: undefined, radar: undefined, snow: SNOW }) });
    await flush(t);
    expect(t.root.dataset.worldWx).toBe("unavailable");
    expect(t.root.dataset.worldSnowCover).toBe("snodas");
    expect(t.doc.querySelector("[data-world-wx-text]").hidden).toBe(true);
    redraw(t);
    expect(last(t, "uSnowMode")).toBe(1);
  });

  it("removes the grid when the snow goes away", async () => {
    let o = { snow: SNOW };
    const t = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o) }) } });
    await flush(t);
    expect(uploads(t)).toHaveLength(1);
    o = {};
    t.gl.calls.length = 0;
    t.timers[0].f();
    await flush(t);
    expect(t.root.dataset.worldSnowCover).toBe("line");
    expect(t.calls("deleteTexture").length).toBeGreaterThanOrEqual(1);
  });
});
