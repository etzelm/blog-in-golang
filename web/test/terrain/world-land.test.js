// The ground's colour in the world: asked for once after the probe, on every
// tier, and any failure leaves the scene as it was.
import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { LAND_SIZE } from "../../../blog/public/js/terrain/shaders.js";
import { build, MARKUP } from "./harness.js";
import { bin } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const HTML = MARKUP.replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-land-src="/t/ground.webp" data-world-land-small="/t/ground-small.webp"');
const picture = (k = 1) => () => Promise.resolve({ blob: async () => ({ k }) });
const OVER = { "/t/ground.webp": picture(), "/t/ground-small.webp": picture(2), "/t/core.bin": () => Promise.resolve({ arrayBuffer: async () => bin("terrain-core.bin") }) };

async function boot(o = {}) {
  const t = build({ html: HTML, ...o, fetchOver: { ...OVER, ...o.fetchOver } });
  t.closed = 0;
  t.win.createImageBitmap = async ({ k }) => ({ ground: true, width: LAND_SIZE[0] / k, height: LAND_SIZE[1] / k, ...(o.plain ? {} : { close: () => { t.closed++; } }) });
  const w = await start(t.root, t.win);
  return { ...t, w, st: w ? w.state : null, closed: () => t.closed };
}
const warm = async (t) => {
  t.frame(700);
  t.run(9);
  for (let i = 0; i < 6; i++) await t.settle();
  t.fire("scroll");
  t.run(1);
};
const reqs = (t) => t.requests.filter((r) => r[0].startsWith("/t/ground"));
const uploads = (t) => t.calls("texImage2D").filter((c) => c.at(-1) && c.at(-1).ground);

describe("the ground's colour in the world", () => {
  it("asks once after the probe and hands the picture to the renderer", async () => {
    const t = await boot();
    t.frame(700);
    expect(reqs(t)).toHaveLength(0);
    await warm(t);
    expect(reqs(t).map((r) => r[0])).toEqual(["/t/ground.webp"]);
    expect(reqs(t)[0][1].priority).toBe("low");
    expect(uploads(t)).toHaveLength(1);
    expect(t.closed()).toBe(1);
    expect(t.root.dataset.worldLand).toBe("full");
    expect(t.doc.documentElement.dataset.worldLand).toBe("full");
  });

  it("takes the small one on a phone, and a browser whose pictures cannot be closed", async () => {
    const t = await boot({ width: 390, height: 844, plain: true });
    await warm(t);
    expect(reqs(t).map((r) => r[0])).toEqual(["/t/ground-small.webp"]);
    expect(uploads(t)).toHaveLength(1);
  });

  it("shows it at the lowest tier too, without trees, and keeps it when the tier moves", async () => {
    const t = await boot({ store: { "terrain-quality": "low" } });
    await warm(t);
    expect(t.root.dataset.worldLand).toBe("low");
    t.st.setTier(2, "test", false);
    expect(t.root.dataset.worldLand).toBe("full");
    t.st.setTier(3, "test", false);
    t.st.setTier(1, "test", false);
    expect(t.root.dataset.worldLand).toBe("low");
    expect(uploads(t)).toHaveLength(1);
  });

  it("stays live without it when it fails, is another picture or arrives late", async () => {
    for (const over of [() => Promise.reject(new Error("offline")), () => Promise.resolve({ ok: false, status: 404 }), picture(3)]) {
      const t = await boot({ fetchOver: { "/t/ground.webp": over } });
      await warm(t);
      expect(reqs(t)).toHaveLength(1);
      expect(t.root.dataset.worldLand).toBeUndefined();
      expect(t.root.dataset.world).toBe("live");
    }
    let done;
    const t = await boot({ fetchOver: { "/t/ground.webp": () => new Promise((r) => { done = r; }) } });
    await warm(t);
    t.w.stop("pagehide");
    done({ blob: async () => ({ k: 1 }) });
    await t.settle();
    expect(t.root.dataset.worldLand).toBeUndefined();
  });

  it("asks for nothing without an address", async () => {
    const t = await boot({ html: MARKUP });
    await warm(t);
    expect(reqs(t)).toHaveLength(0);
  });

  it("ends in the still when the GPU runs out of memory on the upload", async () => {
    const t = await boot({ fetchOver: { "/t/core.bin": () => new Promise(() => {}) } });
    t.gl.getError = () => (uploads(t).length ? "OUT_OF_MEMORY" : "NO_ERROR");
    await warm(t);
    expect(t.st.lost).toBe(true);
    expect(t.root.dataset.worldReason).toBe("gpu-oom");
  });
});
