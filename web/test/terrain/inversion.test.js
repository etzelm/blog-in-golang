// Winter valley inversions (inversion.js): the snapshot field, the readout,
// the clear air above the layer and how each tier draws it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { vertices, triangles } from "../../../blog/public/js/terrain/mesh.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { validInversion, inversionScene, clearAbove, inversionSource, MAX_INVERSION_MS, extinction, FOG_USUAL } from "../../../blog/public/js/terrain/inversion.js";
import { build, MARKUP } from "./harness.js";
import { mockGL, called } from "./mockgl.js";
import { trn } from "./data.js";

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
  .replace("<p data-world-hud></p>", '<p data-world-hud></p><p data-world-wx-text hidden></p><button data-world-time-mode hidden>Now</button><button data-world-quality hidden>Auto</button>');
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

// the server's field for the recorded fog of 2026-12-20
const INV = { kind: "fog", density: 1, topM: 1222, floorM: 991, warmM: 1454, strengthC: 4.9, lapseCKm: -7.1, rh: 100, visKm: 0.4, time: iso(NOW - 40 * MIN), valley: ["KBDN"], high: ["Mckenzie"], credit: "x" };
const reply = (o) => ({ "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o) }) });
const text = (t) => [...t.doc.querySelector("[data-world-wx-text]").children].map((c) => c.textContent);
const line = (t) => text(t).find((l) => l.startsWith("valley inversion"));
const low = { clouds: { cover: 1, baseM: 1110, source: "KBDN" }, fog: { density: 1 }, bend: { ...snap().bend, visMi: 0.2 } };
const HIGH = { ...CLOCKED, "terrain-quality": "high" };
const LOW = { ...CLOCKED, "terrain-quality": "low" };
const used = (t, name) => t.calls("uniform1f").filter((c) => c[1] && c[1].name === name).map((c) => c[2]);

describe("the inversion field", () => {
  const ok = (o, fixture) => validInversion({ ...INV, ...o }, NOW, fixture);

  it("is taken when complete and current", () => {
    expect(ok({})).toEqual({ kind: "fog", density: 1, topM: 1222, strengthC: 4.9, visKm: 0.4, time: INV.time });
    expect(ok({ visKm: undefined }).visKm).toBeNull();
    expect(ok({ time: iso(NOW - MAX_INVERSION_MS) })).not.toBeNull();
  });

  it("is dropped when missing, malformed, old or from the future", () => {
    for (const raw of [null, undefined, "fog", []]) expect(validInversion(raw, NOW)).toBeNull();
    for (const o of [{ kind: "soot" }, { kind: "toString" }, { topM: "1222" }, { topM: 9000 }, { density: 2 }, { strengthC: -1 }, { visKm: "far" }, { time: "yesterday" }, { time: 5 }, { time: iso(NOW - MAX_INVERSION_MS - MIN) }, { time: iso(NOW + 10 * MIN) }]) {
      expect(ok(o)).toBeNull();
    }
    // recorded data keeps its own times
    expect(ok({ time: iso(NOW - 10 * MAX_INVERSION_MS) }, true)).not.toBeNull();
  });

  it("says what, how high and how much warmer, and calls it cold air where nobody reports haze", () => {
    const snapOf = { inversion: ok({}) };
    const s = inversionScene(snapOf, { enabled: true, mode: "now" });
    expect(s).toMatchObject({ sigma: 3.912 / 0.4, valley: 1, topKm: 1.222, kind: "fog", state: "fog" });
    expect(s.line).toBe("valley inversion: fog below about 4,000 ft (estimated), 9°F warmer above (NWS, NRCS SNOTEL)");
    const said = (o) => inversionScene({ inversion: ok({ kind: "haze", density: 0.5, ...o }) }, { enabled: true }).line;
    expect(said({ visKm: 8 })).toContain("inversion: haze below");
    for (const visKm of [16.1, undefined]) expect(said({ visKm })).toContain("inversion: cold air below");
  });

  it("is as thick as the visibility the stations measured", () => {
    const at = (kind, visKm, density = 1) => extinction({ kind, visKm, density });
    expect(at("fog", 0.4)).toBeCloseTo(9.78);
    expect([at("fog", 0), at("fog", 3), at("fog", null)]).toEqual([15, 4, FOG_USUAL]);
    expect(at("haze", 5)).toBeCloseTo(0.78);
    // you can still see 10 miles through it
    for (const far of [16.09, null]) expect(at("haze", far, 0.5)).toBeCloseTo(0.12);
    expect(at("haze", 0.2)).toBe(4);
  });

  it("is off when disabled, at another moment, or without data", () => {
    const s = { inversion: ok({}) };
    for (const [snapOf, o, state] of [[s, { enabled: false }, "off"], [s, { enabled: true, mode: "day" }, "moment"], [null, { enabled: true }, "none"], [{}, { enabled: true }, "none"]]) {
      expect(inversionScene(snapOf, o)).toMatchObject({ sigma: 0, line: "", state });
    }
  });

  it("keeps the air clear above the layer, and takes a cloud at fog height for the fog", () => {
    const wx = { cover: 1, baseKm: 1.11, fog: 1, visKm: 0.3 };
    const frame = { cover: 1, deckKm: 1.11, topKm: 1.11, snowKm: 2 };
    const inv = { topKm: 1.222 };
    expect(clearAbove(wx, frame, inv)).toEqual({ wx: { cover: 0, baseKm: null, fog: 0, visKm: null }, frame: { cover: 0, deckKm: 0, topKm: 0, snowKm: 2 } });
    expect(clearAbove(wx, null, inv).frame).toBeNull();
    // a real deck well above the layer stays, as does an unknown base
    for (const baseKm of [2.5, null]) {
      expect(clearAbove({ ...wx, baseKm }, frame, inv)).toEqual({ wx: { cover: 1, baseKm, fog: 0, visKm: null }, frame });
    }
  });
});

describe("the layer on the GPU", () => {
  const grid = () => decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
  const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 3, 0], exag: 1.25, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, ...o });
  const L = resolve(1);
  const u = (gl, fn, name) => called(gl, fn).filter((c) => c[1] && c[1].name === name).map((c) => c[2]);

  it("compiles on first use only, draws one blended sheet without depth writes and frees it", () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    const t = grid();
    r.setGrid("wide", t, vertices(t), triangles(t.w, t.h), 1.25);
    gl.calls.length = 0;
    r.setInversion(null);
    r.draw(frame({ inversion: { kind: "fog", sigma: 9, topKm: 1.2 } }), L);
    expect(called(gl, "shaderSource")).toHaveLength(0);
    r.setInversion({ west: -10 });
    r.setInversion({ west: -12 });
    expect(called(gl, "shaderSource")).toHaveLength(2);
    gl.calls.length = 0;
    r.draw(frame(), L);
    expect(u(gl, "uniform1f", "uTopKm")).toEqual([]);
    for (const [kind, haze] of [["fog", 0], ["haze", 1]]) {
      gl.calls.length = 0;
      r.draw(frame({ inversion: { kind, sigma: 0.5, topKm: 1.2 } }), L);
      expect(u(gl, "uniform1f", "uTopKm")).toEqual([1.2]);
      expect(u(gl, "uniform1f", "uWest")).toEqual([-12]);
      expect(u(gl, "uniform1f", "uSigma")).toEqual([0.5]);
      expect(u(gl, "uniform1f", "uHaze")).toEqual([haze]);
      expect(called(gl, "depthMask").map((c) => c[1])).toEqual([false, true]);
    }
    gl.calls.length = 0;
    r.dispose();
    expect(called(gl, "deleteProgram").length).toBeGreaterThan(4);
  });

  it("has a WebGL2 shader pair", () => {
    const { vs, fs } = inversionSource();
    expect(vs.startsWith("#version 300 es")).toBe(true);
    expect(fs).toContain("uTopKm");
  });
});

describe("a valley inversion in the world", () => {
  it("draws its layer on a capable tier, names it and clears the air above", async () => {
    const t = await boot({ store: { ...HIGH }, fetchOver: reply({ ...low, inversion: INV }) });
    await flush(t);
    expect(ds(t).worldInversionState).toBe("fog");
    expect(line(t)).toContain("fog below about 4,000 ft");
    redraw(t);
    expect(used(t, "uHaze").pop()).toBe(0);
    expect(used(t, "uTopKm").some((v) => Math.abs(v - 1.222) < 1e-6)).toBe(true);
    // no valley term, no thick air, no overcast from the fog's own "cloud"
    expect(last(t, "uValley")).toBe(0);
    expect(last(t, "uCover")).toBe(0);
    expect(lastV(t, "uniform2fv", "uFogK")).toEqual([12, 0.014]);
  });

  it("uses the existing fog term on the lowest tier", async () => {
    const t = await boot({ store: { ...LOW }, fetchOver: reply({ ...low, inversion: { ...INV, kind: "haze", density: 0.6, visKm: 4 } }) });
    await flush(t);
    redraw(t);
    expect(ds(t).worldInversionState).toBe("haze");
    expect(used(t, "uHaze")).toEqual([]);
    expect(last(t, "uValley")).toBeCloseTo(3.912 / 4 / 4);
  });

  it("changes nothing without one, with an old one, or when switched off", async () => {
    for (const [o, state, off] of [[{}, "none"], [{ inversion: { ...INV, time: iso(NOW - MAX_INVERSION_MS - MIN) } }, "none"], [{ inversion: INV }, "off", true]]) {
      const html = off ? HTML.replace('data-world-weather="1"', 'data-world-weather="1" data-world-inversion="0"') : HTML;
      const t = await boot({ html, store: { ...HIGH }, fetchOver: reply({ ...low, ...o }) });
      await flush(t);
      redraw(t);
      expect(ds(t).worldInversionState).toBe(state);
      expect(line(t)).toBeUndefined();
      expect(used(t, "uHaze")).toEqual([]);
      // the station's own fog, as before
      expect(last(t, "uValley")).toBe(1);
      expect(last(t, "uCover")).toBe(1);
    }
  });

  it("goes away with the data", async () => {
    let o = { inversion: INV };
    const t = await boot({ store: { ...HIGH }, fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(o) }) } });
    await flush(t);
    expect(t.st.inv.valley).toBe(1);
    o = {};
    t.timers[0].f();
    await flush(t);
    expect(t.st.inv.sigma).toBe(0);
    expect(ds(t).worldInversionState).toBe("none");
    expect(line(t)).toBeUndefined();
  });
});
