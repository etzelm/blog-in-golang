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

const SMOKE = { source: "hms", density: "heavy", bend: "heavy", coverage: 1, time: iso(NOW - 40 * MIN), stale: false, credit: "x" };
const reply = (o) => ({ "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o) }) });
const text = (t) => [...t.doc.querySelector("[data-world-wx-text]").children].map((c) => c.textContent);

describe("smoke aloft in the world", () => {
  it("tints the sky, thickens the haze and names smoke aloft", async () => {
    const t = await boot({ fetchOver: reply({ snow: undefined, smoke: SMOKE, bend: { ...snap().bend, visMi: 10 } }) });
    await flush(t);
    expect(t.root.dataset.worldSmoke).toBe("heavy");
    expect(text(t).pop()).toMatch(/^smoke aloft: heavy \(NOAA HMS, \d+:\d\d (AM|PM)\)$/);
    redraw(t);
    const [a, b] = lastV(t, "uniform2fv", "uFogK");
    expect(a).toBeCloseTo(12 * (1 - 0.45 * 0.9), 6);
    expect(b).toBeCloseTo(0.014 * (1 + 1.6 * 0.9), 6);
  });

  it("stays clear and says nothing without smoke, with a broken field, or with no data", async () => {
    for (const [o, state] of [[{ smoke: { ...SMOKE, density: "none", bend: "none" } }, "none"], [{ smoke: { ...SMOKE, density: "soot" } }, "missing"], [{}, "missing"]]) {
      const t = await boot({ fetchOver: reply(o) });
      await flush(t);
      expect(t.root.dataset.worldSmoke).toBe(state);
      expect(text(t).some((l) => l.startsWith("smoke"))).toBe(false);
      redraw(t);
      expect(lastV(t, "uniform2fv", "uFogK")).toEqual([12, 0.014]);
    }
  });

  it("draws the haze but keeps the readout hidden when the weather itself is unavailable", async () => {
    const t = await boot({ fetchOver: reply({ status: "unavailable", bend: undefined, radar: undefined, smoke: SMOKE }) });
    await flush(t);
    expect(t.root.dataset.worldWx).toBe("unavailable");
    expect(t.root.dataset.worldSmoke).toBe("heavy");
    expect(t.doc.querySelector("[data-world-wx-text]").hidden).toBe(true);
    redraw(t);
    expect(lastV(t, "uniform2fv", "uFogK")[1]).toBeGreaterThan(0.014);
  });

  it("clears when the smoke goes away", async () => {
    let o = { smoke: SMOKE };
    const t = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o) }) } });
    await flush(t);
    expect(t.st.smokeK).toBeCloseTo(0.9, 9);
    o = {};
    t.timers[0].f();
    await flush(t);
    expect(t.st.smokeK).toBe(0);
    expect(t.root.dataset.worldSmoke).toBe("missing");
  });
});
