// Layer 1: /api/weather faults as the live scene sees them. Slow or hanging
// requests are abandoned, 5xx and bad JSON keep the last good copy, programs
// that do not compile turn weather off, the device clock is never used for
// ages, and a failed request is retried when the browser comes back online.
import { afterEach, describe, expect, it, vi } from "vitest";
import { start, WX_REFRESH_MS, WX_TIMEOUT_MS } from "../../../blog/public/js/terrain/world.js";
import { build, MARKUP } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

const NOW = "2026-12-21T20:03:00Z";
const T = Date.parse(NOW);
const iso = (ms) => new Date(ms).toISOString();
const HTML = MARKUP.replace('data-world-animate="0"', 'data-world-animate="1" data-world-weather="1" data-world-weather-src="/t/wx"')
  .replace("<p data-world-hud></p>", "<p data-world-hud></p><p data-world-wx-text hidden></p>");
const snap = () => ({
  v: 1, status: "live", now: NOW,
  bend: { name: "Bend", station: "KBDN", time: iso(T - 4 * 60000), tempF: 41, text: "Light Rain", windMph: 6, windDir: "SW", gustMph: 15, visMi: 10, stale: false },
  clouds: { cover: 1, baseM: 1955, source: "ceilometer" },
  wind: { fromDeg: 270, kmh: 18 },
  snowLevel: { m: 1500, source: "forecast" },
  radar: { rows: 2, cols: 2, step: 0.01, west: -121.5, north: 44.2, echo: 3, time: iso(T - 4 * 60000), dbz: btoa(String.fromCharCode(60, 60, 0, 60)) },
  precipSource: "radar", localPrecip: [], fixture: "",
});
const ok = (body = snap()) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

// a harness page whose long timers (weather timeout and refresh) wait in a queue
async function boot(wx) {
  const t = build({ html: HTML, store: { "terrain-freeze": JSON.stringify({ y: 1, time: NOW }) }, fetchOver: { "/t/wx": () => wx.next() } });
  const timers = [];
  const now = t.win.setTimeout;
  t.win.setTimeout = (f, ms) => (ms >= 1000 ? timers.push({ f, ms }) : now(f, ms));
  t.win.clearTimeout = (id) => { if (id > 0) timers[id - 1] = null; };
  t.win.AbortController = AbortController;
  const w = await start(t.root, t.win);
  // the takeover wait and the probe frames: the scene is live after them
  t.frame(700);
  t.run(9);
  const fire = async (ms) => {
    const i = timers.findIndex((x) => x && x.ms === ms);
    if (i < 0) return false;
    const { f } = timers[i];
    timers[i] = null;
    f();
    await t.settle();
    return true;
  };
  const asked = () => t.requests.filter((r) => r[0] === "/t/wx").length;
  const state = () => t.root.dataset.worldWx;
  return { t, w, timers, fire, asked, state };
}
const queue = (...fns) => ({ next: () => (fns.length > 1 ? fns.shift() : fns[0])() });

describe("weather request faults", () => {
  it("a 5xx on refresh keeps the last good copy and asks again later", async () => {
    const b = await boot(queue(() => ok(), () => Promise.resolve({ ok: false, status: 500 })));
    await vi.waitFor(() => expect(b.state()).toBe("live"));
    expect(await b.fire(WX_REFRESH_MS)).toBe(true);
    expect(b.asked()).toBe(2);
    expect(b.state()).toBe("live");
    expect(b.w.state.snap).not.toBeNull();
    expect(b.timers.some((x) => x && x.ms === WX_REFRESH_MS)).toBe(true);
  });

  it("malformed JSON with no earlier copy: unavailable (not loading), no error", async () => {
    const b = await boot(queue(() => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError("Unexpected end")) })));
    await vi.waitFor(() => expect(b.state()).toBe("unavailable"));
    expect(b.t.doc.documentElement.dataset.world).toBe("live");
  });

  it("a hanging request is abandoned after WX_TIMEOUT_MS, then asked again at the next refresh", async () => {
    let signal = null;
    // the page's own fetch is replaced by one that honours its abort signal
    const t = build({ html: HTML, store: { "terrain-freeze": JSON.stringify({ y: 1, time: NOW }) } });
    const timers = [];
    const immediate = t.win.setTimeout;
    t.win.setTimeout = (f, ms) => (ms >= 1000 ? timers.push({ f, ms }) : immediate(f, ms));
    t.win.clearTimeout = vi.fn();
    t.win.AbortController = AbortController;
    const base = t.win.fetch;
    t.win.fetch = (u, o) => (u === "/t/wx" ? new Promise((_, rej) => { signal = o.signal; o.signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))); }) : base(u, o));
    await start(t.root, t.win);
    expect(signal.aborted).toBe(false);
    timers.find((x) => x.ms === WX_TIMEOUT_MS).f();
    expect(signal.aborted).toBe(true);
    await vi.waitFor(() => expect(t.root.dataset.worldWx).toBe("unavailable"));
    expect(timers.some((x) => x.ms === WX_REFRESH_MS)).toBe(true);
  });

  it("an answer clears its timeout", async () => {
    const b = await boot(queue(() => ok()));
    const spy = vi.spyOn(b.t.win, "clearTimeout");
    await vi.waitFor(() => expect(b.state()).toBe("live"));
    expect(b.timers.some((x) => x && x.ms === WX_TIMEOUT_MS)).toBe(false);
    expect(spy).not.toHaveBeenCalledWith(0);
  });

  it("weather programs that do not link turn weather off for the page view; the scene stays live", async () => {
    const d = deferred();
    const b = await boot(queue(() => d.p));
    const orig = b.t.gl.getProgramParameter;
    b.t.gl.getProgramParameter = (p, n) => (n === "LINK_STATUS" ? false : orig(p, n));
    d.resolve({ ok: true, json: async () => snap() });
    await vi.waitFor(() => expect(b.state()).toBe("error"));
    expect(b.w.state.wxBroken).toBe(true);
    expect(b.t.doc.querySelector("[data-world-wx-text]").hidden).toBe(true);
    expect(b.t.doc.documentElement.dataset.world).toBe("live");
    // no more requests for this page view
    b.t.gl.getProgramParameter = orig;
    await b.fire(WX_REFRESH_MS);
    expect(b.asked()).toBe(1);
    expect(b.state()).toBe("error");
  });
});

describe("network and clocks", () => {
  it("back online after a failed request: asks at once; online without a failure does nothing", async () => {
    const b = await boot(queue(() => Promise.reject(new TypeError("Failed to fetch")), () => ok()));
    await vi.waitFor(() => expect(b.w.state.wxFailed).toBe(true));
    expect(b.asked()).toBe(1);
    b.t.fire("online");
    await vi.waitFor(() => expect(b.state()).toBe("live"));
    expect(b.asked()).toBe(2);
    b.t.fire("online");
    await b.t.settle();
    expect(b.asked()).toBe(2);
  });

  it("online while a request is in flight, hidden, or stopped does nothing", async () => {
    const d = deferred();
    const b = await boot(queue(() => Promise.reject(new TypeError("x")), () => d.p));
    await vi.waitFor(() => expect(b.w.state.wxFailed).toBe(true));
    b.t.fire("online");
    expect(b.asked()).toBe(2);
    b.t.fire("online");
    expect(b.asked()).toBe(2);
    d.reject(new TypeError("y"));
    await b.t.settle();
    b.t.visible("hidden");
    b.t.doc.dispatchEvent(new Event("visibilitychange"));
    b.t.fire("online");
    expect(b.asked()).toBe(2);
    b.w.stop("test");
    expect((b.t.handlers.online || []).length).toBe(0);
  });

  it("refresh timing uses the monotonic clock, not the device's wall clock", async () => {
    const b = await boot(queue(() => ok()));
    await vi.waitFor(() => expect(b.state()).toBe("live"));
    b.timers.length = 0;
    b.t.clock.t += 60000;
    b.t.visible("hidden");
    b.t.doc.dispatchEvent(new Event("visibilitychange"));
    b.t.visible("visible");
    b.t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(b.asked()).toBe(1);
    expect(b.timers.filter(Boolean).map((x) => x.ms)).toContain(WX_REFRESH_MS - 60000);
    b.t.clock.t += WX_REFRESH_MS;
    b.t.visible("hidden");
    b.t.doc.dispatchEvent(new Event("visibilitychange"));
    b.t.visible("visible");
    b.t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(b.asked()).toBe(2);
  });
});
