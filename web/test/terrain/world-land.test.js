// Land cover in the world: asked for once after the probe, the lowest tier
// keeps the wide layer only, and any failure leaves the scene as it was.
import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { build, MARKUP } from "./harness.js";
import { decodeLandCover } from "../../../blog/public/js/terrain/landcover.js";
import { bin } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const HTML = MARKUP.replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-land-src="/t/landcover.bin"');
const file = (name) => () => Promise.resolve({ arrayBuffer: async () => bin(name) });
const OVER = { "/t/landcover.bin": file("landcover.bin"), "/t/core.bin": file("terrain-core.bin") };
const { w: WIDE_W, h: WIDE_H } = decodeLandCover(bin("landcover.bin")).layers[0];

async function boot(o = {}) {
  const t = build({ html: HTML, ...o, fetchOver: { ...OVER, ...o.fetchOver } });
  const w = await start(t.root, t.win);
  return { ...t, w, st: w ? w.state : null };
}
const warm = async (t) => {
  t.frame(700);
  t.run(9);
  for (let i = 0; i < 4; i++) await t.settle();
  t.fire("scroll");
  t.run(1);
};
const reqs = (t) => t.requests.filter((r) => r[0] === "/t/landcover.bin");
// heights of the land cover textures uploaded (as wide as the wide grid)
const uploads = (t) => t.calls("texImage2D").filter((c) => c[4] === WIDE_W && c[5] >= WIDE_H && c[9] instanceof Uint8Array).map((c) => c[5]);

describe("land cover in the world", () => {
  it("asks once after the probe and draws both layers", async () => {
    const t = await boot();
    t.frame(700);
    expect(reqs(t)).toHaveLength(0);
    await warm(t);
    expect(reqs(t)).toHaveLength(1);
    expect(reqs(t)[0][1].priority).toBe("low");
    expect(t.root.dataset.worldLand).toBe("full");
    expect(t.doc.documentElement.dataset.worldLand).toBe("full");
    expect(t.root.dataset.worldLandSrc).toBe("/t/landcover.bin");
    expect(uploads(t).at(-1)).toBeGreaterThan(WIDE_H);
  });

  it("keeps the wide layer only at the lowest tier and repaints when the tier moves", async () => {
    const t = await boot({ store: { "terrain-quality": "low" } });
    await warm(t);
    expect(t.root.dataset.worldLand).toBe("low");
    expect(uploads(t)).toEqual([WIDE_H]);
    t.st.setTier(2, "test", false);
    expect(t.root.dataset.worldLand).toBe("full");
    const n = uploads(t).length;
    t.st.setTier(3, "test", false);
    expect(uploads(t)).toHaveLength(n);
    t.st.setTier(1, "test", false);
    expect(t.root.dataset.worldLand).toBe("low");
    expect(uploads(t).at(-1)).toBe(WIDE_H);
  });

  it("stays live without it when the asset fails, is corrupt or arrives late", async () => {
    for (const over of [() => Promise.reject(new Error("offline")), () => Promise.resolve({ ok: false, status: 404 }), () => Promise.resolve({ arrayBuffer: async () => new ArrayBuffer(5) })]) {
      const t = await boot({ fetchOver: { "/t/landcover.bin": over } });
      await warm(t);
      expect(reqs(t)).toHaveLength(1);
      expect(t.root.dataset.worldLand).toBeUndefined();
      expect(t.root.dataset.world).toBe("live");
    }
    let done;
    const late = new Promise((r) => { done = r; });
    const t = await boot({ fetchOver: { "/t/landcover.bin": () => late } });
    await warm(t);
    t.w.stop("pagehide");
    done({ arrayBuffer: async () => bin("landcover.bin") });
    await t.settle();
    expect(t.root.dataset.worldLand).toBeUndefined();
  });

  it("asks for nothing without an asset address", async () => {
    const t = await boot({ html: MARKUP });
    await warm(t);
    expect(reqs(t)).toHaveLength(0);
  });

  it("ends in the still when the GPU runs out of memory on the upload", async () => {
    const t = build({ html: HTML, fetchOver: { ...OVER, "/t/core.bin": () => new Promise(() => {}) } });
    let n = 0;
    t.gl.getError = () => (++n === 2 ? "OUT_OF_MEMORY" : "NO_ERROR");
    const w = await start(t.root, t.win);
    await warm(t);
    expect(w.state.lost).toBe(true);
    expect(t.root.dataset.worldReason).toBe("gpu-oom");
  });
});
