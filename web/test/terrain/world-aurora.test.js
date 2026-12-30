import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { build, MARKUP } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

// the storm night, 11 PM in Bend
const NOW = Date.parse("2024-05-11T06:00:00Z");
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

const AURORA = { source: "swpc", kp: 8.33, visible: true, probability: 67, edgeLat: 48, time: iso(NOW + 30 * MIN), stale: false, credit: "x" };
const CLEAR = { clouds: { cover: 0, baseM: null, source: "KBDN" }, fog: { density: 0 }, radar: undefined };
const reply = (o) => ({ "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o) }) });
const text = (t) => [...t.doc.querySelector("[data-world-wx-text]").children].map((c) => c.textContent);
const sent = (t) => lastV(t, "uniform3fv", "uAurora");

describe("northern lights in the world", () => {
  it("draws the glow on a clear dark storm night and names it", async () => {
    const t = await boot({ fetchOver: reply({ ...CLEAR, aurora: AURORA }) });
    await flush(t);
    redraw(t);
    expect(ds(t).worldAurora).toBe("visible");
    expect(sent(t)[0]).toBeGreaterThan(0.8);
    expect(text(t).pop()).toMatch(/^northern lights possible low in the north .* Kp 8\.3, 67% \(NOAA SWPC, /);
  });

  it("is washed out by full cloud", async () => {
    const t = await boot({ fetchOver: reply({ radar: undefined, aurora: AURORA }) });
    await flush(t);
    redraw(t);
    expect(ds(t).worldAurora).toBe("washed");
    expect(sent(t)).toEqual([0, 0, 0]);
  });

  it("draws nothing and says nothing on an ordinary night, or without weather", async () => {
    for (const [o, state] of [
      [{ aurora: { source: "swpc", kp: 2, visible: false, stale: false } }, "none"],
      [{}, "missing"],
      [{ aurora: { ...AURORA, kp: 99 } }, "missing"],
      [{ status: "unavailable", bend: undefined, aurora: AURORA }, "off"],
    ]) {
      const t = await boot({ fetchOver: reply({ ...CLEAR, ...o }) });
      await flush(t);
      redraw(t);
      expect(ds(t).worldAurora).toBe(state);
      expect(sent(t)).toEqual([0, 0, 0]);
      expect(text(t).some((l) => l.startsWith("northern"))).toBe(false);
    }
  });

  it("goes away when the storm ends", async () => {
    let o = { ...CLEAR, aurora: AURORA };
    const t = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o) }) } });
    await flush(t);
    redraw(t);
    expect(ds(t).worldAurora).toBe("visible");
    o = CLEAR;
    t.timers[0].f();
    await flush(t);
    redraw(t);
    expect(ds(t).worldAurora).toBe("missing");
    expect(sent(t)).toEqual([0, 0, 0]);
  });
});
