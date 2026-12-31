// The trees and buildings are planted once the core grid is here (or did not
// come), not on the wide grid a second before it: there every tile would be
// made, sent to the graphics card and moved onto the new ground again.
import { afterEach, describe, expect, it, vi } from "vitest";
import { build, MARKUP, start } from "./harness.js";
import { LAND_SIZE } from "../../../blog/public/js/terrain/shaders.js";
import { bin } from "./data.js";
import { decode } from "../../../blog/public/js/terrain/format.js";

afterEach(() => vi.restoreAllMocks());

const HTML = MARKUP.replace('data-world-animate="0"', 'data-world-animate="1"').replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-land-src="/t/ground.webp" data-world-homes="/t/homes.bin" data-world-core-fine="/t/core-fine.bin" data-world-detail-t2="/d/t2.jpg" data-world-detail-t3="/d/t3.jpg"');
const file = (name) => () => Promise.resolve({ arrayBuffer: async () => bin(name) });
const later = () => {
  let go;
  const wait = new Promise((ok) => { go = ok; });
  return { fetch: () => wait, go: (v) => go(v) };
};
const OVER = {
  "/t/ground.webp": () => Promise.resolve({ blob: async () => ({ land: true }) }),
  "/t/homes.bin": file("homes.bin"),
  "/t/core.bin": file("terrain-core.bin"),
  "/t/core-fine.bin": file("terrain-core-fine.bin"),
  "/d/t2.jpg": () => Promise.resolve({ blob: async () => ({}) }),
  "/d/t3.jpg": () => Promise.resolve({ blob: async () => ({}) }),
};

async function boot(over = {}) {
  const t = build({ html: HTML, fetchOver: { ...OVER, ...over }, store: { "terrain-quality": "high" } });
  t.win.AbortController = AbortController;
  t.win.createImageBitmap = async (b) => (b.land ? { width: LAND_SIZE[0], height: LAND_SIZE[1], close() {} } : { close() {} });
  const base = t.gl.getParameter;
  t.gl.getParameter = (p) => (p === "MAX_TEXTURE_SIZE" ? 4096 : base(p));
  const w = await start(t.root, t.win);
  t.fire("focus", { type: "focus" });
  t.frame(700);
  t.run(9);
  t.wait = async (n = 30) => { for (let i = 0; i < n; i++) await t.settle(); };
  await t.wait();
  return { ...t, w, st: w.state };
}

describe("planting the trees", () => {
  it("waits for the core grid, then plants once with the buildings that came first", async () => {
    const core = later();
    const t = await boot({ "/t/core.bin": core.fetch });
    expect(t.root.dataset.worldLand).toBe("full");
    expect(t.st.buildings).toBeTruthy();
    expect(t.st.forest).toBeFalsy();
    core.go({ arrayBuffer: async () => bin("terrain-core.bin") });
    await t.wait();
    expect(t.st.coreDone).toBe(true);
    const forest = t.st.forest;
    expect(forest).toBeTruthy();
    // the buildings are the forest's at once: no tile is made again for them
    const set = vi.spyOn(forest, "setTown");
    await t.wait();
    expect(set).not.toHaveBeenCalled();
    expect(t.st.forest).toBe(forest);
  });

  it("moves the planted trees onto the finer ground when it lands", async () => {
    const fine = later();
    const t = await boot({ "/t/core-fine.bin": fine.fetch });
    expect(t.st.forest).toBeTruthy();
    const moved = vi.spyOn(t.st.forest, "reground");
    fine.go({ arrayBuffer: async () => bin("terrain-core-fine.bin") });
    await t.wait();
    expect(t.root.dataset.worldFine).toBe("1");
    expect(moved).toHaveBeenCalledTimes(1);
    // its heights go to the graphics card once, two bytes a cell, for the
    // trees' shader to stand them on
    const ft = decode(bin("terrain-core-fine.bin"));
    expect(t.calls("texImage2D").filter((c) => c[3] === "RG8" && c[4] === ft.w && c[5] === ft.h)).toHaveLength(1);
  });

  it("plants on the wide grid when the core grid does not come, and not at all once stopped", async () => {
    const t = await boot({ "/t/core.bin": () => Promise.reject(new Error("offline")) });
    expect(t.st.coreDone).toBe(true);
    expect(t.st.forest).toBeTruthy();
    const core = later();
    const gone = await boot({ "/t/core.bin": core.fetch });
    gone.w.stop("pagehide");
    core.go({ arrayBuffer: async () => bin("terrain-core.bin") });
    await gone.wait();
    expect(gone.st.forest).toBeFalsy();
  });
});
