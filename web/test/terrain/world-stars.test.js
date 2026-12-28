import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { decodeStars, starFrame, skyLimits, visibleCount } from "../../../blog/public/js/terrain/stars.js";
import { planetsAt, planetsUp } from "../../../blog/public/js/terrain/planets.js";
import { skyState, sunTimes, BEND } from "../../../blog/public/js/terrain/astro.js";
import { bendDay0 } from "../../../blog/public/js/terrain/anim.js";
import { bin } from "./data.js";
import { build, fakePast, withPast, MARKUP } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

// the live page with the animation on, the controls and a star catalogue address
const ANIM = withPast(MARKUP).replace('data-world-animate="0"', 'data-world-animate="1"')
  .replace("<p data-world-hud></p>", '<p data-world-time></p><p data-world-hud></p><button data-world-time-mode hidden>Time machine</button><button data-world-pause aria-pressed="false" hidden>Pause</button>')
  .replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-stars-src="/t/stars.bin"');
const NOSRC = ANIM.replace(' data-stars-src="/t/stars.bin"', "");
const pin = (time) => ({ "terrain-freeze": JSON.stringify({ y: 1, time }) });
const starFile = () => ({ "/t/stars.bin": () => Promise.resolve({ arrayBuffer: async () => bin("stars.bin") }) });

async function boot(o = {}) {
  const t = build({ html: ANIM, fetchOver: starFile(), ...o });
  const past = fakePast();
  const w = await start(t.root, t.win, past.load);
  return { ...t, w, st: w.state, past };
}
const warm = (t) => { t.frame(700); t.run(9); };
const points = (t) => t.calls("drawArrays").filter((c) => c[1] === "POINTS");
const starRequests = (t) => t.requests.filter((r) => r[0] === "/t/stars.bin");
// one more frame after the probe asks for the catalogue; then let the fetch land
async function load(t) {
  t.fire("scroll");
  t.run(1);
  await t.settle();
  t.fire("scroll");
  t.run(2);
}
const expected = (iso) => {
  const ms = Date.parse(iso);
  const cat = decodeStars(bin("stars.bin"));
  const { lim } = skyLimits(skyState(ms));
  return visibleCount(cat, starFrame(ms), lim);
};

describe("the star sky in the world", () => {
  it("loads the catalogue after the probe frames at night, draws it and reports the visible count", async () => {
    const iso = "2026-12-28T05:00:00Z";
    const t = await boot({ store: pin(iso) });
    warm(t);
    expect(t.root.dataset.worldStars).toBe("0");
    await load(t);
    expect(starRequests(t)).toHaveLength(1);
    expect(starRequests(t)[0][1]).toEqual({ priority: "low" });
    const n = expected(iso);
    expect(n).toBeGreaterThan(300);
    expect(t.root.dataset.worldStars).toBe(String(n));
    expect(t.doc.documentElement.dataset.worldStars).toBe(String(n));
    expect(points(t).length).toBeGreaterThan(0);
    // asked for once, however many frames follow
    t.fire("scroll");
    t.run(3);
    expect(starRequests(t)).toHaveLength(1);
  });

  it("draws the planets with the stars and names the ones that are up", async () => {
    const iso = "2026-12-22T06:00:00Z";
    const t = await boot({ store: pin(iso) });
    warm(t);
    expect(t.root.dataset.worldPlanets).toBe("");
    await load(t);
    const ms = Date.parse(iso);
    const want = planetsUp(planetsAt(ms), starFrame(ms), skyLimits(skyState(ms)).lim).join(" ");
    expect(want).toMatch(/Jupiter/);
    expect(t.root.dataset.worldPlanets).toBe(want);
    expect(t.doc.documentElement.dataset.worldPlanets).toBe(want);
    // the stars and the five planets
    expect(points(t).slice(-2).map((c) => c[3])).toEqual([decodeStars(bin("stars.bin")).n, 5]);
    expect(t.calls("bufferData").filter((c) => c[2] && c[2].length === 25).length).toBeGreaterThan(0);
  });

  it("waits for the ten probe frames on a running clock, so the measured frames carry no upload", async () => {
    const t = await boot({});
    t.win.Date = { now: () => Date.parse("2026-12-28T05:00:00Z") };
    warm(t);
    expect(t.root.dataset.worldSky).toBe("night");
    expect(t.st.probe).toHaveLength(10);
    expect(starRequests(t)).toHaveLength(0);
    // the frame after them (every other screen refresh in the sway of the start)
    t.run(2);
    expect(starRequests(t)).toHaveLength(1);
    await t.settle();
    t.run(3);
    expect(t.root.dataset.worldStars).toBe(String(expected("2026-12-28T05:00:00Z")));
    expect(points(t).length).toBeGreaterThan(0);
  });

  it("skips the stars on the lowest live tier (1x pixels after a slow probe)", async () => {
    const t = await boot({});
    t.win.Date = { now: () => Date.parse("2026-12-28T05:00:00Z") };
    warm(t);
    t.st.dprCap = 1;
    t.run(3);
    await t.settle();
    t.run(2);
    expect(starRequests(t)).toHaveLength(0);
    expect(points(t)).toHaveLength(0);
    expect(t.root.dataset.worldStars).toBe("0");
    expect(t.root.dataset.worldPlanets).toBe("");
  });

  it("loads in twilight and counts only the bright stars then", async () => {
    const day0 = bendDay0(Date.parse("2026-12-28T20:00:00Z"));
    const set = sunTimes(day0, BEND.lat, BEND.lon).set;
    const iso = new Date(set + 15 * 60000).toISOString();
    expect(skyState(Date.parse(iso)).state).toBe("twilight");
    const t = await boot({ store: pin(iso) });
    warm(t);
    await load(t);
    expect(starRequests(t)).toHaveLength(1);
    const n = expected(iso);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(expected("2026-12-28T10:00:00Z"));
    expect(t.root.dataset.worldStars).toBe(String(n));
  });

  it("does not ask for the catalogue by day, and reports no stars", async () => {
    const t = await boot({ store: pin("2026-12-26T20:06:00Z") });
    warm(t);
    await load(t);
    expect(starRequests(t)).toHaveLength(0);
    expect(t.root.dataset.worldStars).toBe("0");
    expect(points(t)).toHaveLength(0);
  });

  it("shows no stars without a catalogue address", async () => {
    const t = await boot({ html: NOSRC, store: pin("2026-12-28T05:00:00Z") });
    warm(t);
    await load(t);
    expect(starRequests(t)).toHaveLength(0);
    expect(t.root.dataset.worldStars).toBe("0");
    expect(points(t)).toHaveLength(0);
  });

  it("shows no stars, and no random ones, when the catalogue fails to load or decode", async () => {
    for (const over of [() => Promise.reject(new Error("offline")), () => Promise.resolve({ arrayBuffer: async () => new ArrayBuffer(3) })]) {
      const t = await boot({ store: pin("2026-12-28T05:00:00Z"), fetchOver: { "/t/stars.bin": over } });
      warm(t);
      await load(t);
      expect(starRequests(t)).toHaveLength(1);
      expect(t.root.dataset.worldStars).toBe("0");
      expect(points(t)).toHaveLength(0);
    }
  });

  it("drops a catalogue that arrives after the page was left", async () => {
    let done;
    const late = new Promise((r) => { done = r; });
    const t = await boot({ store: pin("2026-12-28T05:00:00Z"), fetchOver: { "/t/stars.bin": () => late } });
    warm(t);
    t.fire("scroll");
    t.run(1);
    t.w.stop("pagehide");
    done({ arrayBuffer: async () => bin("stars.bin") });
    await t.settle();
    expect(t.root.dataset.worldStars).toBe("0");
    expect(points(t)).toHaveLength(0);
  });

  it("takes the stars away when the time machine moves the scene into the day", async () => {
    const t = await boot({ store: pin("2026-12-28T05:00:00Z") });
    warm(t);
    await load(t);
    expect(Number(t.root.dataset.worldStars)).toBeGreaterThan(300);
    const o = await t.past.open(t);
    o.travel(Date.parse("2026-12-27T20:00:00Z"), null);
    t.at.now += 400;
    t.fire("scroll");
    t.run(1);
    expect(t.root.dataset.worldSky).toBe("day");
    expect(t.root.dataset.worldStars).toBe("0");
    expect(t.root.dataset.worldPlanets).toBe("");
    t.calls("drawArrays").length = 0;
    t.gl.calls.length = 0;
    t.fire("scroll");
    t.run(1);
    expect(points(t)).toHaveLength(0);
  });
});
