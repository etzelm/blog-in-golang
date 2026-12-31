import { afterEach, describe, expect, it, vi } from "vitest";
import { SKY_WAIT_MS, SOFT_MS, WX_REFRESH_MS, SNOW_KM } from "../../../blog/public/js/terrain/world.js";
import { paceMs, STILL_MS } from "../../../blog/public/js/terrain/anim.js";
import { source } from "../../../blog/public/js/terrain/shaders.js";
import { inversionSource } from "../../../blog/public/js/terrain/inversion.js";
import { bin } from "./data.js";
import { LAND_SIZE } from "../../../blog/public/js/terrain/shaders.js";
import { build, fakePast, withPast, MARKUP, start } from "./harness.js";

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

const HTML = withPast(MARKUP).replace('data-world-animate="0"', 'data-world-animate="1" data-world-weather="1"')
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
  const past = fakePast();
  const w = o.noStart ? null : await start(t.root, t.win, past.load);
  return { ...t, w, past, st: w ? w.state : null, clk, api, timers, pending: () => timers.filter((x) => x.f), reqs: () => t.requests.filter((r) => r[0] === "/api/weather") };
}
const flush = async (t, n = 2) => { for (let i = 0; i < n; i++) await t.settle(); };
const redraw = (t, n = 1) => { t.fire("scroll"); t.run(n); };
const last = (t, name) => t.calls("uniform1f").filter((c) => c[1] && c[1].name === name).pop()[2];
// how far (km east, north) the air carries the clouds in s seconds
const blown = (t, s) => {
  t.st.drift = [0, 0];
  t.st.airAt = -s;
  redraw(t);
  return lastV(t, "uniform2fv", "uDrift");
};
const lastV = (t, fn, name) => Array.from(t.calls(fn).filter((c) => c[1] && c[1].name === name).pop()[2]);
const hide = (t) => { t.visible("hidden"); t.doc.dispatchEvent(new Event("visibilitychange")); };
const show = (t) => { t.visible("visible"); t.doc.dispatchEvent(new Event("visibilitychange")); };
const ds = (t) => t.root.dataset;

describe("live weather in the world", () => {
  it("does nothing with weather off: no request, state off, no text", async () => {
    const t = await boot({ html: HTML.replace(' data-world-weather="1"', "") });
    redraw(t, 12);
    await flush(t);
    expect(t.reqs()).toHaveLength(0);
    expect(ds(t).worldWx).toBe("off");
    expect(ds(t).worldWxPrecip).toBe("none");
    expect(ds(t).worldWxCloud).toBe("none");
    expect(t.doc.querySelector("[data-world-wx-text]").hidden).toBe(true);
    // a visibility change with weather off does nothing either
    hide(t);
    show(t);
    expect(t.reqs()).toHaveLength(0);
  });

  it("asks again at once when the page was hidden before the answer came", async () => {
    let fail, reply = () => new Promise((_, no) => { fail = no; });
    const t = await boot({ hold: 10000, fetchOver: { "/api/weather": () => reply() } });
    expect(t.reqs()).toHaveLength(1);
    hide(t);
    expect(t.reqs()[0][1].signal.aborted).toBe(true);
    fail(new Error("aborted"));
    await flush(t);
    expect(t.pending()).toHaveLength(0);
    reply = () => Promise.resolve({ ok: true, json: async () => snap() });
    show(t);
    expect(t.reqs()).toHaveLength(2);
    await flush(t);
    expect(ds(t).worldWx).toBe("live");
  });

  it("has the same hour from the first section to the last", async () => {
    const light = [];
    for (const y of [1, 2900]) {
      const t = await boot({ store: { "terrain-freeze": JSON.stringify({ y, animate: true }) } });
      await flush(t);
      redraw(t);
      light.push([ds(t).worldShot, lastV(t, "uniform3fv", "uLight"), lastV(t, "uniform3fv", "uSun")]);
    }
    expect(light[0][0]).not.toBe(light[1][0]);
    expect(light[1].slice(1)).toEqual(light[0].slice(1));
  });

  it("lays the view as it was over the scene when the first weather comes in, and only then", async () => {
    let answer;
    const t = await boot({ fetchOver: { "/api/weather": () => new Promise((ok) => { answer = ok; }) } });
    const drawn = [];
    const real = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (kind) {
      return kind === "2d" ? { drawImage: (...a) => drawn.push([a[0].className, ds(t).worldWx]) } : real.call(this, kind);
    });
    const ok = () => ({ ok: true, json: async () => snap() });
    redraw(t);
    expect(ds(t).world).toBe("live");
    answer(ok());
    await flush(t);
    expect(ds(t).worldWx).toBe("live");
    // the scene's own picture, taken before the weather was in it
    expect(drawn).toEqual([["world-canvas", "loading"]]);
    // the next answer changes little: nothing is laid over
    t.pending()[0].f();
    answer(ok());
    await flush(t);
    expect(drawn).toHaveLength(1);
  });

  // a visitor saw blue noon, then another hour under a clear sky, then the clouds
  it("the still gives way once, to the scene with its weather, and does not wait long for it", async () => {
    const ok = () => ({ ok: true, json: async () => snap() });
    const go = async (reply) => {
      const late = [];
      const t = await boot({ store: {}, fetchOver: { "/api/weather": reply }, noStart: true });
      const set = t.win.setTimeout;
      t.win.setTimeout = (f, ms) => (ms === SKY_WAIT_MS ? late.push(f) : set(f, ms));
      const w = await start(t.root, t.win, t.past.load);
      for (let i = 0; i < 30 && !t.requests.some((r) => r[0] === "/api/weather"); i++) { t.run(2); await flush(t); }
      return { ...t, w, st: w.state, late };
    };
    let answer;
    const t = await go(() => new Promise((r) => { answer = r; }));
    expect([ds(t).world, t.late.length]).toEqual([undefined, 1]);
    const img = t.root.querySelector(".still img") || t.root.appendChild(Object.assign(t.doc.createElement("div"), { className: "still" })).appendChild(t.doc.createElement("img"));
    Object.defineProperties(img, { naturalWidth: { value: 1600 }, naturalHeight: { value: 900 } });
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: t.st.w, height: t.st.h });
    answer(ok());
    await flush(t);
    // its mountains move onto the scene's on the way
    expect(img.style.transform).toMatch(/^translate\(.+px, .+px\) scale\(.+\)$/);
    expect([ds(t).world, ds(t).worldWx, t.doc.querySelector(".world-was")]).toEqual(["live", "live", null]);
    t.w.stop("test");
    // and the picture is itself again when the scene is gone (lost card, back button)
    expect([ds(t).world, img.style.transform, img.style.transition]).toEqual(["static", "", ""]);
    // no answer: the clear sky of the hour after a moment, and once only
    const slow = await go(() => new Promise(() => {}));
    slow.late[0]();
    expect([ds(slow).world, ds(slow).worldWx]).toEqual(["live", "loading"]);
    slow.w.stop("test");
    slow.late[0]();
    expect(ds(slow).world).toBe("static");
    // no weather to be had
    const none = await go(() => Promise.resolve({ ok: false, status: 502 }));
    await flush(none);
    expect([ds(none).world, ds(none).worldWx]).toEqual(["live", "unavailable"]);
    none.w.stop("test");
  });

  it("a scene that ends while the old view fades takes that view with it", async () => {
    const t = await boot();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage() {} }));
    const set = t.win.setTimeout;
    t.win.setTimeout = (f, ms) => (ms === SOFT_MS + 100 ? 0 : set(f, ms));
    redraw(t);
    await flush(t);
    expect(t.doc.querySelector(".world-was")).toBeTruthy();
    t.w.stop("test");
    expect(t.doc.querySelector("canvas")).toBeNull();
  });

  it("a second arrival while the first still fades starts from what is on the screen", async () => {
    let answer, land;
    const t = await boot({
      html: HTML.replace("data-world-weather=", 'data-world-land-src="/t/ground.webp" data-world-weather='),
      fetchOver: { "/api/weather": () => new Promise((ok) => { answer = ok; }), "/t/ground.webp": () => new Promise((ok) => { land = ok; }), "/t/core.bin": () => new Promise(() => {}) },
    });
    t.win.createImageBitmap = async () => ({ width: LAND_SIZE[0], height: LAND_SIZE[1] });
    const drawn = [];
    const real = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (kind) {
      return kind === "2d" ? { globalAlpha: 1, drawImage(a) { drawn.push([a.className, this.globalAlpha]); } } : real.call(this, kind);
    });
    // the fade's own timer waits for the test
    const held = [], set = t.win.setTimeout;
    t.win.setTimeout = (f, ms) => (ms === SOFT_MS + 100 ? held.push(f) : set(f, ms));
    for (let i = 0; i < 12 && !land; i++) {
      redraw(t, 2);
      await flush(t, 20);
    }
    answer({ ok: true, json: async () => snap() });
    await flush(t);
    const first = t.doc.querySelector(".world-was");
    t.win.getComputedStyle = () => ({ opacity: "0.4" });
    land({ blob: async () => ({}) });
    await flush(t);
    expect(drawn).toEqual([["world-canvas", 1], ["world-canvas", 1], ["world-canvas world-was", 0.4]]);
    const second = t.doc.querySelector(".world-was");
    expect([t.doc.querySelectorAll(".world-was").length, second !== first]).toEqual([1, true]);
    // the first one's timer takes nothing away from the second
    held[0]();
    expect(t.doc.querySelector(".world-was")).toBe(second);
    held[1]();
    expect(t.doc.querySelector(".world-was")).toBeNull();
  });

  it("asks once at the start, shows the readout and the state, and draws the sheet and the rain", async () => {
    const t = await boot();
    expect(t.reqs()).toHaveLength(1);
    expect(t.reqs()[0][1]).toMatchObject({ priority: "low" });
    // with the visitor's own cookies: a test site behind a sign-in lets no other in
    expect(t.reqs()[0][1].credentials ?? "same-origin").toBe("same-origin");
    expect(t.reqs()[0][1].signal).toBeInstanceOf(AbortSignal);
    await flush(t);
    expect(ds(t).worldWx).toBe("live");
    expect(ds(t).worldWxPrecip).toBe("radar");
    expect(ds(t).worldWxEcho).toBe("3");
    expect(ds(t).worldWxCloud).toBe("100% 1955 m");
    const text = t.doc.querySelector("[data-world-wx-text]");
    expect(text.hidden).toBe(false);
    expect([...text.children].map((c) => c.className)).toEqual(["wx-line", "wx-line wx-src"]);
    expect(text.children[0].textContent).toBe("Bend: Light Rain, 41°F, wind W 6 mph, gusts 15");
    expect(t.calls("linkProgram")).toHaveLength(6);
    expect(t.st.wxFrame).toMatchObject({ cover: 1, deckKm: 1.955, topKm: 1.955, snowKm: 1.5 });
    expect(t.st.wxFrame.floor).toBe(false);
    expect(t.st.wxFrame.slant[0]).toBeCloseTo(0.25, 6);
    expect(t.st.wxFrame.slant[1]).toBeCloseTo(0, 6);
    // the next ask waits five minutes
    expect(t.pending().map((x) => x.ms)).toEqual([WX_REFRESH_MS]);
    t.gl.calls.length = 0;
    redraw(t);
    expect(t.calls("drawArraysInstanced")).toHaveLength(1);
    expect(last(t, "uWxOn")).toBe(1);
    expect(last(t, "uCover")).toBe(1);
    // clear air at 10 mi: the fog constants of the wide screen stay
    expect(lastV(t, "uniform2fv", "uFogK")).toEqual([12, 0.014]);
    // the measured wind carries the clouds at its own speed
    expect(blown(t, 10)[0]).toBeCloseTo(0.05, 6);
  });

  it("thickens the air when the measured visibility is short, and not when it is long", async () => {
    const t = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap({ bend: { ...snap().bend, visMi: 2 } }) }) } });
    await flush(t);
    redraw(t);
    const [a, b] = lastV(t, "uniform2fv", "uFogK");
    // 2 mi is 3.2 km: the near constant shrinks by 3.2/12, the density grows by 12/3.2
    expect(a).toBeCloseTo(12 * (3.218688 / 12), 4);
    expect(b).toBeCloseTo(0.014 * (12 / 3.218688), 4);
    expect(last(t, "uWxOn")).toBe(1);
    // very poor visibility is bounded: 0.2 and 6
    const fog = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap({ bend: { ...snap().bend, visMi: 0.05 } }) }) } });
    await flush(fog);
    redraw(fog);
    const [c, d] = lastV(fog, "uniform2fv", "uFogK");
    expect(c).toBeCloseTo(12 * 0.2, 6);
    expect(d).toBeCloseTo(0.014 * 6, 6);
  });

  it("reads clouds without a base, wind or snow level, a forecast base, and clear sky", async () => {
    const plain = { clouds: { cover: 0.4, baseM: null, source: "forecast" }, wind: undefined, snowLevel: undefined, bend: { ...snap().bend, visMi: undefined } };
    const t = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap(plain) }) } });
    await flush(t);
    expect(ds(t).worldWxCloud).toBe("40% base unknown");
    expect(t.st.wxFrame).toMatchObject({ cover: 0.4, deckKm: 0, topKm: 0, snowKm: SNOW_KM, slant: [0, 0] });
    redraw(t);
    // no measured wind: the animation's own drift
    expect(blown(t, 10)).toEqual([expect.closeTo(0.085, 6), expect.closeTo(0.03, 6)]);
    // forecast cloud with a base: drawn as a deck, but the curtains stop short of it
    const f = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap({ clouds: { cover: 0.7, baseM: 2200, source: "forecast" } }) }) } });
    await flush(f);
    expect(f.st.wxFrame).toMatchObject({ deckKm: 2.2, topKm: 0 });
    // ...and marked as a floor, so the renderer never draws it from above
    expect(f.st.wxFrame.floor).toBe(true);
    const clear = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap({ clouds: undefined, radar: undefined, precipSource: "none" }) }) } });
    await flush(clear);
    expect(ds(clear).worldWxCloud).toBe("none");
    expect(ds(clear).worldWxPrecip).toBe("none");
    // nothing to draw: the sheet and the rain are left out
    expect(clear.st.wxFrame).toBeNull();
    redraw(clear);
    expect(last(clear, "uWxOn")).toBe(0);
    expect(clear.calls("drawArraysInstanced")).toHaveLength(0);
  });

  it("names precipitation from stations and recorded fixtures", async () => {
    const st = snap({ precipSource: "radar+station", localPrecip: [{ station: "KRDM", lat: 44.25, lon: -121.15, intensity: "light", kind: "rain" }] });
    const t = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => st }) } });
    await flush(t);
    expect(ds(t).worldWxPrecip).toBe("radar+station");
    const fx = await boot({ fetchOver: { "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap({ status: "fixture", fixture: "rain" }) }) } });
    await flush(fx);
    expect(ds(fx).worldWx).toBe("fixture");
    expect(fx.doc.querySelector("[data-world-wx-text]").children[1].textContent).toContain('Fixture "rain"');
  });

  it("keeps clear sky and hides the readout when the server has nothing, or says something we cannot read", async () => {
    for (const reply of [() => Promise.resolve({ ok: false, json: async () => ({}) }), () => Promise.resolve({ ok: true, json: async () => ({ v: 2 }) }), () => Promise.resolve({ ok: true, json: async () => snap({ status: "unavailable" }) }), () => Promise.reject(new Error("offline"))]) {
      const t = await boot({ noStart: true });
      t.api.reply = reply;
      t.w = await start(t.root, t.win);
      await flush(t);
      expect(t.doc.querySelector("[data-world-wx-text]").hidden).toBe(true);
      expect(t.calls("linkProgram")).toHaveLength(4);
      expect(t.w.state.wxFrame).toBeNull();
      expect(["loading", "unavailable"]).toContain(ds(t).worldWx);
      // asked again in five minutes in every case
      expect(t.pending().map((x) => x.ms)).toEqual([WX_REFRESH_MS]);
    }
  });

  it("asks again when the timer fires, and takes the weather away and back as the answer changes", async () => {
    const t = await boot();
    await flush(t);
    expect(ds(t).worldWx).toBe("live");
    const asked = (n) => expect(t.reqs()).toHaveLength(n);
    asked(1);
    t.gl.calls.length = 0;
    t.api.reply = () => Promise.resolve({ ok: true, json: async () => snap({ status: "unavailable" }, t.clk.ms) });
    t.clk.ms += WX_REFRESH_MS;
    t.pending()[0].f();
    await flush(t);
    asked(2);
    expect(ds(t).worldWx).toBe("unavailable");
    expect(t.calls("deleteTexture")).toHaveLength(1);
    expect(t.st.wxFrame).toBeNull();
    redraw(t);
    expect(last(t, "uWxOn")).toBe(0);
    expect(t.calls("drawArraysInstanced")).toHaveLength(0);
    // and back, with the programs already linked
    t.gl.calls.length = 0;
    t.api.reply = () => Promise.resolve({ ok: true, json: async () => snap({}, t.clk.ms) });
    t.pending().slice(-1)[0].f();
    await flush(t);
    asked(3);
    expect(ds(t).worldWx).toBe("live");
    expect(t.calls("linkProgram")).toHaveLength(0);
    redraw(t);
    expect(last(t, "uWxOn")).toBe(1);
  });

  it("follows the time machine: weather applies to now only", async () => {
    const t = await boot();
    await flush(t);
    const o = await t.past.open(t);
    // the open panel alone changes nothing
    expect([ds(t).worldClock, ds(t).worldWx]).toEqual(["now", "live"]);
    o.travel(NOW - 3 * 3600000, null);
    expect([ds(t).worldClock, ds(t).worldWx]).toEqual(["moment", "moment"]);
    expect(t.doc.querySelector("[data-world-wx-text]").textContent).toBe("Live weather applies to Now; clear sky shown");
    expect(t.st.wxFrame).toBeNull();
    // an answer that lands meanwhile is kept for later
    t.pending()[0].f();
    await flush(t);
    expect(ds(t).worldWx).toBe("moment");
    t.doc.querySelector("[data-world-time-mode]").click();
    expect(ds(t).worldClock).toBe("now");
    expect(ds(t).worldWx).toBe("live");
    expect(t.st.wxFrame).toMatchObject({ cover: 1 });
  });

  it("rebuilds the rain for another tier's budget and leaves it alone otherwise", async () => {
    const t = await boot();
    await flush(t);
    const btn = t.doc.querySelector("[data-world-quality]");
    t.gl.calls.length = 0;
    btn.click();
    expect(ds(t).worldTier).toBe("1");
    // a new texture and curtains for tier 1's coarser blocks
    expect(t.calls("texImage2D").filter((c) => c[3] === "RGBA" && c[4] === 5)).toHaveLength(1);
    t.gl.calls.length = 0;
    redraw(t);
    expect(t.calls("texImage2D").filter((c) => c[4] === 5)).toHaveLength(0);
  });

  describe("while the page is hidden or going away", () => {
    it("stops asking when hidden, asks at once on return when the copy is old, and waits out the rest otherwise", async () => {
      const t = await boot();
      await flush(t);
      t.run(10);
      expect(t.reqs()).toHaveLength(1);
      hide(t);
      expect(t.pending()).toHaveLength(0);
      // back after ten minutes: the copy is old, ask now
      t.clk.ms += 10 * MIN;
      show(t);
      await flush(t);
      expect(t.reqs()).toHaveLength(2);
      // back after two minutes: ask in three
      hide(t);
      t.clk.ms += 2 * MIN;
      show(t);
      expect(t.reqs()).toHaveLength(2);
      expect(t.pending().map((x) => x.ms)).toEqual([WX_REFRESH_MS - 2 * MIN]);
      // a second return while one is waiting does nothing
      show(t);
      expect(t.pending()).toHaveLength(1);
    });

    it("does not change the picture for an answer that comes in while hidden", async () => {
      const d = {};
      const t = await boot({ noStart: true });
      t.api.reply = () => new Promise((r) => (d.r = r));
      t.w = await start(t.root, t.win);
      const signal = t.reqs()[0][1].signal;
      hide(t);
      expect(signal.aborted).toBe(true);
      t.w.state.dirty = false;
      d.r({ ok: true, json: async () => snap() });
      await flush(t);
      expect(ds(t).worldWx).toBe("live");
      // no redraw was asked for
      expect(t.w.state.dirty).toBe(false);
      // returning with the copy fresh: no new request until the timer
      show(t);
      expect(t.reqs()).toHaveLength(1);
    });

    it("asks at once on return when the first answer never came", async () => {
      const t = await boot({ noStart: true });
      t.api.reply = () => Promise.resolve({ ok: false });
      t.w = await start(t.root, t.win);
      await flush(t);
      hide(t);
      show(t);
      await flush(t);
      expect(t.reqs()).toHaveLength(2);
    });

    it("ignores a timer that fires while hidden or after the world stopped", async () => {
      const t = await boot();
      await flush(t);
      const cb = t.pending()[0].f;
      hide(t);
      cb();
      expect(t.reqs()).toHaveLength(1);
      show(t);
      t.fire("pagehide", { persisted: false });
      cb();
      expect(t.reqs()).toHaveLength(1);
    });

    it("drops an answer or a failure that arrives after the world stopped", async () => {
      for (const fail of [false, true]) {
        const d = {};
        const t = await boot({ noStart: true });
        t.api.reply = () => new Promise((resolve, reject) => { d.resolve = resolve; d.reject = reject; });
        t.w = await start(t.root, t.win);
        const signal = t.reqs()[0][1].signal;
        t.fire("pagehide", { persisted: false });
        expect(signal.aborted).toBe(true);
        if (fail) d.reject(new Error("aborted"));
        else d.resolve({ ok: true, json: async () => snap() });
        await flush(t);
        expect(t.pending()).toHaveLength(0);
        expect(t.w.state.snap).toBeNull();
      }
    });

    it("stops the five minute timer with the world", async () => {
      const t = await boot();
      await flush(t);
      expect(t.pending()).toHaveLength(1);
      t.fire("pagehide", { persisted: false });
      expect(t.pending()).toHaveLength(0);
    });
  });

  describe("on a live page, not a pinned one", () => {
    const LIVE = { store: {} };
    it("asks only after the probe frames, and not before a visibility change can matter", async () => {
      const t = await boot({ ...LIVE });
      expect(t.reqs()).toHaveLength(0);
      // before the probe finished: hiding and showing change nothing
      hide(t);
      show(t);
      expect(t.reqs()).toHaveLength(0);
      t.fire("focus", { type: "focus" });
      t.frame(700);
      t.run(9);
      expect(t.reqs()).toHaveLength(1);
      await flush(t);
      expect(ds(t).worldWx).toBe("live");
      // the stored probe result and the core grid request came first
      const urls = t.requests.map((r) => r[0]);
      expect(urls.indexOf("/api/weather")).toBeGreaterThan(urls.indexOf("/t/peaks.json"));
      // a slow ask is not repeated by later frames
      t.run(20);
      expect(t.reqs()).toHaveLength(1);
    });

    it("asks from an address on the hero when it names one", async () => {
      const t = await boot({ ...LIVE, html: HTML.replace('data-world-weather="1"', 'data-world-weather="1" data-world-weather-src="/wx/now.json"'), fetchOver: { "/wx/now.json": () => Promise.resolve({ ok: true, json: async () => snap() }) } });
      t.fire("focus", { type: "focus" });
      t.frame(700);
      t.run(9);
      expect(t.requests.some((r) => r[0] === "/wx/now.json")).toBe(true);
      expect(t.reqs()).toHaveLength(0);
    });
  });

  it("works without the readout element, the time control or the quality control", async () => {
    const t = await boot({ html: HTML.replace(/<p data-world-wx-text hidden><\/p>/, "").replace(/<button data-world-time-mode[^]*?<\/button>/, "").replace(/<button data-world-quality[^]*?<\/button>/, "") });
    await flush(t);
    expect(ds(t).worldWx).toBe("live");
  });
});

// Mitchell, Dec 30: "maybe we lower the camera altitude so we can see the
// ground again from under the clouds"
describe("the camera under the clouds", () => {
  const under = (o) => ({ "/api/weather": () => Promise.resolve({ ok: true, json: async () => snap({ clouds: { cover: 1, baseM: 2462, source: "KRDM" }, ...o }) }) });
  const eyes = (t) => t.st.anchors.map((a) => a.shot.eye);
  const plain = async () => { const t = await boot({ fetchOver: under({ clouds: { cover: 0, baseM: null, source: "KBDN" } }) }); await flush(t); return t; };

  it("every stop with its marker under the base goes below it, over the real ground; the summit stays above", async () => {
    const clear = eyes(await plain());
    const t = await boot({ fetchOver: under() });
    await flush(t);
    expect(t.st.anchors.length).toBe(clear.length);
    let went = 0;
    t.st.anchors.forEach(({ shot }, i) => {
      if (!shot.under) return expect(shot.eye, shot.name).toEqual(clear[i]);
      went++;
      expect(shot.eye[2], shot.name).toBeLessThanOrEqual(2.262 + 1e-9);
      expect(shot.eye[2] - t.st.ground(shot.eye[0], shot.eye[1]) / 1000, shot.name).toBeGreaterThanOrEqual(0.2);
    });
    expect(went).toBeGreaterThan(4);
    const top = t.st.anchors.find((a) => a.shot.at && a.shot.at[2] > 2.462);
    expect(top.shot.under).toBeUndefined();
    // (this page has no featured section, which goes under as well)
    expect(ds(t).worldUnder.split(" ")).toEqual(expect.arrayContaining(t.st.anchors.filter((a) => a.shot.under).map((a) => a.shot.name)));
  });

  it("nothing moves under high, broken, forecast-only or no cloud", async () => {
    const clear = eyes(await plain());
    for (const clouds of [{ cover: 1, baseM: 7000, source: "KRDM" }, { cover: 0.3, baseM: 2462, source: "KRDM" }, { cover: 1, baseM: 2462, source: "forecast" }, { cover: 1, baseM: null, source: "KRDM" }]) {
      const t = await boot({ fetchOver: under({ clouds }) });
      await flush(t);
      expect(eyes(t), JSON.stringify(clouds)).toEqual(clear);
      expect(ds(t).worldUnder).toBeUndefined();
    }
  });

  it("eases down when the clouds come and back up when they go, but not under a reader who looks around", async () => {
    let cloudy = false;
    const reply = () => Promise.resolve({ ok: true, json: async () => snap(cloudy ? { clouds: { cover: 1, baseM: 2462, source: "KRDM" } } : { clouds: { cover: 0, baseM: null, source: "KBDN" } }) });
    const t = await boot({ store: {}, fetchOver: { "/api/weather": reply } });
    t.fire("focus", { type: "focus" });
    t.frame(700);
    t.run(9);
    await flush(t);
    t.run(30, 400);
    t.win.scrollY = t.st.anchors.find((a) => a.shot.at && a.shot.at[2] < 1.6).y - t.st.h * 0.5;
    t.fire("scroll");
    t.run(12, 400);
    const eye = () => lastV(t, "uniform3fv", "uEye")[1] / 1.25;
    const high = eye();
    cloudy = true;
    t.pending().at(-1).f();
    await flush(t, 4);
    const seen = [];
    for (let i = 0; i < 12; i++) {
      // the layout changes on the way (the readings line, a turned phone): no jump.
      // (elements here do not move with the scroll: the reader follows them)
      if (i === 1) { const y = t.st.anchors[0].y; t.fire("resize"); t.win.scrollY += t.st.anchors[0].y - y; }
      t.run(1, 400);
      seen.push(eye());
    }
    expect(seen.at(-1)).toBeLessThan(2.3);
    // on the way, not at once
    expect(seen.filter((h) => h < high - 0.05 && h > 2.35).length).toBeGreaterThan(2);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeLessThanOrEqual(seen[i - 1] + 0.02);
    // looking around: the view a reader chose is not moved by the weather
    t.doc.querySelector("button[data-explore]").click();
    t.run(6, 400);
    const mine = eye();
    cloudy = false;
    t.pending().at(-1).f();
    await flush(t, 4);
    t.run(12, 400);
    expect(eye()).toBeCloseTo(mine, 6);
    t.doc.querySelector("button[data-explore]").click();
    t.run(12, 400);
    expect(eye()).toBeCloseTo(high, 1);
  });
});

describe("weather details", () => {
  const reply = (s) => ({ "/api/weather": () => Promise.resolve({ ok: true, json: async () => s }) });

  it("keeps the rain coarser on the small grids and builds it once per answer and tier", async () => {
    const t = await boot({ navigator: { hardwareConcurrency: 4, deviceMemory: 8, connection: {} } });
    await flush(t);
    expect(ds(t).worldTier).toBe("1");
    const uploads = () => t.calls("texImage2D").filter((c) => c[4] === 5 && c[5] === 4).length;
    expect(uploads()).toBe(1);
    // the same tier again, and the same answer: nothing is uploaded again
    t.doc.querySelector("[data-world-quality]").click();
    expect(ds(t).worldTierReason).toBe("choice-low");
    expect(uploads()).toBe(1);
    // another tier: the curtains and the picture are rebuilt for its budget
    t.doc.querySelector("[data-world-quality]").click();
    expect(ds(t).worldTier).toBe("3");
    expect(uploads()).toBe(2);
  });

  it("is drawn at the pace of the wind while there is cloud, fog, an inversion or rain, and every five seconds in clear air", async () => {
    const clear = { clouds: { cover: 0, baseM: null, source: "KBDN" }, fog: undefined, precipSource: "none", wind: { fromDeg: 270, kmh: 36 } };
    const air = async (over) => {
      const t = await boot({ fetchOver: reply(snap({ ...clear, ...over })) });
      await flush(t);
      redraw(t);
      return paceMs(t.st.air);
    };
    expect(await air({})).toBe(STILL_MS);
    expect(await air({ clouds: { cover: 0.3, baseM: 2200, source: "KBDN" } })).toBeCloseTo(500, 6);
    expect(await air({ fog: { density: 0.2 } })).toBeCloseTo(500, 6);
    for (const precipSource of ["radar", "station", "radar+station"]) expect(await air({ precipSource })).toBeCloseTo(500, 6);
    const t = await boot({ fetchOver: reply(snap(clear)) });
    await flush(t);
    t.st.inv = { sigma: 0.3, topKm: 1.4, valley: 0.6 };
    redraw(t);
    expect(paceMs(t.st.air)).toBeCloseTo(500, 6);
  });

  it("carries the clouds on from where they are when the wind changes, with the wind and not against it", async () => {
    const t = await boot({ fetchOver: reply(snap({ wind: { fromDeg: 270, kmh: 36 } })) });
    await flush(t);
    expect(blown(t, 3600)[0]).toBeCloseTo(36, 6);
    t.st.wx.wind = [0, 0.02];
    t.st.airAt = -1;
    redraw(t);
    expect(lastV(t, "uniform2fv", "uDrift")).toEqual([expect.closeTo(36, 6), expect.closeTo(0.02, 6)]);
    // a pattern f(x - drift) moves along with it: every use has that form
    const src = [source("surface", true), source("deck", true), inversionSource()].map((x) => x.fs).join(" ");
    expect(src.match(/\w+ [-+] uDrift/g).length).toBeGreaterThan(4);
    expect(src.match(/\+ uDrift/g)).toBeNull();
  });

  it("slants no rain in calm air, and makes the curtains reach a base a station measured", async () => {
    const t = await boot({ fetchOver: reply(snap({ wind: { fromDeg: 90, kmh: 0 }, clouds: { cover: 0.5, baseM: null, source: "KBDN" } })) });
    await flush(t);
    expect(t.st.wxFrame).toMatchObject({ cover: 0.5, deckKm: 0, topKm: 0 });
    // (a calm wind is a zero that may carry a sign)
    expect(t.st.wxFrame.slant.map(Math.abs)).toEqual([0, 0]);
    redraw(t);
    expect(blown(t, 10).map(Math.abs)).toEqual([0, 0]);
  });

  it("runs the probe on a pinned page too, asking for the weather once", async () => {
    const t = await boot();
    await flush(t);
    for (let i = 0; i < 10; i++) redraw(t);
    await flush(t);
    expect(t.reqs()).toHaveLength(1);
    // the core grid came after the probe
    expect(t.requests.map((r) => r[0])).toContain("/t/core.bin");
  });
});
