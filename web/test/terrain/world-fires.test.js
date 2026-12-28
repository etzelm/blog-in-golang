import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { build, MARKUP } from "./harness.js";

// Active fires (the fires field of /api/weather) in the home page world.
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

const FIRES = { source: "firms", asOf: iso(NOW), d: [[44.0582, -121.3153, 0.375, 0.375, 40, 375, 16]], stale: false, credit: "x" };
const reply = (o) => ({ "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o) }) });
const text = (t) => [...t.doc.querySelector("[data-world-wx-text]").children].map((c) => c.textContent);
describe("active fires in the world", () => {
  it("lights the terrain and names the detections", async () => {
    const t = await boot({ fetchOver: reply({ fires: FIRES }) });
    await flush(t);
    expect(ds(t).worldFires).toBe("active");
    expect(ds(t).worldFireCount).toBe("1");
    expect(text(t).pop()).toBe("fires: 1 satellite detection in 24 h, newest 40 min ago (NASA FIRMS VIIRS 375 m)");
    redraw(t);
    expect(last(t, "uFireOn")).toBe(1);
    // the frozen day sky: weaker than at night
    expect(last(t, "uFireNight")).toBeGreaterThanOrEqual(0);
    expect(last(t, "uFireNight")).toBeLessThanOrEqual(1);
    expect(t.calls("generateMipmap").length).toBeGreaterThan(0);
  });

  it("draws nothing and says nothing with no detections, no data or a broken field", async () => {
    for (const [o, state] of [[{ fires: { ...FIRES, d: [] } }, "none"], [{ fires: { ...FIRES, source: "?" } }, "missing"], [{}, "missing"]]) {
      const t = await boot({ fetchOver: reply(o) });
      await flush(t);
      expect(ds(t).worldFires).toBe(state);
      expect(text(t).some((l) => l.startsWith("fires"))).toBe(false);
      redraw(t);
      expect(last(t, "uFireOn")).toBe(0);
    }
  });

  it("removes the glow when the fires go away, and uploads once while unchanged", async () => {
    let o = { fires: FIRES };
    const t = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o) }) } });
    await flush(t);
    const tex = t.st.fireTex;
    const again = () => { t.pending().pop().f(); return flush(t); };
    await again();
    expect(t.st.fireTex).toBe(tex);
    const deleted = t.calls("deleteTexture").length;
    o = {};
    await again();
    expect(t.st.fireTex).toBeNull();
    expect(t.calls("deleteTexture").length).toBeGreaterThan(deleted);
    redraw(t);
    expect(last(t, "uFireOn")).toBe(0);
  });

  it("turns the weather off, fires included, when the texture cannot be made", async () => {
    let answer;
    const t = await boot({ fetchOver: { "/api/weather": () => new Promise((r) => { answer = r; }) } });
    t.gl.generateMipmap = () => { throw new Error("no memory"); };
    answer({ ok: true, json: async () => snap({ fires: FIRES }) });
    await flush(t, 4);
    expect(ds(t).worldWx).toBe("error");
    expect(t.st.fireTex).toBeNull();
    redraw(t);
    expect(last(t, "uFireOn")).toBe(0);
  });
});
