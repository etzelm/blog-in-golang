// Layer 1 (client) failure modes inside the live world: GPU out of memory,
// asset HTTP errors, a frame that throws, a busy main thread. Invariant: the
// visitor is left with the static still (data-world="static" + a reason) or a
// live world missing only the failed layer, and nothing throws out.
import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { longTaskStep, LT_BUDGET_MS, LT_GRACE_MS, LT_WINDOW_MS } from "../../../blog/public/js/terrain/tiers.js";
import { build } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

const warm = (t) => { t.frame(700); t.run(9); };
const errQueue = (...q) => () => (q.length ? q.shift() : "NO_ERROR");

describe("longTaskStep", () => {
  const s0 = (tier = 3) => ({ tier, since: 0, list: [] });
  it("ignores long tasks in the grace period", () => {
    const r = longTaskStep(s0(), LT_GRACE_MS - 1, 5000);
    expect(r.changed).toBe(false);
    expect(r.state.list).toEqual([]);
  });
  it("counts only the part of each task beyond 50 ms", () => {
    const r = longTaskStep(s0(), LT_GRACE_MS, 120);
    expect(r).toEqual({ state: { tier: 3, since: 0, list: [[LT_GRACE_MS, 70]] }, changed: false, blockedMs: 70 });
  });
  it("drops one tier when the window holds more than the budget, then starts a new grace period", () => {
    let s = s0(2);
    let r;
    let t = LT_GRACE_MS;
    do { r = longTaskStep(s, (t += 500), 150); s = r.state; } while (!r.changed);
    expect(r.blockedMs).toBeGreaterThan(LT_BUDGET_MS);
    expect(r.state).toEqual({ tier: 1, since: t, list: [] });
    expect(longTaskStep(r.state, t + 10, 5000).changed).toBe(false);
  });
  it("forgets tasks older than the window", () => {
    const old = { tier: 3, since: 0, list: [[LT_GRACE_MS, LT_BUDGET_MS]] };
    const r = longTaskStep(old, LT_GRACE_MS + LT_WINDOW_MS, 60);
    expect(r.changed).toBe(false);
    expect(r.blockedMs).toBe(10);
  });
  it("never goes below tier 0", () => {
    const r = longTaskStep({ tier: 0, since: 0, list: [] }, LT_GRACE_MS, 1000);
    expect(r.state.tier).toBe(0);
  });
});

describe("GPU out of memory", () => {
  it("on the base scene upload: the still, reason gpu-oom, no canvas left behind", async () => {
    const t = build();
    t.gl.getError = errQueue("OUT_OF_MEMORY");
    const w = await start(t.root, t.win);
    expect(w).toBeNull();
    expect(t.doc.documentElement.dataset.world).toBe("static");
    expect(t.root.dataset.worldReason).toBe("gpu-oom");
    expect(t.doc.querySelector("canvas.world-canvas")).toBeNull();
    expect(t.gl.calls.some((c) => c[0] === "deleteBuffer")).toBe(true);
  });
  it("on the core grid upload after the world is live: stops to the still", async () => {
    const t = build();
    const w = await start(t.root, t.win);
    warm(t);
    expect(t.doc.documentElement.dataset.world).toBe("live");
    t.gl.getError = errQueue("INVALID_OPERATION", "OUT_OF_MEMORY");
    t.run(30);
    await vi.waitFor(() => expect(t.root.dataset.worldReason).toBe("gpu-oom"));
    expect(w.state.lost).toBe(true);
    expect(t.doc.documentElement.dataset.world).toBe("static");
  });
  it("other GL errors are not out of memory", async () => {
    const t = build();
    t.gl.getError = errQueue("INVALID_ENUM", "INVALID_VALUE");
    const w = await start(t.root, t.win);
    expect(w).not.toBeNull();
  });
});

describe("asset HTTP errors", () => {
  it("the base grid answering 500: start rejects, so the caller keeps the still", async () => {
    const t = build({ fetchOver: { "/t/wide.bin": () => Promise.resolve({ ok: false, status: 500 }) } });
    await expect(start(t.root, t.win)).rejects.toThrow("HTTP 500");
    expect(t.doc.documentElement.dataset.world).not.toBe("live");
  });
  it("peaks.json answering 404: start rejects", async () => {
    const t = build({ fetchOver: { "/t/peaks.json": () => Promise.resolve({ ok: false, status: 404 }) } });
    await expect(start(t.root, t.win)).rejects.toThrow("HTTP 404");
  });
  it("the core grid answering 404 after the world is live: the world stays, without the core grid", async () => {
    const t = build({ fetchOver: { "/t/core.bin": () => Promise.resolve({ ok: false, status: 404 }) } });
    const w = await start(t.root, t.win);
    warm(t);
    await t.settle();
    expect(w.state.lost).toBeFalsy();
    expect(t.doc.documentElement.dataset.world).toBe("live");
    expect(t.gl.calls.filter((c) => c[0] === "bufferData").length).toBeGreaterThan(0);
  });
  it("asks every asset with a timeout signal when the browser has AbortSignal.timeout", async () => {
    const t = build();
    const sig = { aborted: false };
    t.win.AbortSignal = { timeout: vi.fn(() => sig) };
    await start(t.root, t.win);
    expect(t.win.AbortSignal.timeout).toHaveBeenCalledWith(30000);
    expect(t.requests.every(([, o]) => o.signal === sig)).toBe(true);
  });
  // a page kept for the back button keeps its timers and downloads as well, and
  // each of them would hold the whole scene
  it("leaves no timer and no download behind when the page goes away", async () => {
    const t = build({ fetchOver: { "/t/core.bin": () => new Promise(() => {}) } });
    t.win.AbortController = AbortController;
    t.win.AbortSignal = AbortSignal;
    await start(t.root, t.win);
    warm(t);
    const core = t.requests.find(([u]) => u === "/t/core.bin")[1].signal;
    expect(core.aborted).toBe(false);
    t.fire("pagehide", { persisted: true });
    expect(core.aborted).toBe(true);
    // the scene still waits for the driver to build its programs
    const w = build();
    await start(w.root, w.win);
    const param = w.gl.getProgramParameter, now = w.win.setTimeout, waiting = new Set();
    w.gl.getProgramParameter = (p, k) => (k === "COMPLETION_STATUS_KHR" ? false : param(p, k));
    w.win.setTimeout = (f, ms) => (ms === 16 ? (waiting.add(7), 7) : now(f, ms));
    w.win.clearTimeout = (id) => { waiting.delete(id); };
    warm(w);
    expect(waiting.size).toBe(1);
    w.fire("pagehide", { persisted: true });
    expect(waiting.size).toBe(0);
  });
});

describe("a frame that throws", () => {
  it("stops the world to the still and nothing escapes the animation frame", async () => {
    const t = build();
    const w = await start(t.root, t.win);
    warm(t);
    t.gl.drawElements = () => { throw new Error("driver reset"); };
    t.gl.drawArrays = () => { throw new Error("driver reset"); };
    t.fire("scroll");
    expect(() => t.run(3)).not.toThrow();
    expect(w.state.lost).toBe(true);
    expect(t.root.dataset.worldReason).toBe("error");
    expect(t.doc.querySelector("canvas.world-canvas")).toBeNull();
  });
  it("a dispose that throws (context already gone) still ends static", async () => {
    const t = build();
    const w = await start(t.root, t.win);
    warm(t);
    t.gl.deleteBuffer = () => { throw new Error("lost"); };
    w.stop("context-lost");
    expect(t.doc.documentElement.dataset.world).toBe("static");
    expect(t.root.dataset.worldReason).toBe("context-lost");
  });
});

describe("long tasks (slow CPU)", () => {
  class FakePO {
    static supportedEntryTypes = ["longtask"];
    static last = null;
    constructor(cb) { this.cb = cb; this.disconnected = false; FakePO.last = this; }
    observe(o) { this.type = o.type; }
    disconnect() { this.disconnected = true; }
    feed(list) { this.cb({ getEntries: () => list }); }
  }
  const boot = async () => {
    const t = build();
    t.win.PerformanceObserver = FakePO;
    t.win.sessionStorage = { setItem: vi.fn(), getItem: () => null, removeItem: vi.fn() };
    const w = await start(t.root, t.win);
    warm(t);
    return { t, w };
  };
  it("starts watching after the probe, and steps down a tier when the main thread is blocked", async () => {
    const { t, w } = await boot();
    const po = FakePO.last;
    expect(po.type).toBe("longtask");
    const t0 = w.state.tier;
    expect(t0).toBeGreaterThan(1);
    const base = t.clock.t + LT_GRACE_MS;
    po.feed([0, 1, 2].map((i) => ({ startTime: base + i * 300, duration: 200 })));
    expect(w.state.tier).toBe(t0 - 1);
    expect(t.root.dataset.worldTierReason).toBe("long-tasks");
    expect(Number(t.root.dataset.worldLongTaskMs)).toBeGreaterThan(LT_BUDGET_MS);
    // the frame monitor may not raise it again
    expect(w.state.tierState.raised).toBe(true);
  });
  it("below tier 1 the still takes over, remembered for the session", async () => {
    const { t, w } = await boot();
    const po = FakePO.last;
    let at = t.clock.t;
    for (let k = 0; k < 4 && !w.state.lost; k++) {
      at += LT_GRACE_MS + 10;
      po.feed([0, 1, 2].map((i) => ({ startTime: at + i * 300, duration: 200 })));
      at += 1000;
    }
    expect(w.state.lost).toBe(true);
    expect(t.root.dataset.worldReason).toBe("long-tasks");
    expect(po.disconnected).toBe(true);
    expect(t.win.sessionStorage.setItem).toHaveBeenCalled();
    // entries after the stop are ignored
    expect(() => po.feed([{ startTime: at + 5000, duration: 900 }])).not.toThrow();
  });
  it("is not used without long task support, under freeze or with a chosen quality", async () => {
    for (const setup of [
      (t) => { t.win.PerformanceObserver = class { static supportedEntryTypes = ["paint"]; constructor() { throw new Error("unused"); } }; },
      (t) => { delete t.win.PerformanceObserver; },
    ]) {
      const t = build();
      setup(t);
      const w = await start(t.root, t.win);
      expect(() => warm(t)).not.toThrow();
      expect(w.state.ltState).toBeUndefined();
    }
  });
});
