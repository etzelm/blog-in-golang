import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { bin } from "./data.js";
import { build, MARKUP } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

const ANIM = MARKUP.replace('data-world-animate="0"', 'data-world-animate="1"')
  .replace("<p data-world-hud></p>", '<p data-world-time></p><p data-world-hud></p><button data-world-time-mode hidden>Time machine</button><button data-world-pause aria-pressed="false" hidden>Pause</button>')
  .replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-milkyway-src="/t/milkyway.bin"');
const pin = (time) => ({ "terrain-freeze": JSON.stringify({ y: 1, time }) });
const mapFile = () => ({ "/t/milkyway.bin": () => Promise.resolve({ arrayBuffer: async () => bin("milkyway.bin") }) });
// the Sun far down and the Moon below the horizon; the next one by day
const DARK = "2026-12-28T03:00:00Z";
const DAY = "2026-12-26T20:06:00Z";

async function boot(o = {}) {
  const t = build({ html: ANIM, fetchOver: mapFile(), ...o });
  const w = await start(t.root, t.win);
  return { ...t, w, st: w.state };
}
const warm = (t) => { t.frame(700); t.run(9); };
const asked = (t) => t.requests.filter((r) => r[0] === "/t/milkyway.bin");
const uploads = (t) => t.calls("texImage2D").filter((c) => c.includes(720));
async function load(t) {
  t.fire("scroll");
  t.run(1);
  await t.settle();
  t.fire("scroll");
  t.run(2);
}

describe("the Milky Way in the world", () => {
  it("loads the map under a dark sky and draws it", async () => {
    const t = await boot({ store: pin(DARK) });
    warm(t);
    expect(t.root.dataset.worldMilkyway).toBe("0");
    await load(t);
    expect(asked(t)).toHaveLength(1);
    expect(uploads(t)).toHaveLength(1);
    expect(t.root.dataset.worldMilkyway).toBe("1");
    t.fire("scroll");
    t.run(3);
    expect(asked(t)).toHaveLength(1);
    // leaving the page frees it
    t.w.stop("pagehide");
  });

  it("does not ask for it by day or on the lowest tier", async () => {
    const day = await boot({ store: pin(DAY) });
    warm(day);
    await load(day);
    expect(asked(day)).toHaveLength(0);
    expect(day.root.dataset.worldMilkyway).toBe("0");

    const low = await boot({});
    low.win.Date = { now: () => Date.parse(DARK) };
    warm(low);
    low.st.dprCap = 1;
    low.run(3);
    await low.settle();
    expect(asked(low)).toHaveLength(0);
  });

  it("drops the map when the tier falls to low, and loads it again when it rises", async () => {
    const t = await boot({ store: pin(DARK) });
    warm(t);
    await load(t);
    t.st.setTier(1, "test");
    t.run(2);
    expect(t.root.dataset.worldMilkyway).toBe("0");
    expect(t.st.mw).toBe(false);
    t.st.setTier(2, "test");
    await load(t);
    expect(asked(t)).toHaveLength(2);
    expect(t.root.dataset.worldMilkyway).toBe("1");
  });

  it("stays live without the band when the map fails or is corrupt", async () => {
    for (const over of [() => Promise.reject(new Error("offline")), () => Promise.resolve({ arrayBuffer: async () => new ArrayBuffer(3) })]) {
      const t = await boot({ store: pin(DARK), fetchOver: { "/t/milkyway.bin": over } });
      warm(t);
      await load(t);
      expect(asked(t)).toHaveLength(1);
      expect(t.root.dataset.worldMilkyway).toBe("0");
    }
  });

  it("stops to the still when the GPU runs out of memory on the upload", async () => {
    let done;
    const late = new Promise((r) => { done = r; });
    const t = await boot({ store: pin(DARK), fetchOver: { "/t/milkyway.bin": () => late } });
    warm(t);
    t.fire("scroll");
    t.run(1);
    const gl = t.gl;
    let err = gl.OUT_OF_MEMORY;
    gl.getError = () => { const e = err; err = gl.NO_ERROR; return e; };
    done({ arrayBuffer: async () => bin("milkyway.bin") });
    await t.settle();
    expect(t.root.dataset.world).toBe("static");
    expect(t.root.dataset.worldReason).toBe("gpu-oom");
  });

  it("ignores a map that arrives after the page was left", async () => {
    let done;
    const late = new Promise((r) => { done = r; });
    const t = await boot({ store: pin(DARK), fetchOver: { "/t/milkyway.bin": () => late } });
    warm(t);
    t.fire("scroll");
    t.run(1);
    t.w.stop("pagehide");
    done({ arrayBuffer: async () => bin("milkyway.bin") });
    await t.settle();
    expect(uploads(t)).toHaveLength(0);
  });
});
