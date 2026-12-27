// Layer 1: faults in the finer terrain that loads after the scene is live
// (detail maps, 30 m mesh): an HTTP error leaves the coarser picture, GPU
// out of memory on their upload ends in the still.
import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { build, MARKUP } from "./harness.js";
import { bin } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const HTML = MARKUP.replace('data-world-animate="0"', 'data-world-animate="1"')
  .replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-core-fine="/t/core-fine.bin" data-world-detail-t2="/d/t2.jpg" data-world-detail-t3="/d/t3.jpg"');
const file = (name) => () => Promise.resolve({ arrayBuffer: async () => bin(name) });
const jpg = () => Promise.resolve({ blob: async () => ({ size: 1 }) });
const OVER = { "/t/core.bin": file("terrain-core.bin"), "/t/core-fine.bin": file("terrain-core-fine.bin"), "/d/t2.jpg": jpg, "/d/t3.jpg": jpg };

// tier 3 (Quality: High), so the 12.5 m maps and the fine mesh load
async function boot(over = {}, errors = []) {
  const t = build({ html: HTML, fetchOver: { ...OVER, ...over }, store: { "terrain-quality": "high" } });
  t.win.AbortController = AbortController;
  t.win.createImageBitmap = async () => ({ close() {} });
  const base = t.gl.getParameter;
  t.gl.getParameter = (p) => (p === "MAX_TEXTURE_SIZE" ? 4096 : base(p));
  // one entry per renderer.oom() call: true = that upload ran out of memory
  const q = [...errors];
  let pending = null;
  t.gl.getError = () => {
    if (pending) { const e = pending; pending = null; return e; }
    if (q.length && q.shift()) { pending = "NO_ERROR"; return "OUT_OF_MEMORY"; }
    return "NO_ERROR";
  };
  const w = await start(t.root, t.win);
  t.fire("focus", { type: "focus" });
  t.frame(700);
  t.run(9);
  for (let i = 0; i < 4; i++) await t.settle();
  return { t, w };
}

describe("finer terrain faults", () => {
  it("baseline: the 12.5 m maps and the fine mesh load", async () => {
    const { t } = await boot();
    expect(t.root.dataset.worldDetail).toBe("t3");
    expect(t.root.dataset.worldFine).toBe("1");
  });

  it("detail maps answering 404: the coarser picture stays, the world stays live", async () => {
    const { t, w } = await boot({ "/d/t3.jpg": () => Promise.resolve({ ok: false, status: 404 }) });
    expect(t.root.dataset.worldDetail).toBeUndefined();
    expect(w.state.detailTier).toBe(0);
    expect(w.state.lost).toBeFalsy();
  });

  it("GPU out of memory on the detail map upload: the still (gpu-oom)", async () => {
    // base grid, core grid fine; the detail upload runs out
    const { t, w } = await boot({}, [false, false, true]);
    expect(w.state.lost).toBe(true);
    expect(t.root.dataset.worldReason).toBe("gpu-oom");
    expect(t.root.dataset.worldFine).toBeUndefined();
  });

  it("GPU out of memory on the fine mesh upload: the still (gpu-oom)", async () => {
    const { t, w } = await boot({}, [false, false, false, true]);
    expect(w.state.lost).toBe(true);
    expect(t.root.dataset.worldReason).toBe("gpu-oom");
  });
});

describe("long task support detection", () => {
  it("a PerformanceObserver without supportedEntryTypes is not used", async () => {
    const t = build();
    t.win.PerformanceObserver = class { constructor() { throw new Error("unused"); } };
    const w = await start(t.root, t.win);
    t.frame(700);
    expect(() => t.run(9)).not.toThrow();
    expect(w.state.ltState).toBeUndefined();
  });
});
