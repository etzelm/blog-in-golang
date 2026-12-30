// A fake page and window for driving world.js start() end to end.
import { layer, fronts, ACTIVE_MIN } from "../../../blog/public/js/terrain/record.js";
import { vi } from "vitest";
import { bin, peaksDoc } from "./data.js";
import { mockGL } from "./mockgl.js";
import { start as startScene } from "../../../blog/public/js/terrain/world.js";

window.__SITE_NO_AUTO_INIT__ = true;
const { startOnShow, longTasks } = await import("../../../blog/public/js/fx.js");
// as fx.js runs it: a page kept for the back button starts a new scene
// (load: a stand-in for the time machine's module, see fakePast)
export const start = (root, win, load) => startScene(root, win, {
  rest: () => startOnShow(root, win, () => start(root, win, load)),
  load,
  longTasks: (seen) => longTasks(win, seen),
});

export const PEAKS = peaksDoc().peaks;

export const MARKUP = `
<div class="world">
  <ul class="world-peaks">${PEAKS.filter((p) => p.kind === "summit").map((p) => `<li class="peak" data-peak="${p.id}"><button class="peak-btn">${p.name}</button></li>`).join("")}</ul>
  <ol class="world-wps"></ol>
  <p data-world-hud></p>
  <button data-explore aria-pressed="false">Explore the terrain</button>
  <button data-world-reset hidden>Reset view</button>
</div>
<header class="site-header"><a href="#top">home</a></header>
<section data-hero data-shot="hero" data-world-animate="0" data-world-wide="/t/wide.bin" data-world-wide-small="/t/wide-small.bin" data-world-core="/t/core.bin" data-world-core-small="/t/core-small.bin" data-world-peaks="/t/peaks.json"><h1 class="hero-title">Hi</h1><div id="gap">open</div></section>
<section class="section" data-shot="education"><p>edu</p></section>
<section class="section" data-shot="about"><p>about</p></section>
<section class="section" data-shot="skills"><p>skills</p></section>
<section class="section" data-shot="writing"><p>writing</p></section>
<ul class="timeline">
  <li id="job-0" class="tl-item" data-waypoint><div class="tl-title">Staff Engineer</div><div class="tl-dates">2022 - Present</div>
    <button data-map-wp>Show on the map</button>
    <ul><li id="job-1" data-waypoint><h4>Tech Lead</h4><span class="tl-sub-dates">2023</span><button data-map-wp>Show</button></li></ul></li>
  <li id="job-2" class="tl-item" data-waypoint><div class="tl-title">Engineer</div><div class="tl-dates">Present</div><button data-map-wp>Show</button></li>
  <li id="job-3" class="tl-item" data-waypoint><div class="tl-dates">2015 to 2019</div><button data-map-wp>Show</button></li>
  <li id="job-4" class="tl-item" data-waypoint><div class="tl-title">Intern</div><button data-map-wp>Show</button></li>
</ul>
<figure class="route-strip"><svg data-route-profile viewBox="0 0 600 64"><path d=""></path></svg></figure>
`;

// the bare minimum: no hud, buttons, strip or marker list
export const BARE = MARKUP
  .replace(/<ol class="world-wps"><\/ol>/, "")
  .replace(/<p data-world-hud><\/p>/, "")
  .replace(/<button data-explore[^]*?<\/button>/, "")
  .replace(/<button data-world-reset[^]*?<\/button>/, "")
  .replace(/<figure[^]*<\/figure>/, "");

// a page with the time machine: its panel, the line of readings and the
// addresses of the module and of the recorded days
export const withPast = (html) => html
  .replace("<p data-world-hud></p>", '<div class="world-past" data-world-past role="group" aria-label="Time machine" hidden></div><div data-world-now hidden></div><p data-world-hud></p>')
  .replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-moments-src="/t/moments.js" data-world-moments="/t/moments/index.json"');

// a stand-in for moments.js, handed to start() as its loader: after open()
// (a press of the page's button) o is what world.js gave the panel
export function fakePast() {
  const m = { o: null, loads: [] };
  m.load = async (u) => {
    m.loads.push(u);
    return { layer, fronts, ACTIVE_MIN, open: (o) => { m.o = o; return { close: () => o.closed(), drop: () => { o.panel.hidden = true; o.panel.replaceChildren(); } }; } };
  };
  m.open = async (t) => {
    t.doc.querySelector("[data-world-time-mode]").click();
    await t.settle();
    return m.o;
  };
  return m;
}

const copy = (name) => bin(name).slice(0);

export const FILES = {
  "/t/wide.bin": "terrain-wide-small.bin",
  "/t/wide-small.bin": "terrain-wide-small.bin",
  "/t/core.bin": "terrain-core-small.bin",
  "/t/core-small.bin": "terrain-core-small.bin",
};

export function fetcher(requests, over = {}) {
  return (u, opts) => {
    requests.push([u, opts]);
    if (over[u]) return over[u](opts);
    if (u === "/t/peaks.json") return Promise.resolve({ json: async () => peaksDoc() });
    return Promise.resolve({ arrayBuffer: async () => copy(FILES[u]) });
  };
}

// layout: tops of the [data-shot] sections and the waypoints, in document order
export const TOPS = { hero: [0, 800], education: [800, 600], about: [1400, 600], skills: [2000, 600], writing: [2600, 600] };
export const WP_TOP = (p) => 3300 + 400 * p;
export const WP_H = 300;

export function build(o = {}) {
  const doc = document.implementation.createHTMLDocument("t");
  doc.body.innerHTML = o.html ?? MARKUP;
  const root = doc.querySelector("[data-hero]");
  const rects = new Map();
  doc.querySelectorAll("[data-shot]").forEach((el) => rects.set(el, TOPS[el.dataset.shot]));
  doc.querySelectorAll("[data-waypoint]").forEach((el, p) => rects.set(el, [WP_TOP(p), WP_H]));
  Element.prototype.getBoundingClientRect = function () {
    const r = rects.get(this);
    return r ? { top: r[0], height: r[1], left: 0, width: 100, right: 100, bottom: r[0] + r[1] } : { top: 0, height: 0, left: 0, width: 0, right: 0, bottom: 0 };
  };

  const clock = { t: o.now ?? 1000 };
  const requests = [];
  const delays = [];
  // timers run at once, except those of o.hold ms: they wait here for the test
  const timers = [];
  const handlers = {};
  const gl = o.gl === null ? null : mockGL({ onSync: () => { clock.t += o.syncCost ?? 0; }, ...o.glOpts });
  const gl1 = o.gl1 ?? false;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((kind) => (kind === "webgl2" ? gl : kind === "webgl" && gl1 ? {} : null));

  const media = { "(pointer: fine)": true, ...o.media };
  const ros = [];
  class FakeRO {
    constructor(cb) { this.cb = cb; this.observed = []; this.disconnected = false; ros.push(this); }
    observe(el) { this.observed.push(el); }
    disconnect() { this.disconnected = true; }
  }
  const raf = { cb: null, id: 0 };
  const hook = { onTimeout: null };
  const store = o.store ?? {};
  const win = {
    innerWidth: o.width ?? 1280,
    innerHeight: o.height ?? 800,
    scrollY: 0,
    devicePixelRatio: o.dpr ?? 2,
    navigator: o.navigator ?? { hardwareConcurrency: 8, deviceMemory: 8, connection: {} },
    matchMedia: o.noMatchMedia ? undefined : (q) => ({ matches: !!media[q] }),
    fetch: fetcher(requests, o.fetchOver),
    MutationObserver: window.MutationObserver,
    ResizeObserver: FakeRO,
    performance: { now: () => clock.t },
    requestAnimationFrame: (cb) => { raf.cb = cb; return ++raf.id; },
    cancelAnimationFrame: vi.fn(() => { raf.cb = null; }),
    clearTimeout: () => {},
    setTimeout: (f, ms) => { delays.push(ms); if (hook.onTimeout) { const h = hook.onTimeout; hook.onTimeout = null; h(); } if (o.hold === ms) return timers.push({ ms, fn: f }); f(); return 0; },
    clearTimeout: () => {},
    localStorage: o.noStorage ? undefined : { getItem: (k) => (k in store ? store[k] : null) },
    addEventListener: (type, fn, opts) => { (handlers[type] ||= []).push({ fn, once: !!(opts && opts.once) }); },
    removeEventListener: (type, fn) => { handlers[type] = (handlers[type] || []).filter((h) => h.fn !== fn); },
  };
  if (o.noFetch) win.fetch = undefined;
  if (o.theme) doc.documentElement.dataset.theme = o.theme;
  let visibility = "visible";
  Object.defineProperty(doc, "visibilityState", { get: () => visibility, configurable: true });

  const fire = (type, ev = {}) => {
    for (const h of [...(handlers[type] || [])]) {
      if (h.once) win.removeEventListener(type, h.fn);
      h.fn(ev);
    }
  };
  const at = { now: o.now ?? 1000 };
  // run the pending animation frame at `now` (the clock follows)
  const frame = (now = at.now, clk = now) => {
    const cb = raf.cb;
    raf.cb = null;
    if (!cb) return false;
    at.now = now;
    clock.t = clk;
    cb(now);
    return true;
  };
  // run up to n frames, dt ms apart; returns how many ran
  const run = (n, dt = 16) => {
    let ran = 0;
    for (let i = 0; i < n && raf.cb; i++) {
      frame(at.now + dt);
      ran++;
    }
    return ran;
  };
  const scrollTo = (y) => { win.scrollY = y; fire("scroll"); };
  const calls = (name) => (gl ? gl.calls.filter((c) => c[0] === name) : []);
  const ptr = (over = {}) => ({ pointerId: 1, clientX: 100, clientY: 100, timeStamp: 0, pointerType: "mouse", shiftKey: false, button: 0, target: root.querySelector("#gap"), ...over });
  return {
    doc, root, win, gl, clock, requests, delays, timers, handlers, fire, frame, run, scrollTo, calls, ptr, ros, raf, hook, at, rects,
    visible: (v) => { visibility = v; },
    settle: () => new Promise((r) => setTimeout(r, 0)),
    // the waypoint item for route index i (document order is reversed)
    wp: (i) => doc.querySelectorAll("[data-waypoint]")[doc.querySelectorAll("[data-waypoint]").length - 1 - i],
    // scrollY that puts the camera exactly on the anchor of waypoint i
    climbY: (i) => WP_TOP(doc.querySelectorAll("[data-waypoint]").length - 1 - i) + WP_H * 0.35 - (win.innerHeight * 0.5),
  };
}
