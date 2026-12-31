import { afterEach, describe, expect, it, vi } from "vitest";
import { build, fakePast, MARKUP, start } from "./harness.js";

// What a frame does not do again when nothing it depends on has changed: read
// the page's layout, or make the light.

afterEach(() => vi.restoreAllMocks());

const ANIM = MARKUP.replace('data-world-animate="0"', 'data-world-animate="1"').replace('<h1 class="hero-title">Hi</h1>', '<h1 class="hero-title">Hi</h1><div class="hero-text">card</div>');
// 1:04:30 PM in Bend
const DAY = Date.UTC(2026, 11, 31, 21, 4, 30);

async function boot(o = {}) {
  const t = build(o);
  const w = await start(t.root, t.win, fakePast().load);
  return { ...t, st: w.state };
}
const warm = (t) => { t.frame(700); t.run(9); };

describe("the page's layout", () => {
  it("is read once a layout: after a scroll, a size or a change to the page, not every frame", async () => {
    vi.spyOn(Date, "now").mockReturnValue(DAY);
    const t = await boot({ html: ANIM });
    // (the page's changes reach the scene between tasks: settle() lets them)
    const rest = async (n) => {
      await t.settle();
      t.run(n);
      await t.settle();
    };
    warm(t);
    // past the sway of the start: the camera stands still
    t.run(1000);
    await rest(60);
    const reads = vi.spyOn(t.doc, "querySelectorAll");
    const boxes = () => reads.mock.calls.filter((c) => c[0].includes(".site-header")).length;
    const n = t.st.draws;
    await rest(60);
    t.run(60);
    expect(t.st.draws).toBeGreaterThan(n);
    expect(boxes()).toBe(0);
    t.fire("scroll");
    t.run(5);
    expect(boxes()).toBe(1);
    await rest(60);
    const b = boxes();
    // the scene's own writes to its canvas, markers and peaks change nothing
    t.doc.querySelector("[data-peak]").classList.add("x");
    t.doc.querySelector("canvas").classList.add("x");
    await rest(5);
    t.run(5);
    expect(boxes()).toBe(b);
    // the page's do
    t.doc.querySelector(".hero-text").classList.add("open");
    await t.settle();
    t.run(5);
    expect(boxes()).toBe(b + 1);
    t.doc.dispatchEvent(new Event("transitionend"));
    t.run(5);
    expect(boxes()).toBe(b + 2);
    t.fire("resize");
    t.run(5);
    expect(boxes()).toBe(b + 3);
  });
});

describe("the light", () => {
  it("is kept while nothing it is made of changes, and made again when something does", async () => {
    vi.spyOn(Date, "now").mockReturnValue(DAY);
    const t = await boot({ html: ANIM });
    warm(t);
    t.run(600);
    const sky = t.st.skyL, light = t.st.lightL;
    t.run(60);
    expect([t.st.skyL, t.st.lightL]).toEqual([sky, light]);
    expect(t.st.skyL).toBe(sky);
    expect(t.st.lightL).toBe(light);
    // smoke changes the light, not the clear sky's
    t.st.smokeK = 0.4;
    t.fire("scroll");
    t.run(5);
    expect(t.st.skyL).toBe(sky);
    expect(t.st.lightL).not.toBe(light);
  });
});
