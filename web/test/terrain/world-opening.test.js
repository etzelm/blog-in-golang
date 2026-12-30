// The opening: once a visit the sky runs from the last sunrise to this minute.
// It gives way to the visitor, to a slow machine and to a hidden page, and what
// the scene still has to load waits for its end and is then asked for once.
import { afterEach, describe, expect, it, vi } from "vitest";
import { sweepSeen } from "../../../blog/public/js/terrain/world.js";
import { sweepFrom, SWEEP_MS, SWEEP_BY_MS } from "../../../blog/public/js/terrain/anim.js";
import { build, fakePast, withPast, MARKUP, start } from "./harness.js";
import { bin } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse("2026-12-28T22:14:00Z"); // 2:14 PM in Bend
const NIGHT = Date.parse("2026-12-29T06:00:00Z"); // 10 PM
const HTML = withPast(MARKUP).replace('data-world-animate="0"', 'data-world-animate="1" data-world-sweep="1" data-world-weather="1" data-world-water="/t/water.bin" data-world-land-src="/t/landcover.bin" data-stars-src="/t/stars.bin" data-milkyway-src="/t/milkyway.bin" data-world-lights="/t/lights.bin"')
  .replace("<p data-world-hud></p>", '<p data-world-time></p><p data-world-hud></p><button data-world-time-mode hidden>Time machine</button><button data-world-pause aria-pressed="false" hidden>Pause</button>');
const file = (name) => () => Promise.resolve({ arrayBuffer: async () => bin(name) });
const OVER = { "/t/water.bin": file("water.bin"), "/t/landcover.bin": file("landcover.bin"), "/t/stars.bin": file("stars.bin"), "/t/milkyway.bin": file("milkyway.bin"), "/t/lights.bin": file("lights.bin"), "/api/weather": () => Promise.reject(new Error("offline")) };
const memory = (init = {}) => { const m = { ...init }; return { m, getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } }; };

class FakePO {
  static supportedEntryTypes = ["longtask"];
  static made = 0;
  constructor() { FakePO.made++; }
  observe() {}
  disconnect() {}
}

async function boot(o = {}) {
  FakePO.made = 0;
  const t = build({ html: HTML, ...o, fetchOver: { ...OVER, ...o.fetchOver } });
  const wall = { ms: o.wall ?? NOW };
  t.win.Date = { now: () => wall.ms };
  t.win.PerformanceObserver = FakePO;
  t.win.AbortController = AbortController;
  t.win.sessionStorage = o.session ?? memory();
  // the five minute weather refresh never fires here
  const short = t.win.setTimeout;
  t.win.setTimeout = (f, ms) => (ms < 60000 ? short(f, ms) : 0);
  t.win.clearTimeout = () => {};
  if (o.before) o.before(t);
  const past = fakePast();
  const w = await start(t.root, t.win, past.load);
  return { ...t, w, st: w.state, wall, past };
}
const opening = (t) => t.root.dataset.worldOpening;
const probe = (t) => { t.frame(1100); t.run(9); };
const HEAVY = ["/t/core.bin", "/t/water.bin", "/t/landcover.bin"];
const heavy = (t) => t.requests.map((r) => r[0]).filter((u) => HEAVY.includes(u));
const asked = (t, u) => t.requests.filter((r) => r[0] === u).length;
const RISE = sweepFrom(NOW);
const near = (a, b) => expect(Math.abs(a - b)).toBeLessThan(10001);
const clockText = (t) => t.doc.querySelector("p[data-world-time]").textContent;
const vis = (t, v) => { t.visible(v); t.doc.dispatchEvent(new Event("visibilitychange")); };

describe("the opening", () => {
  // Mitchell, Dec 30, of a page that opened on a night by day: "that doesnt
  // seem right". A sky that starts at sunrise would look like the same fault
  it("is switched off: the first picture is this minute's", async () => {
    const t = await boot({ html: HTML.replace(' data-world-sweep="1"', "") });
    expect(opening(t)).toBe("off");
    t.frame(1100);
    near(t.st.skyMs, NOW);
    probe(t);
    near(t.st.skyMs, NOW);
    expect(opening(t)).toBe("off");
  });

  it("waits at sunrise, runs to this minute in SWEEP_MS, and is over", async () => {
    const t = await boot();
    expect(opening(t)).toBe("wait");
    t.frame(1100);
    near(t.st.skyMs, RISE);
    t.run(8);
    expect(opening(t)).toBe("wait");
    near(t.st.skyMs, RISE);
    t.run(1);
    expect(opening(t)).toBe("on");
    const from = t.clock.t;
    let last = t.st.skyMs;
    while (opening(t) === "on" && t.clock.t - from < 2 * SWEEP_MS) {
      expect(clockText(t)).toBe("Bend 2:14 PM, sun 17° above the horizon");
      t.run(1, 30);
      expect(t.st.skyMs).toBeGreaterThanOrEqual(last);
      last = t.st.skyMs;
    }
    expect(opening(t)).toBe("played");
    expect(t.clock.t - from).toBeGreaterThanOrEqual(SWEEP_MS);
    expect(t.clock.t - from).toBeLessThan(SWEEP_MS + 60);
    near(t.st.skyMs, NOW);
    // from here on the sky follows the clock
    t.wall.ms += 20 * 60000;
    t.fire("scroll");
    t.run(2, 30);
    near(t.st.skyMs, t.wall.ms);
    expect(clockText(t)).toMatch(/^Bend 2:34 PM/);
  });

  it("asks for the weather at once, and for the rest once, when it is over", async () => {
    const t = await boot();
    expect(asked(t, "/api/weather")).toBe(0);
    probe(t);
    expect([opening(t), asked(t, "/api/weather"), heavy(t), FakePO.made]).toEqual(["on", 1, [], 0]);
    t.run(40, 30);
    await t.settle();
    expect([opening(t), heavy(t)]).toEqual(["on", []]);
    t.run(100, 30);
    expect(opening(t)).toBe("played");
    expect([heavy(t), FakePO.made]).toEqual([HEAVY, 1]);
    t.fire("scroll");
    t.fire("keydown", {});
    t.run(200, 30);
    await t.settle();
    expect([heavy(t), FakePO.made, asked(t, "/api/weather")]).toEqual([HEAVY, 1, 1]);
  });

  it("holds back the maps of the night, but not the stars, while it runs", async () => {
    const t = await boot({ wall: NIGHT });
    probe(t);
    for (let i = 0; i < 200 && opening(t) === "on"; i++) {
      expect([asked(t, "/t/milkyway.bin"), asked(t, "/t/lights.bin")]).toEqual([0, 0]);
      t.run(1, 30);
    }
    expect([opening(t), asked(t, "/t/stars.bin")]).toEqual(["played", 1]);
    t.run(3, 30);
    expect([asked(t, "/t/milkyway.bin"), asked(t, "/t/lights.bin")]).toEqual([1, 1]);
  });

  it("does not time frames for the quality while it runs", async () => {
    const t = await boot();
    probe(t);
    const n = t.calls("readPixels").length;
    t.run(60, 30);
    expect(opening(t)).toBe("on");
    expect(t.calls("readPixels").length).toBe(n);
  });

  it("plays once a visit", async () => {
    const session = memory();
    const a = await boot({ session });
    expect(session.m["terrain-opening"]).toBeUndefined();
    probe(a);
    expect(session.m["terrain-opening"]).toBe("1");
    const b = await boot({ session });
    expect(opening(b)).toBe("seen");
    b.frame(1100);
    near(b.st.skyMs, NOW);
    // another visit is another session
    expect(opening(await boot())).toBe("wait");
  });

  it("counts as seen where the session cannot be kept", () => {
    expect(sweepSeen({ sessionStorage: { getItem: () => { throw new Error("blocked"); } } })).toBe(true);
    expect(sweepSeen({})).toBe(true);
    expect(sweepSeen({ sessionStorage: memory() })).toBe(false);
    expect(sweepSeen({ sessionStorage: memory() }, true)).toBe(true);
  });
});

describe("no opening", () => {
  const nav = { hardwareConcurrency: 8, deviceMemory: 8, connection: {} };
  it.each([
    ["pinned", "a pinned page", { store: { "terrain-freeze": JSON.stringify({ y: 1, animate: true }) } }],
    ["pinned", "a page without animation", { html: HTML.replace('data-world-animate="1"', 'data-world-animate="0"') }],
    ["paused", "paused before", { store: { "terrain-anim": "paused" } }],
    ["hidden", "opened in the background", { before: (t) => t.visible("hidden") }],
    ["reading", "touched while it loaded", { navigator: { ...nav, userActivation: { hasBeenActive: true } } }],
    ["reading", "scrolled while it loaded", { before: (t) => { t.win.scrollY = 300; } }],
    ["reading", "a link into the page", { before: (t) => { t.win.location = { hash: "#experience" }; } }],
    ["late", "long after the page", { now: SWEEP_BY_MS + 1 }],
    ["sunrise", "just after sunrise", { wall: RISE + 30 * 60000 }],
  ])("%s: %s", async (why, _, o) => {
    const t = await boot(o);
    expect(opening(t)).toBe(why);
    expect(t.st.sweep).toBe("");
    if (why === "hidden") t.visible("visible");
    t.frame(Math.max(1100, t.clock.t + 16));
    if (t.st.anim) near(t.st.skyMs, t.wall.ms);
    t.run(9);
    // nothing waits: all of it is asked for after the probe, once
    if (why !== "pinned") expect(heavy(t)).toEqual(HEAVY);
    expect(opening(t)).toBe(why);
    expect(t.win.sessionStorage.m["terrain-opening"]).toBeUndefined();
  });

  it("starts for a visitor whose browser says that nothing was pressed", async () => {
    expect(opening(await boot({ navigator: { ...nav, userActivation: { hasBeenActive: false } }, before: (t) => { t.win.location = { hash: "" }; } }))).toBe("wait");
    // and one whose window says nothing about itself
    expect(opening(await boot({ before: (t) => { t.win.navigator = undefined; } }))).toBe("wait");
  });

  it.each([
    ["frames over 8 ms", { syncCost: 9 }],
    ["the lowest tier", { store: { "terrain-quality": "low" } }],
  ])("goes to the present after the probe: %s", async (_, o) => {
    const t = await boot(o);
    expect(opening(t)).toBe("wait");
    probe(t);
    expect(opening(t)).toBe("slow");
    t.run(1, 30);
    near(t.st.skyMs, NOW);
    expect(asked(t, "/api/weather")).toBe(1);
    expect(asked(t, "/t/water.bin")).toBe(1);
    // its first frames showed the sunrise: not again in this visit
    expect(t.win.sessionStorage.m["terrain-opening"]).toBe("1");
  });
});

describe("gives way", () => {
  it.each(["scroll", "keydown", "wheel", "pointerdown"])("to a %s, in a quarter of a second", async (type) => {
    const t = await boot();
    probe(t);
    t.run(20, 30);
    expect(opening(t)).toBe("on");
    const was = t.st.skyMs;
    expect(was).toBeLessThan(NOW - 3600000);
    t.fire(type, t.ptr());
    expect([opening(t), t.st.timeFrom, t.st.timeEase]).toEqual(["cut", was, 250]);
    expect(heavy(t)).toEqual(HEAVY);
    t.run(1, 100);
    expect(t.st.skyMs).toBeGreaterThan(was);
    expect(t.st.skyMs).toBeLessThan(NOW);
    t.run(3, 60);
    near(t.st.skyMs, NOW);
    // later input is ordinary input
    t.fire(type, t.ptr());
    t.run(100, 30);
    expect([opening(t), heavy(t)]).toEqual(["cut", HEAVY]);
  });

  it("while it still waits for the probe, and then loads after the probe, once", async () => {
    const t = await boot();
    t.frame(1100);
    t.run(3);
    t.fire("keydown", {});
    expect([opening(t), heavy(t)]).toEqual(["cut", []]);
    t.run(20, 60);
    near(t.st.skyMs, NOW);
    expect([opening(t), heavy(t)]).toEqual(["cut", HEAVY]);
  });

  it("before the first frame: that one already shows the present", async () => {
    const t = await boot();
    t.fire("wheel", {});
    expect(opening(t)).toBe("cut");
    t.frame(1100);
    near(t.st.skyMs, NOW);
  });

  it("to the time machine, at once", async () => {
    const t = await boot();
    probe(t);
    t.run(20, 30);
    const o = await t.past.open(t);
    expect(opening(t)).toBe("cut");
    t.run(1, 30);
    near(t.st.skyMs, NOW);
    expect(o).not.toBeNull();
  });

  it("to a page that hides: back again it shows the present", async () => {
    const t = await boot();
    probe(t);
    t.run(20, 30);
    vis(t, "hidden");
    expect([opening(t), heavy(t)]).toEqual(["cut", HEAVY]);
    expect(t.frame()).toBe(false);
    vis(t, "visible");
    t.run(1, 30);
    near(t.st.skyMs, NOW);
  });

  it("to three slow frames in a row, not to two", async () => {
    const t = await boot();
    probe(t);
    t.run(2, 30);
    for (let i = 0; i < 3; i++) {
      t.run(2, 100);
      t.run(1, 30);
    }
    expect(opening(t)).toBe("on");
    t.run(2, 100);
    expect(opening(t)).toBe("on");
    t.run(1, 100);
    expect(opening(t)).toBe("slow");
    t.run(1, 30);
    near(t.st.skyMs, NOW);
    expect(heavy(t)).toEqual(HEAVY);
  });

  it("to the end of the scene: nothing more is asked for", async () => {
    const a = await boot();
    probe(a);
    a.run(10, 30);
    a.w.stop("context-lost");
    a.fire("keydown", {});
    expect(heavy(a)).toEqual([]);
    // the scene ends between the opening's end and the loading
    const b = await boot();
    probe(b);
    b.run(10, 30);
    let later;
    b.win.setTimeout = (f) => { later = f; return 1; };
    b.fire("wheel", {});
    b.w.stop("context-lost");
    later();
    expect(heavy(b)).toEqual([]);
  });
});

describe("a pinned page that asks for it (e2e)", () => {
  it("plays it however late and slow the machine is", async () => {
    const t = await boot({ now: SWEEP_BY_MS + 5000, store: { "terrain-freeze": JSON.stringify({ y: 1, animate: true, opening: true }) } });
    expect(opening(t)).toBe("wait");
    const step = (dt) => { t.fire("focus", { type: "focus" }); t.run(1, dt); };
    for (let i = 0; i < 10; i++) step(16);
    expect(opening(t)).toBe("on");
    for (let i = 0; i < 5; i++) step(200);
    expect(opening(t)).toBe("on");
    for (let i = 0; i < 10; i++) step(200);
    expect(opening(t)).toBe("played");
  });

  // seen once in the Studio's checks: a frame that fell inside the short ease was
  // the last one for a while, and the clock stood at 11:39 for a page of 12:03
  it("a key ends it with the very next frame", async () => {
    const t = await boot({ store: { "terrain-freeze": JSON.stringify({ y: 1, animate: true, opening: true }) } });
    t.run(2, 16);
    t.fire("keydown", { type: "keydown", key: "Tab" });
    expect(opening(t)).toBe("cut");
    t.run(1, 16);
    near(t.st.skyMs, NOW);
  });
});
