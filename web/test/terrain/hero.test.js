import { describe, expect, it, vi } from "vitest";
import {
  themeOf, freezeOf, fmtFt, glowAt, scrollProgress, compose, start, TAKEOVER_MS, HEADER_PX,
} from "../../../blog/public/js/terrain/hero.js";
import { scene } from "../../../blog/public/js/terrain/scene.js";
import { mockGL, readBin, peaksDoc } from "./helpers.js";

describe("small helpers", () => {
  it("themeOf", () => {
    const doc = document.implementation.createHTMLDocument("t");
    expect(themeOf(doc)).toBe("dark");
    doc.documentElement.dataset.theme = "light";
    expect(themeOf(doc)).toBe("light");
    doc.documentElement.dataset.theme = "weird";
    expect(themeOf(doc)).toBe("dark");
  });

  it("freezeOf reads the stored moment and tolerates bad data", () => {
    const store = (raw) => ({ localStorage: { getItem: (k) => (k === "terrain-freeze" ? raw : null) } });
    expect(freezeOf(store('{"s":0.5}'))).toEqual({ s: 0.5 });
    expect(freezeOf(store(null))).toBeNull();
    expect(freezeOf(store("{nope"))).toBeNull();
    expect(freezeOf({ localStorage: { getItem() { throw new Error("denied"); } } })).toBeNull();
    expect(freezeOf({})).toBeNull();
  });

  it("fmtFt groups thousands", () => {
    expect(fmtFt(10049.4)).toBe("10,049");
    expect(fmtFt(900)).toBe("900");
  });

  it("glowAt swells and settles", () => {
    expect(glowAt(0)).toBe(0);
    expect(glowAt(1.2)).toBeGreaterThan(0.5);
    expect(glowAt(1.2)).toBeLessThanOrEqual(0.85);
    expect(glowAt(10)).toBe(0);
  });

  it("scrollProgress is 0 on screen and 1 at the header", () => {
    expect(scrollProgress({ bottom: 900 }, 800)).toBe(0);
    expect(scrollProgress({ bottom: HEADER_PX }, 800)).toBe(1);
    expect(scrollProgress({ bottom: -50 }, 800)).toBe(1);
    expect(scrollProgress({ bottom: 432 }, 800)).toBeCloseTo((800 - 432) / (800 - HEADER_PX));
    expect(scrollProgress({ bottom: 0 }, 10)).toBe(1);
  });
});

describe("compose", () => {
  const sc = scene(peaksDoc().peaks);
  const light = [0, 1, 0];

  it("frames a wide hero", () => {
    const c = compose(sc, { w: 1440, h: 600 }, { s: 0, load: 1, time: 3, px: 0.2, py: 0.1, glow: 0.4 }, 2, light);
    expect(c.f.shiftY).toBeCloseTo(0.2 - 0.5);
    expect(c.mvp).toBe(c.u.mvp);
    expect(c.u).toMatchObject({ exag: sc.exag, base: sc.base, fade: 1, glow: 0.4, light, snowKm: sc.snowKm, fog: [40, 90], near: [8, 30], point: 4.4, dpr: 2, contour: 50 });
    expect(c.u.horizon).toBeCloseTo(0.5 + c.f.shiftY);
  });

  it("frames a narrow hero with the narrow aim and fov", () => {
    const c = compose(sc, { w: 400, h: 600 }, {}, 1, light);
    expect(c.f.shiftY).toBeCloseTo(0.22 - 0.5);
    expect(c.f.target[0]).toBe(sc.aimNarrow[0]);
    expect(c.u.glow).toBe(0);
    expect(c.u.point).toBeCloseTo(2.2);
    const wide = compose(sc, { w: 400, h: 600 }, { load: 0 }, 1, light);
    expect(wide.f.fade).toBe(0);
  });

  it("is deterministic", () => {
    const a = compose(sc, { w: 1440, h: 600 }, { s: 0.4, time: 7 }, 1, light);
    const b = compose(sc, { w: 1440, h: 600 }, { s: 0.4, time: 7 }, 1, light);
    expect(Array.from(a.mvp)).toEqual(Array.from(b.mvp));
  });
});

// ---------- start(): a fake browser ----------

const PEAKS = peaksDoc().peaks;
const SUMMITS = PEAKS.filter((p) => p.kind === "summit");

function setup(o = {}) {
  const clock = { t: 0 };
  const gl = mockGL({ onReadPixels: () => { clock.t += o.cost ?? 1; } });
  const doc = document.implementation.createHTMLDocument("t");
  // every summit but the last has a label element: the last one exercises the missing-element path
  const spans = SUMMITS.slice(0, -1).map((p) => `<span data-peak="${p.id}"></span>`).join("");
  doc.body.innerHTML = `<section data-terrain-src="x" data-terrain-grid="/main.bin" data-terrain-grid-small="/small.bin" data-terrain-peaks="/peaks.json"${o.style ? ` data-terrain-style="${o.style}"` : ""}><div class="terrain">${spans}</div></section>`;
  if (o.theme) doc.documentElement.dataset.theme = o.theme;
  const root = doc.querySelector("section");
  const wrap = doc.querySelector(".terrain");
  const size = { w: o.w ?? 1440, h: o.h ?? 600, bottom: 600 };
  Object.defineProperty(wrap, "clientWidth", { get: () => size.w });
  Object.defineProperty(wrap, "clientHeight", { get: () => size.h });
  wrap.getBoundingClientRect = () => ({ bottom: size.bottom });
  let vis = "visible";
  Object.defineProperty(doc, "visibilityState", { get: () => vis });

  const mode = o.mode ?? "gl2";
  const create = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = create(tag);
    if (tag === "canvas") {
      el.getContext = (name) => {
        if (mode === "gl2") return name === "webgl2" ? gl : null;
        if (mode === "gl1") return name === "webgl" ? gl : null;
        return null;
      };
    }
    return el;
  };

  const queue = [];
  let rafId = 0;
  const mm = { "(pointer: fine)": true, ...(o.mm || {}) };
  const instances = { io: [], ro: [] };
  class FakeObs {
    constructor(cb) { this.cb = cb; this.disconnected = 0; this.observed = []; }
    observe(n) { this.observed.push(n); }
    disconnect() { this.disconnected++; }
  }
  class IO extends FakeObs { constructor(cb) { super(cb); instances.io.push(this); } }
  class RO extends FakeObs { constructor(cb) { super(cb); instances.ro.push(this); } }
  const fetch = vi.fn((url) => Promise.resolve({
    arrayBuffer: async () => readBin(url === "/small.bin" ? "terrain-small.bin" : "terrain-main.bin"),
    json: async () => peaksDoc(),
  }));
  const win = Object.assign(new EventTarget(), {
    navigator: { hardwareConcurrency: 8, deviceMemory: 8 },
    fetch,
    IntersectionObserver: IO,
    ResizeObserver: RO,
    requestAnimationFrame: vi.fn((cb) => { queue.push({ id: ++rafId, cb }); return rafId; }),
    cancelAnimationFrame: vi.fn((id) => { const i = queue.findIndex((q) => q.id === id); if (i >= 0) queue.splice(i, 1); }),
    performance: { now: () => clock.t },
    innerWidth: 1440,
    innerHeight: 800,
    devicePixelRatio: o.dpr ?? 2,
    localStorage: { getItem: (k) => (k === "terrain-freeze" ? o.freeze ?? null : null) },
  });
  if (!o.noMatchMedia) win.matchMedia = (q) => ({ matches: !!mm[q] });
  if (o.navigator) win.navigator = o.navigator;
  const flush = (dt = 16) => {
    clock.t += dt;
    for (const q of queue.splice(0)) q.cb(clock.t);
  };
  const frames = (n, dt) => { for (let i = 0; i < n; i++) flush(dt); };
  const setVis = (v) => { vis = v; doc.dispatchEvent(new Event("visibilitychange")); };
  const canvas = () => wrap.querySelector("canvas");
  return { clock, gl, doc, root, wrap, size, win, queue, flush, frames, setVis, canvas, instances, fetch };
}

const begin = async (o) => {
  const e = setup(o);
  e.handle = await start(e.root, e.win);
  return e;
};
const labelsOn = (e) => Array.from(e.wrap.querySelectorAll(".is-on"));

describe("start: static decisions", () => {
  it("stays static with reduced motion and never touches the network", async () => {
    const e = setup({ mm: { "(prefers-reduced-motion: reduce)": true } });
    expect(await start(e.root, e.win)).toBeNull();
    expect(e.root.dataset.terrain).toBe("static");
    expect(e.root.dataset.terrainReason).toBe("reduced-motion");
    expect(e.fetch).not.toHaveBeenCalled();
    expect(e.canvas()).toBeNull();
  });

  it("uses the global window by default", async () => {
    const e = setup();
    const prev = window.matchMedia;
    window.matchMedia = () => ({ matches: true });
    try {
      expect(await start(e.root)).toBeNull();
    } finally {
      window.matchMedia = prev;
    }
    expect(e.root.dataset.terrainReason).toBe("reduced-motion");
  });

  it("stays static without webgl", async () => {
    const e = await begin({ mode: "none" });
    expect(e.handle).toBeNull();
    expect(e.root.dataset.terrainReason).toBe("no-webgl");
  });
});

describe("start: live path", () => {
  it("fetches the main grid, waits for the takeover, then goes live", async () => {
    const e = await begin();
    expect(e.root.dataset.terrain).toBeUndefined();
    expect(e.fetch).toHaveBeenCalledWith("/main.bin", { priority: "low" });
    expect(e.fetch).toHaveBeenCalledWith("/peaks.json", { priority: "low" });
    expect(e.root.dataset.terrainReason).toBe("webgl2");
    const c = e.canvas();
    expect(c.className).toBe("terrain-canvas");
    expect(c.getAttribute("aria-hidden")).toBe("true");
    expect(e.wrap.firstChild).toBe(c);
    expect(c.width).toBe(2880);
    expect(c.height).toBe(1200);

    // before TAKEOVER_MS nothing is drawn, the loop keeps polling
    e.frames(3, 100);
    expect(e.clock.t).toBeLessThan(TAKEOVER_MS);
    expect(e.gl.count("drawElements")).toBe(0);
    expect(e.root.dataset.terrain).toBeUndefined();
    expect(e.queue).toHaveLength(1);

    e.clock.t = TAKEOVER_MS;
    e.flush();
    expect(e.root.dataset.terrain).toBe("live");
    expect(e.gl.count("drawElements")).toBe(2);
    expect(e.gl.count("readPixels")).toBe(1);
    expect(e.handle.state.t0).toBeGreaterThan(0);

    // 12 probe frames, then plain frames without readback
    e.frames(14);
    expect(e.gl.count("readPixels")).toBe(12);
    expect(e.root.dataset.terrainFrameMs).toBe("1.00");
    expect(e.root.dataset.terrainDrawMs).toBeDefined();
    expect(e.root.dataset.terrain).toBe("live");
    expect(e.canvas()).not.toBeNull();
    expect(e.queue).toHaveLength(1);
  });

  it("picks the small grid on narrow screens and honours the style and coarse pointers", async () => {
    const e = await begin({ w: 500, h: 600, style: "contour", mode: "gl1", mm: { "(pointer: coarse)": true, "(pointer: fine)": false } });
    expect(e.fetch).toHaveBeenCalledWith("/small.bin", { priority: "low" });
    expect(e.root.dataset.terrainReason).toBe("webgl1");
    expect(e.canvas().width).toBe(750);
    e.clock.t = TAKEOVER_MS;
    e.flush();
    expect(e.gl.calls.find((c) => c[0] === "shaderSource")[2]).not.toContain("#version");
    expect(e.gl.calls.find((c) => c[0] === "uniform1f" && c[1] === "loc:uContour" && c[2] === 50)).toBeTruthy();
    expect(e.gl.count("drawElements")).toBe(1);
  });

  it("uses the small grid for a coarse pointer on a wide screen", async () => {
    const e = await begin({ mm: { "(pointer: coarse)": true } });
    expect(e.fetch).toHaveBeenCalledWith("/small.bin", { priority: "low" });
  });

  it("works without matchMedia on the window", async () => {
    const e = await begin({ noMatchMedia: true });
    expect(e.handle).not.toBeNull();
    e.win.dispatchEvent(new Event("pointermove"));
    expect(e.handle.state.tx).toBe(0);
  });

  it("draws the light theme", async () => {
    const e = await begin({ theme: "light" });
    e.clock.t = TAKEOVER_MS;
    e.flush();
    expect(e.gl.calls.find((c) => c[0] === "clearColor")).toEqual(["clearColor", 1, 1, 1, 1]);
  });
});

describe("start: slow first frame", () => {
  it("stops, disposes and removes the canvas", async () => {
    const e = await begin({ cost: 20 });
    e.clock.t = TAKEOVER_MS;
    e.flush();
    expect(e.root.dataset.terrain).toBe("live");
    e.frames(11);
    expect(e.root.dataset.terrain).toBe("static");
    expect(e.root.dataset.terrainReason).toBe("slow-first-frame");
    expect(e.root.dataset.terrainFrameMs).toBe("20.00");
    expect(e.canvas()).toBeNull();
    expect(e.gl.count("deleteBuffer")).toBe(6);
    expect(e.gl.count("deleteProgram")).toBe(5);
    expect(e.queue).toHaveLength(0);
    expect(e.instances.io[0].disconnected).toBe(1);
    expect(e.instances.ro[0].disconnected).toBe(1);
    // later page events are ignored and a second stop is harmless
    e.win.dispatchEvent(new Event("scroll"));
    e.win.dispatchEvent(new Event("pagehide"));
    expect(e.gl.count("deleteBuffer")).toBe(6);
    expect(e.queue).toHaveLength(0);
    expect(e.root.dataset.terrainReason).toBe("pagehide");
  });
});

describe("start: freeze", () => {
  it("draws at once, ignores a slow frame and skips pointer input", async () => {
    const e = await begin({ cost: 20, freeze: JSON.stringify({ s: 0.2, load: 1, time: 5, glow: 0.3 }) });
    e.flush(1);
    expect(e.root.dataset.terrain).toBe("live");
    e.frames(14);
    expect(e.root.dataset.terrain).toBe("live");
    expect(e.root.dataset.terrainFrameMs).toBe("20.00");
    e.win.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: 1440, clientY: 800 }));
    expect(e.handle.state.tx).toBe(0);
    expect(e.handle.state.px).toBe(0);
  });

  it("falls back to the default glow", async () => {
    const e = await begin({ freeze: JSON.stringify({ s: 0, load: 1, time: 0 }) });
    e.flush(1);
    expect(e.root.dataset.terrain).toBe("live");
  });
});

describe("start: labels", () => {
  it("toggles is-on and positions labels, then hides them when scrolled away", async () => {
    const e = await begin();
    e.clock.t = TAKEOVER_MS;
    e.frames(3);
    const on = labelsOn(e);
    expect(on.length).toBeGreaterThan(0);
    for (const el of on) {
      expect(el.style.transform).toMatch(/^translate\(-?[\d.]+px, -?[\d.]+px\)$/);
      expect(el.style.getPropertyValue("--lead")).toMatch(/^[\d.]+px$/);
    }
    e.size.bottom = 0;
    e.win.dispatchEvent(new Event("scroll"));
    expect(e.handle.state.s).toBe(1);
    e.frames(3);
    expect(labelsOn(e)).toHaveLength(0);
    e.size.bottom = 600;
    e.win.dispatchEvent(new Event("scroll"));
    e.frames(3);
    expect(labelsOn(e).length).toBeGreaterThan(0);
  });
});

describe("start: page events", () => {
  it("eases toward the pointer", async () => {
    const e = await begin();
    e.clock.t = TAKEOVER_MS;
    e.flush();
    e.win.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: 1440, clientY: 0 }));
    expect(e.handle.state.tx).toBe(1);
    expect(e.handle.state.ty).toBe(-1);
    e.frames(5);
    expect(e.handle.state.px).toBeGreaterThan(0);
    expect(e.handle.state.py).toBeLessThan(0);
  });

  it("ignores the pointer without a fine pointer", async () => {
    const e = await begin({ mm: { "(pointer: fine)": false } });
    e.win.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: 1440, clientY: 0 }));
    expect(e.handle.state.tx).toBe(0);
  });

  it("scroll updates the progress and restarts the loop", async () => {
    const e = await begin();
    e.size.bottom = 432;
    e.win.dispatchEvent(new Event("scroll"));
    expect(e.handle.state.s).toBeCloseTo((800 - 432) / (800 - HEADER_PX));
  });

  it("pauses while the tab is hidden", async () => {
    const e = await begin();
    e.clock.t = TAKEOVER_MS;
    e.flush();
    e.setVis("hidden");
    expect(e.handle.state.visible).toBe(false);
    e.flush();
    expect(e.queue).toHaveLength(0);
    e.setVis("visible");
    expect(e.handle.state.visible).toBe(true);
    expect(e.queue).toHaveLength(1);
  });

  it("pauses while off screen", async () => {
    const e = await begin();
    e.clock.t = TAKEOVER_MS;
    e.flush();
    const io = e.instances.io[0];
    expect(io.observed).toEqual([e.root]);
    io.cb([{ isIntersecting: true }, { isIntersecting: false }]);
    expect(e.handle.state.onscreen).toBe(false);
    e.flush();
    expect(e.queue).toHaveLength(0);
    io.cb([{ isIntersecting: true }]);
    expect(e.queue).toHaveLength(1);
  });

  it("resizes the canvas", async () => {
    const e = await begin();
    const ro = e.instances.ro[0];
    expect(ro.observed).toEqual([e.wrap]);
    e.size.w = 1000;
    e.size.h = 400;
    ro.cb();
    expect(e.canvas().width).toBe(2000);
    expect(e.canvas().height).toBe(800);
    expect(e.handle.state.w).toBe(1000);
  });

  it("handles a lost and restored context", async () => {
    const e = await begin();
    e.clock.t = TAKEOVER_MS;
    e.flush();
    expect(e.queue).toHaveLength(1);
    const lost = new Event("webglcontextlost", { cancelable: true });
    e.canvas().dispatchEvent(lost);
    expect(lost.defaultPrevented).toBe(true);
    expect(e.root.dataset.terrain).toBe("static");
    expect(e.root.dataset.terrainReason).toBe("context-lost");
    expect(e.win.cancelAnimationFrame).toHaveBeenCalled();
    expect(e.queue).toHaveLength(0);
    const before = e.gl.count("createProgram");
    e.canvas().dispatchEvent(new Event("webglcontextrestored"));
    expect(e.gl.count("createProgram")).toBe(before + 5);
    expect(e.root.dataset.terrain).toBe("live");
    expect(e.queue).toHaveLength(1);
    e.flush();
    expect(e.gl.count("drawElements")).toBeGreaterThan(2);
  });

  it("handles a context lost while no frame is queued", async () => {
    const e = await begin();
    e.clock.t = TAKEOVER_MS;
    e.flush();
    e.instances.io[0].cb([{ isIntersecting: false }]);
    e.flush();
    expect(e.queue).toHaveLength(0);
    e.win.cancelAnimationFrame.mockClear();
    e.canvas().dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(e.win.cancelAnimationFrame).not.toHaveBeenCalled();
    expect(e.root.dataset.terrainReason).toBe("context-lost");
  });

  it("stops on pagehide", async () => {
    const e = await begin();
    e.clock.t = TAKEOVER_MS;
    e.flush();
    e.win.dispatchEvent(new Event("pagehide"));
    expect(e.root.dataset.terrain).toBe("static");
    expect(e.root.dataset.terrainReason).toBe("pagehide");
    expect(e.canvas()).toBeNull();
    expect(e.win.cancelAnimationFrame).toHaveBeenCalled();
    expect(e.gl.count("deleteBuffer")).toBe(6);
    e.win.dispatchEvent(new Event("scroll"));
    e.setVis("visible");
    expect(e.queue).toHaveLength(0);
  });
});
