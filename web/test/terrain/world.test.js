import { afterEach, describe, expect, it, vi } from "vitest";
import { glide, overGaps, themeK, isSoftwareGL, freezeOf, frameMsOf, pausedPref, anchorsFrom, compose, frameDrop, SNOW_KM, TAKEOVER_MS, FREEZE_TIMES, clampShift, inkFor } from "../../../blog/public/js/terrain/world.js";
import { sectionShots, climbShot, EXAG } from "../../../blog/public/js/terrain/shots.js";
import { project } from "../../../blog/public/js/terrain/mat.js";
import { readFileSync } from "node:fs";
import { bin } from "./data.js";
import { build, fakePast, withPast, BARE, PEAKS, MARKUP, start } from "./harness.js";
import { paceMs, WIND, TICK_LATE_MS } from "../../../blog/public/js/terrain/anim.js";
const { readableInk } = await import("../../../blog/public/js/terrain/world.js");

afterEach(() => vi.restoreAllMocks());

describe("pure helpers", () => {
  it("reads the theme", () => {
    const doc = document.implementation.createHTMLDocument("t");
    expect(themeK(doc)).toBe(0);
    doc.documentElement.dataset.theme = "light";
    expect(themeK(doc)).toBe(1);
    doc.documentElement.dataset.theme = "dark";
    expect(themeK(doc)).toBe(0);
    expect([SNOW_KM, TAKEOVER_MS]).toEqual([2.25, 600]);
  });

  it("reads the forced probe frame time (e2e)", () => {
    const of = (v) => frameMsOf({ localStorage: { getItem: (k) => (k === "terrain-frame-ms" ? v : null) } });
    expect(of("200")).toBe(200);
    expect(of("0.5")).toBe(0.5);
    for (const v of [null, "", "0", "-3", "abc", "Infinity"]) expect(of(v), String(v)).toBe(0);
    expect(frameMsOf({})).toBe(0);
  });

  it("reads the freeze setting", () => {
    expect(freezeOf({ localStorage: { getItem: () => '{"y":120}' } })).toEqual({ y: 120 });
    expect(freezeOf({ localStorage: { getItem: () => null } })).toBeNull();
    expect(freezeOf({ localStorage: { getItem: () => "{nope" } })).toBeNull();
    expect(freezeOf({})).toBeNull();
  });

  it("anchors shots and climbs at the document position where they are in place", () => {
    const shots = { hero: { n: "hero" }, about: { n: "about" } };
    const climb = [{ n: "c0" }, { n: "c1" }];
    const items = [
      { shot: "about", top: 1000, height: 400 },
      { shot: "hero", top: 0, height: 900 },
      { waypoint: 1, top: 3000, height: 2000 },
      { waypoint: 0, top: 2000, height: 100 },
      { shot: "missing", top: 10, height: 10 },
      { waypoint: 9, top: 10, height: 10 },
    ];
    const a = anchorsFrom(items, shots, climb, 800);
    expect(a.map((x) => [x.y, x.shot.n])).toEqual([[0, "hero"], [1000 + 140, "about"], [2000 + 35, "c0"], [3000 + 280, "c1"]]);
  });

  // Nov 30, 2026, 1:15 PM: the view between two sections stood inside a cloud
  it("gives a spot between two sections a shot of its own where that one shows only cloud", () => {
    const at = [{ y: 0, shot: { eye: [0, 0, 0] } }, { y: 100, shot: { eye: [10, 0, 4] } }, { y: 200, shot: { eye: [20, 0, 4] } }];
    const out = { eye: [5, 0, 1] };
    const all = overGaps(at, [50, 150], (s) => (s.eye[0] < 9 ? out : s));
    expect(all.map((a) => a.y)).toEqual([0, 50, 100, 200]);
    expect(all[1]).toMatchObject({ shot: out, was: { eye: [5, 0, 2] } });
    expect(overGaps(at, [50, 150], (s) => s)).toBe(at);
  });
  it("lays the still over the scene, summit on summit, unless they are far apart", () => {
    const size = { w: 1600, h: 900 }, box = { left: 0, top: 60, width: 1440, height: 840 };
    const on = (tr, [x, y], k = Math.max(1440 / 1600, 840 / 900)) => {
      const [, tx, ty, s] = /translate\((.+)px, (.+)px\) scale\((.+)\)/.exec(tr).map(Number);
      return [box.left + tx + s * (720 + (x - 0.5) * 1600 * k), box.top + ty + s * (420 + (y - 0.5) * 900 * k)];
    };
    const tr = glide(box, size, { x: 90, y: 600 }, { x: 1180, y: 596 });
    expect(on(tr, [0.155, 0.707]).map(Math.round)).toEqual([90, 600]);
    expect(on(tr, [0.8, 0.703]).map(Math.round)).toEqual([1180, 596]);
    // a phone's picture has its own places for them
    expect(glide({ left: 0, top: 0, width: 390, height: 700 }, { w: 720, h: 1280 }, { x: 35, y: 560 }, { x: 338, y: 560 })).toMatch(/scale\((1\.0|0\.99)/);
    expect(glide(box, size, { x: 90, y: 600 }, { x: 400, y: 600 })).toBe("");
    expect(glide(box, size, { x: 90, y: 60 }, { x: 1180, y: 60 })).toBe("");
  });

  describe("compose", () => {
    const shots = sectionShots(PEAKS);
    const wide = { w: 1400, h: 800 }, phone = { w: 390, h: 800 };

    it("builds the camera and matrices", () => {
      const c = compose(shots.about, wide);
      expect(c.exag).toBe(EXAG);
      expect(c.eye).toHaveLength(3);
      expect(c.inv).toBeTruthy();
      expect(c.mvp).toHaveLength(16);
      expect(c.target[1]).toBeCloseTo(shots.about.look[2] * EXAG);
    });

    it("shifts the view right on wide screens, except for the hero, the explore view and small windows", () => {
      const px = (shot, size, o) => { const c = compose(shot, size, o); return project(c.mvp, c.target, size.w, size.h).x; };
      expect(px(shots.about, wide)).toBeCloseTo(0.72 * 1400, 0);
      expect(px(shots.hero, wide)).toBeCloseTo(700, 0);
      expect(px(shots.about, wide, { free: true })).toBeCloseTo(700, 0);
      expect(px(shots.about, { w: 900, h: 800 })).toBeCloseTo(450, 0);
    });

    it("applies drag, pan, zoom and parallax", () => {
      const base = compose(shots.about, wide);
      const moved = compose(shots.about, wide, { yaw: 0.2, pitch: 0.1, zoom: 0.5, panX: 1, panN: 2, px: 1, py: 1, time: 10 });
      expect(moved.eye).not.toEqual(base.eye);
      expect(moved.eyeR).not.toEqual(base.eyeR);
    });

    it("uses a tall frame on phones and lifts the aim for shots that ask for it", () => {
      const lifted = compose(shots.hero, phone);
      const flat = compose({ ...shots.hero, phoneLift: 0 }, phone);
      expect(lifted.target[1]).toBeGreaterThan(flat.target[1]);
      expect(lifted.fovY).toBeLessThanOrEqual(1.3);
      // a shot without phone fields falls back to 46 degrees
      const bare = { eye: shots.about.eye, look: shots.about.look, fov: 40 };
      expect(compose(bare, phone).fovY).toBeCloseTo(compose({ ...bare, hfovPhone: 46 }, phone).fovY);
    });

    it("copes with a zero height", () => {
      expect(compose(shots.about, { w: 100, h: 0 }).mvp.every(Number.isFinite)).toBe(true);
      // the eye keeps its height, and a hill under it lifts it clear
      expect(compose(shots.hero, wide).eyeR[2]).toBeCloseTo(shots.hero.eye[2], 6);
      expect(compose(shots.hero, wide, { ground: () => 2000 }).eyeR[2]).toBeCloseTo(2.08, 6);
      expect(compose(shots.hero, wide, { ground: () => null }).eyeR[2]).toBeCloseTo(shots.hero.eye[2], 6);
    });
  });
});

describe("static paths", () => {
  const expectStatic = async (t, reason) => {
    const w = await start(t.root, t.win);
    expect(w).toBeNull();
    expect(t.root.dataset.world).toBe("static");
    expect(t.root.dataset.worldReason).toBe(reason);
    expect(t.doc.documentElement.dataset.world).toBe("static");
    expect(t.doc.documentElement.dataset.worldReason).toBe(reason);
    expect(t.doc.querySelector("canvas")).toBeNull();
    expect(t.requests).toHaveLength(0);
  };

  it("honours reduced motion", async () => {
    await expectStatic(build({ media: { "(prefers-reduced-motion: reduce)": true } }), "reduced-motion");
  });
  it("needs WebGL2", async () => {
    await expectStatic(build({ gl: null }), "no-webgl");
  });
  it("does not run on WebGL1 alone", async () => {
    await expectStatic(build({ gl: null, gl1: true }), "webgl1-missing-extensions");
  });
  it("needs vertex texture fetch", async () => {
    await expectStatic(build({ glOpts: { vtf: 0 } }), "no-webgl2");
  });
  it("needs fetch", async () => {
    await expectStatic(build({ noFetch: true }), "no-fetch");
  });
  it("leaves software rasterisers to the stills", async () => {
    await expectStatic(build({ glOpts: { debugInfo: true, renderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)" } }), "software-gl");
    await expectStatic(build({ glOpts: { renderer: "llvmpipe (LLVM 15.0.7, 256 bits)" } }), "software-gl");
  });
});

async function boot(o = {}) {
  const t = build(o);
  const past = fakePast();
  const w = await start(t.root, t.win, past.load);
  return { ...t, w, st: w ? w.state : null, past };
}
const marks = (t, cls) => [...t.doc.querySelectorAll(`.wp.${cls}`)].map((el) => el.dataset.wpMarker);
const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };
// run the takeover wait and the ten probe frames
const warm = (t) => { t.frame(700); t.run(9); };

describe("live path", () => {
  it("builds the canvas, waits out the takeover, probes, then loads the core grid", async () => {
    const t = await boot({ now: 100 });
    const canvas = t.doc.querySelector("canvas.world-canvas");
    expect(canvas.parentElement).toBe(t.doc.querySelector(".world"));
    expect(t.doc.querySelector(".world").firstChild).toBe(canvas);
    expect(canvas.getAttribute("aria-hidden")).toBe("true");
    expect(t.requests.map((r) => r[0])).toEqual(["/t/wide.bin", "/t/peaks.json"]);
    expect(t.requests[0][1]).toEqual({ priority: "low" });
    // the shader compile was still running: waited in 16 ms steps
    expect(t.delays).toContain(16);
    expect(t.root.__world).toBe(t.st);
    // 1280 x 800 css px at the pixel ratio of tier 2, the hint default (1.5)
    expect(canvas.width).toBe(1920);
    expect(canvas.height).toBe(1200);
    expect(t.root.dataset.world).toBeUndefined();

    const bakes = t.calls("drawArrays").length;
    t.frame(100);
    expect(t.calls("drawArrays")).toHaveLength(bakes);
    expect(t.root.dataset.world).toBeUndefined();
    expect(t.raf.cb).toBeTruthy();

    t.frame(700);
    expect(t.root.dataset.world).toBe("live");
    expect(t.doc.documentElement.dataset.world).toBe("live");
    expect(t.root.dataset.worldReason).toBe("webgl2");
    expect(t.root.dataset.worldShot).toBe("hero");
    // a few chunks of ground, far fewer triangles than the grid holds
    const drawn = t.calls("drawElements");
    expect(drawn.length).toBeGreaterThan(1);
    expect(drawn.reduce((n, c) => n + c[2], 0)).toBeGreaterThan(300);
    expect(t.requests).toHaveLength(2);
    t.run(8);
    expect(t.requests).toHaveLength(2);
    t.run(1);
    expect(t.root.dataset.worldFrameMs).toBe("0.00");
    await t.settle();
    expect(t.requests.map((r) => r[0])).toEqual(["/t/wide.bin", "/t/peaks.json", "/t/core.bin"]);
    expect(t.calls("framebufferTexture2D")).toHaveLength(2);
    expect(t.w.state.lost).toBe(false);
  });

  it("starts the clock at zero when the first frame is at time 0", async () => {
    const t = await boot({ now: 700 });
    t.frame(0, 700);
    expect(t.st.t0).toBe(0);
    t.frame(0, 700);
    expect(t.root.dataset.world).toBe("live");
  });

  it("uses the small grids on narrow screens and on coarse pointers", async () => {
    const phone = await boot({ width: 500, height: 900 });
    expect(phone.requests[0][0]).toBe("/t/wide-small.bin");
    warm(phone);
    await phone.settle();
    expect(phone.requests[2][0]).toBe("/t/core-small.bin");
    const coarse = await boot({ media: { "(pointer: coarse)": true, "(pointer: fine)": false } });
    expect(coarse.requests[0][0]).toBe("/t/wide-small.bin");
    expect(coarse.handlers.pointermove).toHaveLength(1);
    expect(coarse.st.dpr).toBe(1.5);
  });

  it("works without matchMedia and navigator", async () => {
    const t = await boot({ noMatchMedia: true, navigator: null });
    expect(t.w).not.toBeNull();
    expect(t.handlers.pointermove).toHaveLength(1);
  });

  it("stops when the first frames are slow", async () => {
    // slow enough that the probe's retry at 1x pixels fails too
    const t = await boot({ syncCost: 60 });
    const canvas = t.doc.querySelector("canvas");
    t.frame(700);
    expect(t.root.dataset.world).toBe("live");
    t.run(20);
    expect(t.root.dataset.world).toBe("static");
    expect(t.doc.documentElement.dataset.world).toBe("static");
    expect(t.root.dataset.worldReason).toBe("slow-first-frame");
    expect(t.root.dataset.worldFrameMs).toBe("60.00");
    expect(t.doc.documentElement.dataset.explore).toBe("0");
    expect(canvas.isConnected).toBe(false);
    expect(t.raf.cb).toBeNull();
    expect(t.st.lost).toBe(true);
    expect(t.calls("deleteProgram")).toHaveLength(4);
    expect(t.handlers.scroll).toHaveLength(0);
    expect(t.handlers.resize).toHaveLength(0);
    expect(t.ros[0].disconnected).toBe(true);
    t.visible("hidden");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.st.visible).toBe(true);
    await t.settle();
    expect(t.requests.map((r) => r[0])).not.toContain("/t/core.bin");
  });

  it("gives up after one very slow frame instead of ten, at 2x and again at 1x", async () => {
    const t = await boot({ syncCost: 60 });
    t.frame(700);
    // the first frame pays for first use and is not judged
    expect(t.root.dataset.world).toBe("live");
    t.run(1);
    expect(t.root.dataset.worldQuality).toBe("1x");
    expect(t.root.dataset.world).toBe("live");
    t.run(2);
    expect(t.root.dataset.world).toBe("static");
    expect(t.root.dataset.worldReason).toBe("slow-first-frame");
    expect(t.root.dataset.worldFrameMs).toBe("60.00");
  });

  it("runs software GL and very slow frames under freeze (e2e in CI)", async () => {
    const t = await boot({ syncCost: 60, glOpts: { renderer: "SwiftShader" }, store: { "terrain-freeze": "{}" } });
    expect(t.w).not.toBeNull();
    warm(t);
    expect(t.root.dataset.world).toBe("live");
  });

  it("takes the slow-frame path from a forced frame time, however fast the host draws (e2e)", async () => {
    const t = await boot({ store: { "terrain-frame-ms": "200" } });
    t.frame(700);
    expect(t.root.dataset.world).toBe("live");
    t.run(1);
    expect(t.root.dataset.worldQuality).toBe("1x");
    t.run(2);
    expect(t.root.dataset.world).toBe("static");
    expect(t.root.dataset.worldReason).toBe("slow-first-frame");
    expect(t.root.dataset.worldFrameMs).toBe("200.00");
  });

  it("stays live when the forced frame time is fast, however slow the host draws (e2e)", async () => {
    const t = await boot({ syncCost: 60, store: { "terrain-frame-ms": "2" } });
    warm(t);
    expect(t.root.dataset.world).toBe("live");
    expect(t.root.dataset.worldFrameMs).toBe("2.00");
    expect(t.root.dataset.worldTierReason).toBe("probe");
  });

  it("keeps the freeze above a forced slow frame time: the e2e harness hides the freeze on software GL (#1079)", async () => {
    const t = await boot({ store: { "terrain-freeze": "{}", "terrain-frame-ms": "200" } });
    warm(t);
    expect(t.root.dataset.world).toBe("live");
  });

  it("keeps the canvas within 4K pixels on big high-density screens", async () => {
    const t = await boot();
    t.win.innerWidth = 3840;
    t.win.innerHeight = 2160;
    t.fire("resize");
    const canvas = t.doc.querySelector("canvas");
    expect([canvas.width, canvas.height]).toEqual([3840, 2160]);
    t.win.innerWidth = 2560;
    t.win.innerHeight = 1600;
    t.fire("resize");
    expect(canvas.width).toBe(3643);
  });

  it("names software rasterisers", () => {
    expect(["SwiftShader Device", "llvmpipe", "softpipe", "Microsoft Basic Render Driver (software)"].every(isSoftwareGL)).toBe(true);
    expect(["Apple M3 Ultra", "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11)", "Adreno (TM) 642L", ""].some(isSoftwareGL)).toBe(false);
  });

  it("is not stopped by a slow first frame under freeze", async () => {
    const t = await boot({ syncCost: 20, now: 100, store: { "terrain-freeze": "{}" } });
    t.frame(100);
    t.run(12);
    expect(t.root.dataset.world).toBe("live");
    expect(t.root.dataset.worldShot).toBe("hero");
    expect(t.raf.cb).toBeNull();
    // fixed light and camera: no first-light glow, no wait for the takeover
    expect(t.handlers.pointermove).toHaveLength(1);
    t.fire("scroll");
    expect(t.raf.cb).toBeTruthy();
  });

  it("shows the camera at the frozen page position", async () => {
    const t = await boot({ store: { "terrain-freeze": '{"y":2210}' } });
    t.frame(1000);
    expect(t.root.dataset.worldShot).toBe("high-vista");
  });

  it("skips the core grid when nothing is set to load it", async () => {
    const t = await boot();
    t.st.afterProbe = null;
    warm(t);
    await t.settle();
    expect(t.requests).toHaveLength(2);
    expect(t.root.dataset.world).toBe("live");
  });

  describe("core grid after the probe", () => {
    it("survives a rejected fetch and an empty body", async () => {
      const bad = await boot({ fetchOver: { "/t/core.bin": () => Promise.reject(new Error("net")) } });
      warm(bad);
      await bad.settle();
      expect(bad.calls("framebufferTexture2D")).toHaveLength(1);
      expect(bad.root.dataset.world).toBe("live");
      const empty = await boot({ fetchOver: { "/t/core.bin": () => Promise.resolve({ arrayBuffer: async () => undefined }) } });
      warm(empty);
      await empty.settle();
      expect(empty.calls("framebufferTexture2D")).toHaveLength(1);
      const corrupt = await boot({ fetchOver: { "/t/core.bin": () => Promise.resolve({ arrayBuffer: async () => new ArrayBuffer(8) }) } });
      warm(corrupt);
      await corrupt.settle();
      expect(corrupt.calls("framebufferTexture2D")).toHaveLength(1);
    });

    it("drops the grid when the world stopped before the download finished", async () => {
      const d = deferred();
      const t = await boot({ fetchOver: { "/t/core.bin": () => d.p } });
      warm(t);
      t.fire("pagehide");
      d.resolve({ arrayBuffer: async () => new ArrayBuffer(8) });
      await t.settle();
      expect(t.calls("framebufferTexture2D")).toHaveLength(1);
    });

    it("drops the grid when the world stopped while it was being built", async () => {
      const d = deferred();
      const t = await boot({ fetchOver: { "/t/core.bin": () => d.p } });
      warm(t);
      t.hook.onTimeout = () => t.fire("pagehide");
      d.resolve({ arrayBuffer: async () => bin("terrain-core-small.bin").slice(0) });
      await t.settle();
      expect(t.calls("framebufferTexture2D")).toHaveLength(1);
    });
  });
});

describe("page furniture", () => {
  it("builds waypoint markers from the job text", async () => {
    const t = await boot();
    const lis = [...t.doc.querySelectorAll(".world-wps li.wp")];
    expect(lis.map((l) => l.dataset.wpMarker)).toEqual(["4", "3", "2", "1", "0"]);
    expect(lis.map((l) => l.textContent)).toEqual(["Staff Engineer · 2022 - Present", "Tech Lead · 2023", "Engineer · Present", " · 2015 to 2019", "Intern"]);
    const a = lis[0].querySelector("a");
    expect(a.getAttribute("href")).toBe("#job-0");
    expect(a.tabIndex).toBe(-1);
    expect(lis[0].querySelector(".wp-dot")).toBeTruthy();
  });

  it("marks the profile with a dot per stop and, apart from them, the years", async () => {
    const t = await boot();
    const svg = t.doc.querySelector("[data-route-profile]");
    expect(svg.querySelector("path").getAttribute("d")).toMatch(/^M[\d. ]+L/);
    const gs = [...svg.querySelectorAll("g[data-mark]")];
    expect(gs.map((g) => g.dataset.mark)).toEqual(["4", "3", "2", "1", "0"]);
    expect(gs.every((g) => /^translate\(\d/.test(g.getAttribute("transform")) && g.querySelector("circle").getAttribute("r") === "3")).toBe(true);
    expect(gs.some((g) => g.querySelector("text"))).toBe(false);
    // timeline items only (not Tech Lead's 2023), oldest first
    const ys = [...svg.querySelectorAll("text[data-year]")].map((y) => y.textContent);
    expect(ys.slice(0, 2)).toEqual(["2015", "2022"]);
    expect(ys).not.toContain("2023");
  });

  describe("the climb as a timeline", () => {
    // the real résumé's shape: a job with two roles inside, the newest first
    const JOBS = [
      ["LINQ", "December 2024 - February 2026"],
      ["McKinsey", "May 2022 - April 2024"],
      ["BryterCX", "May 2021 - May 2022"],
      ["Effectual", "June 2020 - May 2021"],
      ["Les Schwab", "November 2019 - May 2020"],
      ["ShieldX", "June 2018 - July 2019", [["Researcher", "January 2019 - July 2019"], ["Engineer", "June 2018 - January 2019"]]],
      ["Intern", "January 2017 - June 2017"],
    ];
    const RESUME = MARKUP.replace(/<ul class="timeline">[^]*<\/li>\n<\/ul>/, `<ol class="timeline">${JOBS.map(([t, d, subs], i) => `<li id="job-${i}" class="tl-item" data-waypoint><h3 class="tl-title">${t}</h3><p class="tl-dates">${d}</p>${subs ? `<ol class="tl-sub">${subs.map(([st, sd], j) => `<li id="job-${i}-${j}" data-waypoint><h4>${st}</h4><span class="tl-sub-dates">${sd}</span></li>`).join("")}</ol>` : ""}</li>`).join("")}</ol>`);
    const at = (el) => Number(/translate\(([\d.]+)/.exec(el.getAttribute("transform"))[1]);
    // the strip is 600 wide without layout: x = 8 + k * 584, k from 0.06 to 1
    const xOf = (y) => 8 + 584 * (0.06 + (0.94 * (y - 2017)) / (2026 + 1 / 12 - 2017));
    const strip = async (width) => {
      const t = build({ html: RESUME });
      if (width) Object.defineProperty(t.doc.querySelector("[data-route-profile]"), "clientWidth", { value: width });
      const w = await start(t.root, t.win, fakePast().load);
      const svg = t.doc.querySelector("[data-route-profile]");
      const mark = (id) => svg.querySelector(`g[data-mark="${[...t.doc.querySelectorAll("[data-waypoint]")].reverse().findIndex((e) => e.id === id)}"]`);
      return { ...t, w, st: w.state, svg, mark, years: [...svg.querySelectorAll("text[data-year]")] };
    };

    it("puts each stop at its start date, the summit at the last end date", async () => {
      const t = await strip();
      expect(t.w).toBeTruthy();
      expect(at(t.mark("job-6"))).toBeCloseTo(xOf(2017), 0);
      expect(at(t.mark("job-4"))).toBeCloseTo(xOf(2019 + 10 / 12), 0);
      expect(at(t.mark("job-0"))).toBeCloseTo(xOf(2024 + 11 / 12), 0);
      // a year is as wide early on as late: the line goes on to February 2026
      expect(at(t.mark("job-1")) - at(t.mark("job-2"))).toBeCloseTo(xOf(2022 + 4 / 12) - xOf(2021 + 4 / 12), 0);
      const top = t.years[t.years.length - 1];
      expect(top.textContent).toBe("2026");
      expect(Number(top.getAttribute("x"))).toBe(592);
    });

    it("climbs through a job's roles in date order, with no dot out of order", async () => {
      const t = await strip();
      const xs = [...t.svg.querySelectorAll("g[data-mark]")].sort((a, b) => a.dataset.mark - b.dataset.mark).map(at);
      expect(xs).toEqual([...xs].sort((a, b) => a - b));
      // ShieldX stands with its newest role; its first role is where it began
      expect(at(t.mark("job-5"))).toBe(at(t.mark("job-5-0")));
      expect(at(t.mark("job-5-1"))).toBeCloseTo(xOf(2018 + 5 / 12), 0);
      expect(t.years.find((y) => y.textContent === "2018").getAttribute("x")).toBe(at(t.mark("job-5-1")).toFixed(1));
    });

    it("labels every start year once, in order, apart from each other", async () => {
      const t = await strip();
      expect(t.years.map((y) => y.textContent)).toEqual(["2017", "2018", "2019", "2020", "2021", "2022", "2024", "2026"]);
      expect(t.years.every((y) => y.getAttribute("visibility") === "visible")).toBe(true);
      const xs = t.years.map((y) => Number(y.getAttribute("x")));
      xs.slice(1).forEach((x, i) => expect(x - xs[i]).toBeGreaterThanOrEqual(32));
    });

    it("shows fewer years on a narrow strip, never on top of each other, the summit's always", async () => {
      const t = await strip(300);
      const on = t.years.filter((y) => y.getAttribute("visibility") === "visible");
      expect(on.length).toBeLessThan(t.years.length);
      expect(on[0].textContent).toBe("2017");
      expect(on[on.length - 1].textContent).toBe("2026");
      const xs = on.map((y) => Number(y.getAttribute("x")));
      xs.slice(1).forEach((x, i) => expect(x - xs[i]).toBeGreaterThanOrEqual(32));
    });

    it("spaces the stops evenly, without years, when the jobs carry no dates", async () => {
      const t = build({ html: RESUME.replace(/<p class="tl-dates">[^<]*<\/p>|<span class="tl-sub-dates">[^<]*<\/span>/g, "") });
      await start(t.root, t.win, fakePast().load);
      const svg = t.doc.querySelector("[data-route-profile]");
      expect(svg.querySelectorAll("text[data-year]")).toHaveLength(0);
      const xs = [...svg.querySelectorAll("g[data-mark]")].sort((a, b) => a.dataset.mark - b.dataset.mark).map(at);
      expect(xs[0]).toBeCloseTo(8 + 584 * 0.06, 0);
      expect(xs[xs.length - 1]).toBe(592);
      expect(xs[2] - xs[1]).toBeCloseTo(xs[1] - xs[0], 0);
    });

    it("lights one dot for a job and its newest role, where both stand", async () => {
      const t = await strip();
      warm(t);
      const shieldx = [...t.doc.querySelectorAll("[data-waypoint]")].reverse().findIndex((e) => e.id === "job-5");
      t.scrollTo(t.climbY(shieldx));
      t.run(1);
      expect(t.root.dataset.worldShot).toBe("climb-" + shieldx);
      const lit = [...t.svg.querySelectorAll("[data-mark].is-active")];
      expect(lit.map((g) => g.dataset.mark)).toEqual([String(shieldx), String(shieldx - 1)]);
      expect(new Set(lit.map(at)).size).toBe(1);
    });
  });

  it("works on a page without markers, profile, hud or buttons", async () => {
    const t = await boot({ html: BARE });
    expect(t.doc.querySelector(".world-wps")).toBeNull();
    warm(t);
    t.fire("keydown");
    t.doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(t.root.dataset.world).toBe("live");
    await t.settle();
  });
});

describe("frames", () => {
  it("shows the active climb marker and profile mark", async () => {
    const t = await boot();
    warm(t);
    const seen = [];
    for (let i = 0; i < 5; i++) {
      t.scrollTo(t.climbY(i));
      t.run(1);
      expect(t.root.dataset.worldShot).toBe("climb-" + i);
      // a stop and any other at the same date light up as one dot
      const lit = [...t.doc.querySelectorAll("[data-mark].is-active")];
      expect(lit.map((g) => g.dataset.mark)).toContain(String(i));
      expect(new Set(lit.map((g) => g.getAttribute("transform"))).size).toBe(1);
      expect(marks(t, "is-active").every((m) => m === String(i))).toBe(true);
      seen.push(...marks(t, "is-active"));
    }
    expect(seen.length).toBeGreaterThan(0);
  });

  it("keeps each job's label, at its own width, out from under a panel to the left of its marker", async () => {
    // labels as wide as their words, and a panel that ends just before the marker
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function () { return this.classList.contains("wp-label") ? this.textContent.length * 7 : 0; });
    const t = await boot({ html: MARKUP.replace('<header class="site-header">', '<p class="vista-caption"></p><header class="site-header">'), width: 1440, height: 900 });
    warm(t);
    const place = () => {
      const el = t.doc.querySelector(".wp.is-active"), x = Number(el.style.transform.match(/translate\(([\d.]+)px/)[1]);
      return { x, left: x + parseFloat(el.style.getPropertyValue("--wx")) - el.querySelector(".wp-label").offsetWidth / 2 };
    };
    let seen = 0;
    for (let i = 0; i < 5; i++) {
      const panel = t.doc.querySelector(".vista-caption");
      panel.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 });
      t.scrollTo(t.climbY(i));
      t.run(1);
      if (!t.doc.querySelector(".wp.is-active")) continue;
      seen++;
      const free = place(), edge = Math.floor(free.x) - 12;
      expect(free.left, `${i} centred`).toBeCloseTo(free.x - t.doc.querySelector(".wp.is-active .wp-label").offsetWidth / 2, 0);
      panel.getBoundingClientRect = () => ({ left: 0, top: 0, right: edge, bottom: 900, width: edge, height: 900 });
      t.scrollTo(t.climbY(i) + 1);
      t.run(1);
      expect(place().left, `${i} beside the panel`).toBeCloseTo(edge + 8, 0);
      // one that ends above the label, or starts below its marker, is no matter
      for (const [top, height] of [[0, 1], [899, 1]]) {
        panel.getBoundingClientRect = () => ({ left: 0, top, right: edge, bottom: top + height, width: edge, height });
        t.scrollTo(t.climbY(i) + (top ? 0 : 2));
        t.run(1);
        expect(place().left, `${i} beside something at ${top}`).toBeLessThan(edge);
      }
    }
    expect(seen).toBeGreaterThan(1);
  });

  it("shows route markers in the high vista but no active one, and none elsewhere", async () => {
    const t = await boot();
    warm(t);
    t.scrollTo(2210 - 400);
    t.run(1);
    expect(t.root.dataset.worldShot).toBe("high-vista");
    expect(marks(t, "is-on").length).toBeGreaterThan(0);
    expect(marks(t, "is-active")).toEqual([]);
    expect(t.doc.querySelectorAll("[data-mark].is-active")).toHaveLength(0);
    const on = t.doc.querySelector(".wp.is-on");
    expect(on.style.transform).toMatch(/^translate\([\d.]+px, [\d.]+px\)$/);
    t.scrollTo(0);
    t.run(1);
    expect(marks(t, "is-on")).toEqual([]);
  });

  // the panel with the controls shows after the first picture: names placed in
  // that one tumbled out from under it
  it("names no peak before the controls stand", async () => {
    const t = await boot({});
    t.run(1);
    expect(t.doc.documentElement.dataset.world || t.root.dataset.world).toBe("live");
    expect(t.doc.querySelectorAll(".peak.is-near")).toHaveLength(0);
    t.run(1);
    expect(t.doc.querySelectorAll(".peak.is-near").length).toBeGreaterThan(0);
  });

  it("places peak labels with the label solver and shows them in the wide shots", async () => {
    const t = await boot();
    warm(t);
    const pk = [...t.doc.querySelectorAll(".peak")];
    const near = pk.filter((p) => p.classList.contains("is-near"));
    expect(near.length).toBeGreaterThan(0);
    const px = /^-?[\d.]+px$/;
    expect(near.every((p) => /^translate\(/.test(p.style.transform) && ["--lx", "--ly", "--lt", "--lead"].every((v) => px.test(p.style.getPropertyValue(v))))).toBe(true);
    expect(near.every((p) => p.dataset.label === "full")).toBe(true);
    expect(near.filter((p) => p.classList.contains("is-on")).length).toBe(near.length);
    expect(pk.filter((p) => !p.classList.contains("is-near")).every((p) => !p.classList.contains("is-on"))).toBe(true);
    // a shot without labels keeps the dots but hides the names
    t.scrollTo(1010 - 400);
    t.run(1);
    expect(t.root.dataset.worldShot).toBe("foothills");
    expect(pk.filter((p) => p.classList.contains("is-on"))).toHaveLength(0);
  });

  it("writes the heads-up readout only when it changes", async () => {
    const t = await boot({ store: { "terrain-freeze": '{"y":0}' } });
    const hud = t.doc.querySelector("[data-world-hud]");
    t.frame(1000);
    const first = hud.textContent;
    expect(first).toMatch(/^\d+\.\d{4}° N \d+\.\d{4}° W · [\d,]+ ft · heading \d{3}°$/);
    const set = vi.spyOn(hud, "textContent", "set");
    t.fire("scroll");
    t.frame(1016);
    expect(set).not.toHaveBeenCalled();
    t.scrollTo(2210 - 400);
    t.frame(1032);
    expect(hud.textContent).toBe(first);
  });

  it("reads zero feet when the eye is off the grid", async () => {
    const t = await boot();
    warm(t);
    t.st.mode = "explore";
    t.st.base = { name: "far", eye: [500, 500, 5], look: [0, 0, 1], fov: 40, labels: false };
    t.fire("scroll");
    t.run(1);
    expect(t.doc.querySelector("[data-world-hud]").textContent).toContain(" 0 ft ");
  });

  it("eases a drag offset home when the story moves to the next section", async () => {
    const t = await boot();
    warm(t);
    t.fire("pointerdown", t.ptr());
    t.fire("pointermove", t.ptr({ clientX: 300, timeStamp: 100 }));
    t.fire("pointerup", t.ptr());
    const yaw = t.st.orbit.yaw;
    expect(Math.abs(yaw)).toBeGreaterThan(0.1);
    t.scrollTo(1010 - 400);
    t.run(1);
    expect(t.st.homeUntil).toBeGreaterThan(0);
    t.run(60, 50);
    expect(Math.abs(t.st.orbit.yaw)).toBeLessThan(Math.abs(yaw) / 10);
  });

  it("keeps animating for seven seconds, then idles until an event", async () => {
    const t = await boot();
    warm(t);
    expect(t.raf.cb).toBeTruthy();
    t.run(200, 100);
    expect(t.raf.cb).toBeNull();
    t.fire("scroll");
    expect(t.raf.cb).toBeTruthy();
  });

  it("follows the pointer with parallax", async () => {
    const t = await boot();
    warm(t);
    t.run(200, 100);
    t.fire("pointermove", t.ptr({ pointerId: 9, clientX: 1280, clientY: 800 }));
    expect(t.st.tx).toBe(1);
    expect(t.st.ty).toBe(1);
    t.run(5);
    expect(t.st.px).toBeGreaterThan(0);
  });

  it("loads the later layers only once their programs are built, or after eight seconds", async () => {
    const go = async (ready) => {
      const t = await boot();
      const now = t.win.setTimeout;
      t.win.setTimeout = (fn, ms) => (ms === 16 ? t.timers.push({ fn }) : now(fn, ms));
      const param = t.gl.getProgramParameter;
      const drv = { ready };
      t.gl.getProgramParameter = (p, k) => (k === "COMPLETION_STATUS_KHR" ? drv.ready : param(p, k));
      warm(t);
      return { t, drv, asked: () => t.requests.filter((r) => /core/.test(r[0])).length, wait: () => { const w = t.timers.splice(0); w.forEach((x) => x.fn()); return w.length; } };
    };
    const a = await go(false);
    // the programs are asked for at once, the data not yet
    expect(a.t.calls("linkProgram").length).toBeGreaterThan(6);
    expect([a.asked(), a.t.st.built, a.wait(), a.asked()]).toEqual([0, false, 2, 0]);
    a.drv.ready = true;
    a.wait();
    expect([a.asked(), a.t.st.built]).toEqual([1, true]);
    // a driver that never says so
    const b = await go(false);
    b.t.clock.t += 8001;
    b.wait();
    expect([b.asked(), b.t.st.built]).toEqual([1, true]);
    // gone meanwhile
    const c = await go(false);
    c.t.fire("pagehide", {});
    c.wait();
    expect([c.asked(), c.t.st.built]).toEqual([0, false]);
  });

  it("asks for no frame when the pointer event repeats the last position", async () => {
    const t = await boot();
    warm(t);
    t.fire("pointermove", t.ptr({ pointerId: 9, clientX: 300, clientY: 200 }));
    t.run(200, 100);
    expect(t.raf.cb).toBeNull();
    t.fire("pointermove", t.ptr({ pointerId: 9, clientX: 300, clientY: 200 }));
    expect(t.raf.cb).toBeNull();
    t.fire("pointermove", t.ptr({ pointerId: 9, clientX: 300, clientY: 201 }));
    expect(t.raf.cb).toBeTruthy();
  });

  it("animates the light when the theme changes", async () => {
    const t = await boot();
    warm(t);
    t.run(200, 100);
    t.doc.documentElement.dataset.theme = "light";
    await t.settle();
    expect(t.st.dayTo).toBe(1);
    expect(t.raf.cb).toBeTruthy();
    t.run(1, 550);
    expect(t.st.day).toBeCloseTo(0.5, 1);
    t.run(3, 400);
    expect(t.st.day).toBe(1);
    // flipping and flipping back in one go changes nothing
    t.doc.documentElement.dataset.theme = "dark";
    t.doc.documentElement.dataset.theme = "light";
    await t.settle();
    expect(t.st.dayTo).toBe(1);
    t.run(200, 100);
    t.doc.documentElement.dataset.theme = "dark";
    await t.settle();
    expect(t.st.dayTo).toBe(0);
    t.doc.documentElement.dataset.theme = "light";
    t.doc.documentElement.dataset.theme = "dark";
    await t.settle();
    expect(t.st.dayTo).toBe(0);
  });

  it("starts in the light theme", async () => {
    const t = await boot({ theme: "light" });
    expect(t.st.day).toBe(1);
    warm(t);
    expect(t.st.day).toBe(1);
  });

  it("drops the frame already asked for when the page hides, so no draw lands after it", async () => {
    const t = await boot();
    warm(t);
    expect(t.raf.cb).toBeTruthy();
    const draws = t.st.draws;
    t.visible("hidden");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.win.cancelAnimationFrame).toHaveBeenCalled();
    expect(t.st.raf).toBe(0);
    expect(t.frame()).toBe(false);
    expect(t.st.draws).toBe(draws);
    // visible again: a new frame is asked for and draws
    t.visible("visible");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.run(2)).toBe(2);
    expect(t.st.draws).toBe(draws + 1);
  });

  it("pauses while hidden, resumes when visible, and redraws on resize", async () => {
    const t = await boot();
    warm(t);
    t.run(200, 100);
    t.visible("hidden");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.st.visible).toBe(false);
    t.fire("scroll");
    expect(t.raf.cb).toBeNull();
    t.visible("visible");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.raf.cb).toBeTruthy();
    t.run(200, 100);
    t.win.innerWidth = 900;
    t.win.innerHeight = 600;
    t.win.devicePixelRatio = 1;
    t.fire("resize");
    const canvas = t.doc.querySelector("canvas");
    expect([canvas.width, canvas.height]).toEqual([900, 600]);
    expect(t.raf.cb).toBeTruthy();
    t.run(200, 100);
    t.ros[0].cb();
    expect(t.ros[0].observed).toEqual([t.doc.body]);
    expect(t.raf.cb).toBeTruthy();
  });

  it("stops on a lost context and on pagehide", async () => {
    const t = await boot();
    warm(t);
    const lost = new Event("webglcontextlost", { cancelable: true });
    t.doc.querySelector("canvas").dispatchEvent(lost);
    expect(lost.defaultPrevented).toBe(true);
    expect(t.root.dataset.worldReason).toBe("context-lost");
    expect(t.root.dataset.world).toBe("static");
    expect(t.win.cancelAnimationFrame).toHaveBeenCalled();
    const u = await boot();
    warm(u);
    u.fire("pagehide");
    expect(u.root.dataset.worldReason).toBe("pagehide");
    expect(u.handlers.pagehide).toHaveLength(0);
    // a drag after the stop is ignored
    u.fire("pointerdown", u.ptr());
    expect(u.st.orbit.dragging).toBe(false);
  });
});

describe("interaction", () => {
  const live = async (o) => { const t = await boot(o); warm(t); return t; };
  const q = (t, s) => t.doc.querySelector(s);
  const explore = (t) => q(t, "button[data-explore]").click();

  describe("story mode", () => {
    it("turns the view on a drag in the open gaps", async () => {
      const t = await live();
      t.fire("pointerdown", t.ptr());
      expect(t.st.orbit.dragging).toBe(true);
      t.fire("pointermove", t.ptr({ clientX: 200, clientY: 130, timeStamp: 50 }));
      expect(t.st.orbit.yaw).toBeCloseTo(-0.25);
      expect(t.st.orbit.pitch).toBeCloseTo(0.075);
      t.fire("pointermove", t.ptr({ pointerId: 5, clientX: 0 }));
      expect(t.st.orbit.yaw).toBeCloseTo(-0.25);
      t.fire("pointerup", t.ptr());
      expect(t.st.orbit.dragging).toBe(false);
      t.run(3);
      expect(t.st.orbitMoving).toBe(true);
    });

    it("ignores drags that start on the page content", async () => {
      const t = await live();
      for (const sel of [".hero-title", ".site-header a", ".world button", ".section"]) {
        t.fire("pointerdown", t.ptr({ target: q(t, sel) }));
        expect(t.st.orbit.dragging).toBe(false);
      }
      t.fire("pointerdown", t.ptr({ target: t.doc }));
      expect(t.st.orbit.dragging).toBe(true);
      t.fire("pointerup", t.ptr());
      t.fire("pointerdown", t.ptr({ target: null }));
      expect(t.st.orbit.dragging).toBe(true);
    });

    it("lets vertical touch swipes scroll and turns on horizontal ones", async () => {
      const t = await live();
      t.fire("pointerdown", t.ptr({ pointerType: "touch" }));
      t.fire("pointermove", t.ptr({ pointerType: "touch", clientX: 105, clientY: 200, timeStamp: 30 }));
      expect(t.st.orbit.yaw).toBe(0);
      expect(t.st.orbit.pitch).toBe(0);
      t.fire("pointermove", t.ptr({ pointerType: "touch", clientX: 205, clientY: 205, timeStamp: 60 }));
      expect(t.st.orbit.yaw).toBeLessThan(-0.2);
      expect(t.st.orbit.pitch).toBe(0);
      t.fire("pointercancel", t.ptr());
      expect(t.st.orbit.dragging).toBe(false);
    });

    it("does not pan on shift, and two fingers just drag", async () => {
      const t = await live();
      t.fire("pointerdown", t.ptr({ shiftKey: true }));
      t.fire("pointerdown", t.ptr({ pointerId: 2, clientX: 300 }));
      t.fire("pointermove", t.ptr({ shiftKey: true, clientX: 150, timeStamp: 40 }));
      expect(t.st.orbit.panX).toBe(0);
      expect(t.st.orbit.yaw).not.toBe(0);
      t.fire("pointerup", t.ptr());
      expect(t.st.orbit.dragging).toBe(true);
      t.fire("pointerup", t.ptr({ pointerId: 2 }));
      expect(t.st.orbit.dragging).toBe(false);
    });

    it("ignores the wheel and the keyboard", async () => {
      const t = await live();
      const wheel = new WheelEvent("wheel", { deltaY: 100, cancelable: true, bubbles: true });
      q(t, ".world").dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(false);
      expect(t.st.orbit.zoom).toBe(1);
      const key = new KeyboardEvent("keydown", { key: "ArrowLeft", cancelable: true, bubbles: true });
      t.doc.dispatchEvent(key);
      expect(key.defaultPrevented).toBe(false);
      expect(t.st.orbit.yaw).toBe(0);
    });

    it("resets on a double click in the gaps but not on the content", async () => {
      const t = await live();
      t.st.orbit.yaw = 0.5;
      t.fire("dblclick", { target: q(t, ".section") });
      expect(t.st.orbit.yaw).toBe(0.5);
      t.fire("dblclick", { target: q(t, "#gap") });
      expect(t.st.orbit.yaw).toBe(0);
    });

    it("pins a peak label with its button", async () => {
      const t = await live();
      const li = q(t, ".peak");
      li.querySelector(".peak-btn").click();
      expect(li.classList.contains("is-pinned")).toBe(true);
      li.querySelector(".peak-btn").click();
      expect(li.classList.contains("is-pinned")).toBe(false);
    });
  });

  describe("explore mode", () => {
    it("toggles with the button", async () => {
      const t = await live();
      const btn = q(t, "button[data-explore]"), reset = q(t, "[data-world-reset]");
      expect(reset.hidden).toBe(true);
      expect(q(t, ".peak-btn").tabIndex).toBe(0);
      btn.click();
      expect(t.st.mode).toBe("explore");
      expect(t.st.base.name).toBe("hero");
      expect(btn.getAttribute("aria-pressed")).toBe("true");
      expect(btn.textContent).toBe("Back to the résumé");
      expect(reset.hidden).toBe(false);
      expect(t.root.dataset.explore).toBe("1");
      expect(t.doc.documentElement.dataset.explore).toBe("1");
      expect([...t.doc.querySelectorAll(".peak-btn, .wp a")].every((b) => b.tabIndex === 0)).toBe(true);
      btn.click();
      expect(t.st.mode).toBe("story");
      expect(t.st.base).toBeNull();
      expect(btn.getAttribute("aria-pressed")).toBe("false");
      expect(btn.textContent).toBe("Explore the terrain");
      expect(reset.hidden).toBe(true);
      expect(t.root.dataset.explore).toBe("0");
      expect([...t.doc.querySelectorAll(".peak-btn, .wp a")].every((b) => b.tabIndex === -1)).toBe(true);
    });

    it("holds the camera where it was while the page scrolls", async () => {
      const t = await live();
      explore(t);
      t.scrollTo(2210 - 400);
      t.run(1);
      expect(t.root.dataset.worldShot).toBe("hero");
    });

    it("zooms with the wheel", async () => {
      const t = await live();
      explore(t);
      const wheel = new WheelEvent("wheel", { deltaY: 200, cancelable: true, bubbles: true });
      q(t, ".world").dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(true);
      expect(t.st.orbit.zoom).toBeCloseTo(Math.exp(0.3));
      expect(t.raf.cb).toBeTruthy();
    });

    it("drags freely on the map but not on links and buttons", async () => {
      const t = await live();
      explore(t);
      t.fire("pointerdown", t.ptr({ target: q(t, ".section") }));
      expect(t.st.orbit.dragging).toBe(true);
      t.fire("pointermove", t.ptr({ clientY: 160, timeStamp: 50 }));
      expect(t.st.orbit.pitch).toBeCloseTo(0.15);
      t.fire("pointerup", t.ptr());
      for (const sel of ["button[data-explore]", ".site-header a"]) {
        t.fire("pointerdown", t.ptr({ target: q(t, sel) }));
        expect(t.st.orbit.dragging).toBe(false);
      }
      t.fire("pointerdown", t.ptr({ target: t.doc }));
      expect(t.st.orbit.dragging).toBe(true);
    });

    it("pinches to zoom", async () => {
      const t = await live();
      explore(t);
      t.fire("pointerdown", t.ptr({ pointerId: 1, clientX: 100, clientY: 100 }));
      t.fire("pointerdown", t.ptr({ pointerId: 2, clientX: 200, clientY: 100 }));
      t.fire("pointermove", t.ptr({ pointerId: 2, clientX: 300, clientY: 100 }));
      expect(t.st.orbit.zoom).toBeCloseTo(0.5);
      t.fire("pointerup", t.ptr({ pointerId: 2 }));
      t.fire("pointerup", t.ptr({ pointerId: 1 }));
      expect(t.st.orbit.dragging).toBe(false);
    });

    it("starts a pinch from two fingers on the same spot", async () => {
      const t = await live();
      explore(t);
      t.fire("pointerdown", t.ptr({ pointerId: 1 }));
      t.fire("pointerdown", t.ptr({ pointerId: 2 }));
      t.fire("pointermove", t.ptr({ pointerId: 2, clientX: 200 }));
      expect(t.st.orbit.zoom).toBe(1);
      t.fire("pointermove", t.ptr({ pointerId: 2, clientX: 300 }));
      expect(t.st.orbit.zoom).toBeCloseTo(0.5);
    });

    it("pans with shift or the right button", async () => {
      const t = await live();
      explore(t);
      t.fire("pointerdown", t.ptr({ shiftKey: true }));
      t.fire("pointermove", t.ptr({ shiftKey: true, clientX: 150, clientY: 130, timeStamp: 20 }));
      const { panX, panN } = t.st.orbit;
      expect(Math.hypot(panX, panN)).toBeGreaterThan(0.5);
      t.fire("pointerup", t.ptr());
      t.fire("pointerdown", t.ptr({ button: 2 }));
      t.fire("pointermove", t.ptr({ button: 2, clientX: 160, timeStamp: 20 }));
      expect(t.st.orbit.panX).not.toBe(panX);
      expect(t.st.orbit.yaw).toBe(0);
    });

    it("pans from the current camera when no base shot is held", async () => {
      const t = await live();
      explore(t);
      t.st.base = null;
      t.fire("pointerdown", t.ptr({ shiftKey: true }));
      t.fire("pointermove", t.ptr({ shiftKey: true, clientX: 150, timeStamp: 20 }));
      expect(t.st.orbit.panX).not.toBe(0);
      t.run(1);
      expect(t.root.dataset.worldShot).toBe("hero");
    });

    it("steers with the keyboard and leaves on Escape", async () => {
      const t = await live();
      explore(t);
      const press = (key, target = t.doc) => {
        const e = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true });
        target.dispatchEvent(e);
        return e;
      };
      expect(press("ArrowLeft").defaultPrevented).toBe(true);
      expect(t.st.orbit.yaw).toBeCloseTo(0.08);
      expect(press("+").defaultPrevented).toBe(true);
      expect(t.st.orbit.zoom).toBeLessThan(1);
      expect(press("q").defaultPrevented).toBe(false);
      const field = t.doc.createElement("input");
      t.doc.body.appendChild(field);
      expect(press("ArrowRight", field).defaultPrevented).toBe(false);
      expect(t.st.orbit.yaw).toBeCloseTo(0.08);
      const focus = vi.spyOn(q(t, "button[data-explore]"), "focus");
      press("Escape");
      expect(t.st.mode).toBe("story");
      expect(focus).toHaveBeenCalled();
    });

    it("leaves on Escape when there is no explore button", async () => {
      const t = await live({ html: BARE });
      t.st.setMode("explore");
      expect(t.st.mode).toBe("explore");
      t.doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(t.st.mode).toBe("story");
    });

    it("resets on a double click and with the reset button", async () => {
      const t = await live();
      explore(t);
      t.st.orbit.yaw = 1;
      t.fire("dblclick", { target: q(t, ".section") });
      expect(t.st.orbit.yaw).toBe(0);
      t.st.orbit.zoom = 2;
      q(t, "[data-world-reset]").click();
      expect(t.st.orbit.zoom).toBe(1);
      expect(t.st.mode).toBe("explore");
    });

    it("opens on a job's climb shot from its map button", async () => {
      const t = await live();
      const btns = [...t.doc.querySelectorAll("[data-map-wp]")];
      expect(btns).toHaveLength(5);
      // job-0 is the newest entry: the last route index
      btns[0].click();
      expect(t.st.mode).toBe("explore");
      expect(t.st.base.name).toBe("climb-4");
      t.run(2);
      expect(t.root.dataset.worldShot).toBe("climb-4");
      // the nested item keeps its own index
      btns[1].click();
      expect(t.st.base.name).toBe("climb-3");
      btns[4].click();
      expect(t.st.base.name).toBe("climb-0");
      expect(t.st.base.waypoint).toBe(0);
    });
  });
});

describe("peak label layout", () => {
  // the real markup's label spans, a hero card, and measured sizes: two-line
  // labels w x 38, one-line labels cw x 20
  const HTML = MARKUP.replace(/<button class="peak-btn">([^<]*)<\/button>/g, '<button class="peak-btn"><span class="peak-label"><span class="peak-name">$1</span><span class="peak-elev">1 ft</span></span></button>')
    .replace('<h1 class="hero-title">Hi</h1>', '<h1 class="hero-title">Hi</h1><div class="hero-text">card</div>');
  const sizes = (w, cw) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function () { return this.closest(".is-compact") ? cw : w; });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function () { return this.closest(".is-compact") ? 20 : 38; });
  };
  // extra rectangles on top of the harness layout
  const rectsFor = (map) => {
    const base = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      for (const [sel, r] of map) if (this.matches(sel)) return r;
      return base.call(this);
    };
    return () => (Element.prototype.getBoundingClientRect = base);
  };
  const dotsY = (t) => [...t.doc.querySelectorAll(".peak.is-near")].map((p) => Number(/, ([-\d.]+)px/.exec(p.style.transform)[1]));

  it("pushes the picture down only as far as needed, never too low, blended by weight", () => {
    expect(frameDrop(500, 400, 800, 60, 90, 1)).toBe(0);
    expect(frameDrop(500, 480, 800, 60, 90, 1)).toBe(40);
    expect(frameDrop(500, 480, 800, 60, 90, 0.5)).toBe(20);
    expect(frameDrop(500, 700, 800, 60, 90, 1)).toBe(210);
    expect(frameDrop(700, 700, 800, 60, 90, 1)).toBe(10);
    // already lower than the floor: up to it
    expect(frameDrop(750, 700, 800, 60, 90, 1)).toBe(-40);
    // a tall screen with open sky under the panel: up to 70 % of the height
    expect(frameDrop(1100, 500, 1180, 60, 90, 1)).toBeCloseTo(826 - 1100, 6);
    expect(frameDrop(1100, 900, 1180, 60, 90, 1)).toBe(960 - 1100);
    expect(frameDrop(null, 480, 800, 60, 90, 1)).toBe(0);
    expect(frameDrop(500, null, 800, 60, 90, 1)).toBe(0);
    expect(frameDrop(500, 480, 800, 60, 90, 0)).toBe(0);
    expect(frameDrop(500, 480, 800, 60, 90, undefined)).toBe(0);
  });

  it("measures full and one-line label boxes and leaves the compact state as it was", async () => {
    sizes(110, 70);
    const t = await boot({ html: HTML });
    warm(t);
    const id = PEAKS.find((p) => p.kind === "summit").id;
    expect(t.st.labelSize.get(id)).toEqual({ w: 110, h: 38, cw: 70, ch: 20 });
    const el = t.doc.querySelector(`.peak[data-peak="${id}"]`);
    el.classList.add("is-compact");
    t.fire("resize");
    expect(el.classList.contains("is-compact")).toBe(true);
    expect(t.st.labelSize.get(id).cw).toBe(70);
  });

  it("keeps the summits clear of the hero card", async () => {
    sizes(110, 70);
    const t = await boot({ html: HTML });
    warm(t);
    expect(t.ros[0].observed).toEqual([t.doc.body, t.doc.querySelector(".hero-text")]);
    const free = Math.min(...dotsY(t));
    const undo = rectsFor([[".hero-text", { top: 100, left: 0, width: 600, height: free - 50, right: 600, bottom: free + 50 }]]);
    t.fire("scroll");
    t.run(2);
    const framed = Math.min(...dotsY(t));
    expect(framed).toBeGreaterThan(free + 50);
    expect(framed).toBeLessThanOrEqual(800 - 90 + 1);
    // explore drops the framing
    t.st.mode = "explore";
    t.fire("scroll");
    t.run(2);
    expect(Math.min(...dotsY(t))).toBeCloseTo(free, 0);
    undo();
  });

  it("on a phone the summits stand clear of the controls, and only there", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(80);
    let controls;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function () { return this.closest(".peak-label") ? 38 : controls; });
    const top = async (width, bottom, h) => {
      controls = h;
      const t = await boot({ html: HTML.replace("<h1", '<div class="world-ui"></div><h1'), width, height: 900 });
      const undo = rectsFor([[".hero-text", { top: 100, left: 0, width, height: bottom - 100, right: width, bottom }]]);
      t.fire("resize");
      warm(t);
      const y = Math.min(...dotsY(t));
      undo();
      return y;
    };
    // controls 150 high start at 900 - 16 - 150: the highest summit is 40 above them
    const low = await top(500, 660, 44), clear = await top(500, 660, 150);
    expect(clear).toBeLessThanOrEqual(694);
    expect(low).toBeGreaterThan(clear + 12);
    // elsewhere the controls stand in a corner
    expect(await top(1280, 660, 150)).toBe(await top(1280, 660, 44));
    // under a card that fills the screen they are off it, and count for nothing
    expect(await top(500, 890, 150)).toBe(await top(500, 890, 44));
  });

  it("drops the elevation line when two-line labels do not fit, then tucks labels that cannot fit at all", async () => {
    sizes(5000, 60);
    const t = await boot({ html: HTML });
    warm(t);
    const near = [...t.doc.querySelectorAll(".peak.is-near")];
    expect(near.length).toBeGreaterThan(0);
    expect(near.some((p) => p.dataset.label === "compact" && p.classList.contains("is-compact") && p.classList.contains("is-on"))).toBe(true);
    vi.restoreAllMocks();
    sizes(5000, 5000);
    t.fire("resize");
    t.run(2);
    const tucked = [...t.doc.querySelectorAll(".peak.is-near")];
    expect(tucked.every((p) => p.dataset.label === "tucked" && !p.classList.contains("is-on") && !p.classList.contains("is-compact"))).toBe(true);
  });

  it("hides dots that sit under a panel or the nav", async () => {
    sizes(110, 70);
    const t = await boot({ html: HTML });
    const undo = rectsFor([[".site-header", { top: 0, left: 0, width: 1280, height: 800, right: 1280, bottom: 800 }]]);
    warm(t);
    expect(t.doc.querySelectorAll(".peak.is-near")).toHaveLength(0);
    expect(t.doc.querySelectorAll(".peak.is-on")).toHaveLength(0);
    undo();
  });

  it("measures again once web fonts are in", async () => {
    sizes(110, 70);
    const t = build({ html: HTML });
    let ready;
    t.doc.fonts = { ready: new Promise((r) => (ready = r)) };
    const w = await start(t.root, t.win);
    warm(t);
    vi.restoreAllMocks();
    sizes(130, 80);
    ready();
    await Promise.resolve();
    await Promise.resolve();
    const id = PEAKS.find((p) => p.kind === "summit").id;
    expect(w.state.labelSize.get(id)).toEqual({ w: 130, h: 38, cw: 80, ch: 20 });
  });
});

describe("animation", () => {
  // the live markup with the switch on and the controls the template ships
  const ANIM = withPast(MARKUP).replace('data-world-animate="0"', 'data-world-animate="1"').replace(
    "<p data-world-hud></p>",
    '<p data-world-time></p><p data-world-hud></p><button data-world-time-mode hidden>Time machine</button><button data-world-pause aria-pressed="false" hidden>Pause</button>',
  );
  const pin = (time) => ({ "terrain-freeze": JSON.stringify({ y: 1, time }) });
  const q = (t, sel) => t.doc.querySelector(sel);

  it("drops the pending frame timer when the page hides or goes into the back/forward cache", async () => {
    const t = await boot({ html: ANIM });
    warm(t);
    t.run(200, 100);
    // a timer that waits, so the loop has one pending
    t.win.setTimeout = () => 7;
    t.win.clearTimeout = vi.fn();
    const arm = () => { while (t.frame(t.at.now + 100)); expect(t.st.timer).toBe(7); };
    arm();
    t.visible("hidden");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect(t.win.clearTimeout).toHaveBeenCalledWith(7);
    expect(t.st.timer).toBe(0);
    t.visible("visible");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    arm();
    t.fire("pagehide", { persisted: true });
    expect(t.win.clearTimeout).toHaveBeenCalledTimes(2);
    expect(t.st.timer).toBe(0);
    expect(t.frame()).toBe(false);
  });

  it("reads the remembered pause choice", () => {
    expect(pausedPref({ localStorage: { getItem: (k) => (k === "terrain-anim" ? "paused" : null) } })).toBe(true);
    expect(pausedPref({ localStorage: { getItem: () => "on" } })).toBe(false);
    expect(pausedPref({})).toBe(false);
  });

  it("lights the scene from the real sky over Bend at a pinned time and stays still", async () => {
    const t = await boot({ html: ANIM, store: pin("2026-12-26T20:06:00Z") });
    warm(t);
    expect(t.root.dataset.worldSky).toBe("day");
    expect(t.doc.documentElement.dataset.worldSky).toBe("day");
    expect(t.root.dataset.worldAnim).toBe("stop");
    expect(t.root.dataset.worldClock).toBe("now");
    expect(q(t, "p[data-world-time]").textContent).toBe("Bend 12:06 PM, sun 23° above the horizon");
    expect(q(t, "[data-world-pause]").hidden).toBe(false);
    expect(q(t, "[data-world-time-mode]").hidden).toBe(false);
    // shadows baked for the real sun once, then only when it moves
    const bakes = t.calls("framebufferTexture2D").length;
    t.fire("scroll");
    t.run(2);
    expect(t.calls("framebufferTexture2D").length).toBe(bakes);
    expect(t.calls("uniform1f").filter((c) => c[1].name === "uTime").every((c) => c[2] === 0)).toBe(true);
    const night = await boot({ html: ANIM, store: pin("2026-12-27T06:00:00Z") });
    warm(night);
    expect(night.root.dataset.worldSky).toBe("night");
    expect(q(night, "p[data-world-time]").textContent).toMatch(/^Bend 10:00 PM, sun \d+° below the horizon, moon \d+% lit$/);
  });

  it("travels through midday, golden hour and night, baking the light again, and comes back to now", async () => {
    const t = await boot({ html: ANIM, store: pin("2026-12-26T22:14:00Z") });
    warm(t);
    const btn = q(t, "[data-world-time-mode]");
    expect([btn.textContent, btn.getAttribute("aria-label")]).toEqual(["Time machine", null]);
    const o = await t.past.open(t);
    expect(t.past.loads).toEqual(["/t/moments.js"]);
    const bakes = t.calls("framebufferTexture2D").length;
    const step = (go, mode, sky, text) => {
      go();
      expect(t.root.dataset.worldClock).toBe(mode);
      // frozen: the new time applies at once; re-baking waits 250 ms between bakes
      t.at.now += 400;
      t.fire("scroll");
      t.run(1);
      expect(t.root.dataset.worldSky).toBe(sky);
      expect(q(t, "p[data-world-time]").textContent).toMatch(text);
    };
    const to = (iso) => () => o.travel(Date.parse(iso), null);
    step(to("2026-12-26T20:06:00Z"), "moment", "day", /^Bend 12:06 PM, sun 23° above/);
    step(to("2026-12-27T00:12:00Z"), "moment", "golden", /^Bend 4:12 PM/);
    step(to("2026-12-27T06:00:00Z"), "moment", "night", /^Bend 10:00 PM/);
    expect(t.calls("framebufferTexture2D").length).toBeGreaterThan(bakes + 2);
    step(() => btn.click(), "now", "day", /^Bend 2:14 PM, sun 17° above/);
  });

  it("runs on a frame budget: the pace of the wind in use, a slow tick when idle or unfocused, nothing when hidden or paused", async () => {
    // 1:04:30 PM in Bend: the drift of the day's cloud shadows sets the pace
    vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 31, 21, 4, 30));
    const t = await boot({ html: ANIM });
    warm(t);
    t.run(600);
    t.fire("focus", { type: "focus" });
    t.fire("wheel", {});
    t.delays.length = 0;
    t.run(3);
    expect(t.root.dataset.worldAnim).toBe("run");
    // the drawn drift alone, at about 9 m/s
    expect(t.delays).toContain(paceMs(WIND));
    expect(Math.hypot(...t.calls("uniform2fv").filter((c) => c[1].name === "uDrift").pop()[2])).toBeGreaterThan(0);
    // twenty seconds without input: nothing until the clock's next minute
    t.at.now += 21000;
    t.delays.length = 0;
    t.run(2);
    expect(t.root.dataset.worldAnim).toBe("slow");
    expect(t.delays).toContain(30000 + TICK_LATE_MS);
    expect(t.delays).not.toContain(paceMs(WIND));
    t.fire("blur", { type: "blur" });
    t.run(1);
    expect(t.st.focused).toBe(false);
    // hidden: the frame already requested runs, then the plan stops and
    // nothing more is scheduled
    t.visible("hidden");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    t.run(1);
    expect(t.root.dataset.worldAnim).toBe("stop");
    expect(t.frame()).toBe(false);
    t.visible("visible");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    t.run(1);
    // pause: remembered, labelled, stops the loop
    const pauseBtn = q(t, "[data-world-pause]");
    t.win.localStorage.setItem = vi.fn();
    pauseBtn.click();
    expect([pauseBtn.textContent, pauseBtn.getAttribute("aria-pressed"), pauseBtn.getAttribute("aria-label")]).toEqual(["Play", "true", "Play animation"]);
    expect(t.win.localStorage.setItem).toHaveBeenCalledWith("terrain-anim", "paused");
    t.run(1);
    expect(t.root.dataset.worldAnim).toBe("stop");
    delete t.win.localStorage.setItem;
    pauseBtn.click();
    expect([pauseBtn.textContent, pauseBtn.getAttribute("aria-pressed"), pauseBtn.getAttribute("aria-label")]).toEqual(["Pause", "false", "Pause animation"]);
    // live: a new scene time eases in, drawing every frame meanwhile
    const o = await t.past.open(t);
    o.travel(Date.now() + 5 * 3600000, null, 900);
    expect([t.st.timeAt, t.st.timeEase]).toEqual([t.clock.t, 900]);
    expect(t.run(10)).toBe(10);
    t.run(200);
    expect(t.root.dataset.worldClock).toBe("moment");
    // (the sky is worked out again every 10 s of scene time)
    expect(Math.abs(t.st.skyMs - t.st.trip.ms)).toBeLessThan(10000);
    // and back to now over 1.5 s
    q(t, "[data-world-time-mode]").click();
    expect([t.st.timeAt, t.st.timeEase]).toEqual([t.clock.t, 1500]);
    expect(t.run(10)).toBe(10);
  });

  it("draws no more than about 60 frames a second while scrolling and 30 while easing, however fast the screen is", async () => {
    const t = await boot({ html: ANIM });
    warm(t);
    t.run(1200, 8);
    // a 125 Hz screen
    let n = t.st.draws;
    for (let i = 0; i < 125; i++) { t.fire("scroll"); t.run(1, 8); }
    expect(t.st.draws - n).toBeGreaterThan(55);
    expect(t.st.draws - n).toBeLessThan(65);
    t.run(200, 8);
    n = t.st.draws;
    for (let i = 0; i < 125; i++) { t.fire("pointermove", t.ptr({ pointerId: 9, clientX: 1280 * (i % 2), clientY: 800 })); t.run(1, 8); }
    expect(t.st.draws - n).toBeGreaterThan(25);
    expect(t.st.draws - n).toBeLessThan(35);
  });

  it("leans toward the pointer as far in the same time at any frame rate", async () => {
    const lean = async (dt) => {
      const t = await boot();
      warm(t);
      t.run(200, 100);
      t.fire("pointermove", t.ptr({ pointerId: 9, clientX: 1280, clientY: 800 }));
      t.run(1, 25);
      const from = 1 - t.st.px;
      t.run(200 / dt, dt);
      return (1 - t.st.px) / from;
    };
    expect(await lean(25)).toBeCloseTo(Math.exp(-1), 6);
    expect(await lean(50)).toBeCloseTo(Math.exp(-1), 6);
  });

  it("uses fewer pixels while the view moves on a dense screen, and all of them once it rests", async () => {
    const t = await boot({ dpr: 2, store: { "terrain-quality": "high" }, hold: 120 });
    t.win.clearTimeout = vi.fn();
    const canvas = q(t, "canvas"), B = { w: t.gl.drawingBufferWidth, h: t.gl.drawingBufferHeight }, views = () => t.calls("viewport").at(-1).slice(1);
    warm(t);
    // the slow sway of the start is drawn sharp
    t.run(20);
    expect(canvas.style.transform).toBe("");
    t.run(200, 100);
    expect(views()).toEqual([0, 0, B.w, B.h]);
    t.delays.length = 0;
    t.fire("pointermove", t.ptr({ pointerId: 9, clientX: 1280, clientY: 800 }));
    t.run(3, 30);
    // (the lower left part: site.css stretches it from that corner)
    const [x, y, w, h] = views();
    expect([x, y]).toEqual([0, 0]);
    expect(readFileSync("../blog/public/css/site.css", "utf8")).toMatch(/\.world-canvas \{[^}]*transform-origin: 0 100%/);
    // what is sized in pixels follows
    const px = t.calls("uniform2f").filter((c) => c[1].name === "uMoonR").map((c) => c[3]);
    expect(px.at(-1) / px[0]).toBeCloseTo(1 / 0.7, 1);
    expect(w / B.w).toBeCloseTo(0.7, 2);
    expect(h / B.h).toBeCloseTo(0.7, 2);
    // the lower left part, stretched over the page
    const s = canvas.style.transform.match(/[\d.]+/g).map(Number);
    expect([s[0] * w, s.at(-1) * h]).toEqual([expect.closeTo(B.w, 1), expect.closeTo(B.h, 1)]);
    t.run(200, 30);
    // at rest again: the timer brings the sharp picture
    t.timers.at(-1).fn();
    t.run(1, 30);
    expect(views()).toEqual([0, 0, B.w, B.h]);
    expect(canvas.style.transform).toBe("");
    // hidden in the middle of a move: back to all pixels
    t.fire("pointermove", t.ptr({ pointerId: 9, clientX: 0, clientY: 0 }));
    t.run(3, 30);
    t.visible("hidden");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    expect([t.st.fast, t.win.clearTimeout.mock.calls.length > 0]).toEqual([false, true]);
    t.visible("visible");
    t.doc.dispatchEvent(new Event("visibilitychange"));
    t.run(1, 30);
    expect(views()).toEqual([0, 0, B.w, B.h]);
    // and nothing is left behind when the scene stops in a move
    t.fire("pointermove", t.ptr({ pointerId: 9, clientX: 1280, clientY: 800 }));
    t.run(3, 30);
    t.win.clearTimeout.mockClear();
    t.w.stop("pagehide");
    expect(t.win.clearTimeout).toHaveBeenCalledWith(t.st.rest);
  });

  it("draws the emptied canvas again at once when the window changes size, even in the middle of a move", async () => {
    const t = await boot({ html: ANIM });
    warm(t);
    t.run(600);
    for (let i = 0; i < 10; i++) {
      const n = t.st.draws;
      t.win.innerWidth = 1200 + i;
      t.fire("resize");
      t.run(1, 8);
      expect(t.st.draws).toBe(n + 1);
    }
  });

  it("does not leap toward a pointer that comes back after a rest", async () => {
    const t = await boot();
    warm(t);
    t.run(200, 100);
    t.at.now += 5000;
    t.fire("pointermove", t.ptr({ pointerId: 9, clientX: 1280, clientY: 800 }));
    t.run(1, 30);
    expect(t.st.px).toBeGreaterThan(0);
    expect(t.st.px).toBeLessThan(0.1);
  });

  it("goes on until the shadows of a new scene time are baked", async () => {
    const t = await boot({ html: ANIM });
    warm(t);
    t.run(600);
    // another hour picked at different moments of the frame clock
    const o = await t.past.open(t);
    for (let k = 0; k < 12; k++) {
      const n = t.calls("framebufferTexture2D").length;
      o.travel(Date.parse("2026-12-26T17:00:00Z") + (k % 2) * 6 * 3600000, null, 900);
      t.run(300, 17 + k);
      expect(t.st.bakeDue).toBe(false);
      expect(t.calls("framebufferTexture2D").length).toBeGreaterThan(n);
    }
  });

  it("starts paused when the visitor paused it before, and uses the window clock", async () => {
    const t = build({ html: ANIM, store: { "terrain-anim": "paused" } });
    t.win.Date = { now: () => Date.parse("2026-12-27T06:00:00Z") };
    const w = await start(t.root, t.win);
    warm(t);
    expect(w.state.paused).toBe(true);
    expect(t.root.dataset.worldAnim).toBe("stop");
    expect(t.root.dataset.worldSky).toBe("night");
  });

  it("clears a pending frame timer when the world stops", async () => {
    const t = await boot({ html: ANIM });
    warm(t);
    t.win.setTimeout = vi.fn(() => 7);
    t.win.clearTimeout = vi.fn();
    t.st.timer = 0;
    t.fire("focus", { type: "focus" });
    t.run(1);
    t.run(600);
    expect(t.st.timer).toBe(7);
    t.w.stop("pagehide");
    expect(t.win.clearTimeout).toHaveBeenCalledWith(7);
    expect(t.st.timer).toBe(0);
  });

  it("pins night for the dark theme and midday for the light theme when the freeze has no time", async () => {
    expect(FREEZE_TIMES).toEqual({ dark: "2026-12-22T06:00:00Z", light: "2026-12-21T20:03:00Z" });
    const dark = await boot({ html: ANIM, store: { "terrain-freeze": JSON.stringify({ y: 1 }) } });
    warm(dark);
    expect(dark.root.dataset.worldSky).toBe("night");
    const light = await boot({ html: ANIM, theme: "light", store: { "terrain-freeze": JSON.stringify({ y: 1 }) } });
    warm(light);
    expect(light.root.dataset.worldSky).toBe("day");
  });

  it("lets a pinned camera animate when the freeze asks for it (e2e)", async () => {
    const t = await boot({ html: ANIM, store: { "terrain-freeze": JSON.stringify({ y: 1, animate: true }) } });
    t.win.Date = { now: () => Date.parse("2026-12-26T20:00:00Z") };
    warm(t);
    t.fire("focus", { type: "focus" });
    t.run(3);
    expect(t.root.dataset.worldAnim).toBe("run");
    expect(t.root.dataset.worldSky).toBe("day");
  });

  it("works without the controls in the page", async () => {
    const bare = ANIM.replace(/<p data-world-time><\/p>/, "").replace(/<button data-world-time-mode[^]*?<\/button>/, "").replace(/<button data-world-pause[^]*?<\/button>/, "");
    const t = await boot({ html: bare, store: pin("2026-12-26T20:06:00Z") });
    warm(t);
    expect(t.root.dataset.worldSky).toBe("day");
  });
});

describe("page life and layout helpers", () => {
  it("keeps a centred label inside the screen", () => {
    expect(clampShift(200, 50, 400, 8)).toBe(0);
    expect(clampShift(20, 50, 400, 8)).toBe(38);
    expect(clampShift(390, 50, 400, 8)).toBe(-48);
    // clear of a panel that ends at 150, if it fits beside it
    expect(clampShift(160, 50, 400, 8, 150)).toBe(48);
    expect(clampShift(250, 50, 400, 8, 150)).toBe(0);
    expect(clampShift(310, 50, 400, 8, 300)).toBe(0);
  });

  it("picks dark ink on a bright sky and light ink on a dark one", () => {
    expect(inkFor([0.27, 0.47, 0.78])).toBe("dark");
    expect(inkFor([0.005, 0.01, 0.028])).toBe("light");
  });

  // measured behind the name: a phone's sky at noon and just before sunset, a
  // desktop's at noon, dawn and night
  it.each([
    [[103, 112, 125], "light"], [[84, 116, 162], "light"], [[88, 92, 102], "light"], [[90, 110, 125], "light"], [[122, 134, 150], "dark"],
    [[150, 170, 190], "dark"], [[105, 105, 118], "light"], [[140, 140, 150], "dark"], [[2, 4, 9], "light"],
  ])("on %j it is %s", (sky, want) => {
    expect(readableInk(sky)).toBe(want);
  });

  it("tells the style sheet the sky's colour behind the name, and picks the ink that reads on it", async () => {
    let sky = [88, 92, 102];
    const t = build({ html: MARKUP.replace('<h1 class="hero-title">', '<h1 class="hero-title" id="hero-name">') });
    const read = vi.fn();
    t.gl.readPixels = read;
    t.gl.getBufferSubData = (to, at, out) => out.forEach((_, i) => { out[i] = [...sky, 255][i % 4]; });
    const name = t.doc.getElementById("hero-name"), place = (r) => { name.getBoundingClientRect = () => r; };
    const rows = () => read.mock.calls.filter((c) => c[2] > 1).length;
    place({ left: 40, width: 600, top: -200, bottom: -120 });
    await start(t.root, t.win);
    warm(t);
    // out of sight there is nothing to read
    expect([rows(), t.root.style.getPropertyValue("--name-sky")]).toEqual([0, ""]);
    place({ left: 40, width: 600, top: 80, bottom: 160 });
    t.fire("scroll");
    t.frame(5000);
    expect(t.root.style.getPropertyValue("--name-sky")).toBe("rgb(88,92,102)");
    expect(t.doc.documentElement.dataset.worldInk).toBe("light");
    // the same sky is not read again
    const had = rows();
    t.fire("scroll");
    t.frame(5100);
    expect(rows()).toBe(had);
  });

  it("waits for the graphics card's copy of the sky behind the name without holding a frame", async () => {
    let sky = [88, 92, 102], done = false;
    const t = build({ html: MARKUP.replace('<h1 class="hero-title">', '<h1 class="hero-title" id="hero-name">'), hold: 20 });
    t.gl.getSyncParameter = () => (done ? "SIGNALED" : "UNSIGNALED");
    t.gl.getBufferSubData = (to, at, out) => out.forEach((_, i) => { out[i] = [...sky, 255][i % 4]; });
    t.doc.getElementById("hero-name").getBoundingClientRect = () => ({ left: 40, width: 600, top: 80, bottom: 160 });
    const st = (await start(t.root, t.win)).state;
    warm(t);
    const html = t.doc.documentElement, nameSky = () => t.root.style.getPropertyValue("--name-sky");
    // asked for, not there yet: the page goes on, and looks again later
    const asked = t.timers.length;
    expect(asked).toBeGreaterThan(0);
    expect(nameSky()).toBe("");
    t.timers.splice(0).forEach((w) => w.fn());
    expect([nameSky(), t.timers.length]).toEqual(["", asked]);
    done = true;
    t.timers.splice(0).forEach((w) => w.fn());
    expect([nameSky(), html.dataset.worldInk, t.timers.length]).toEqual(["rgb(88,92,102)", "light", 0]);
    // a copy of a sky that has changed since is dropped
    [sky, done] = [[150, 170, 190], false];
    st.skyKey = [];
    t.fire("scroll");
    t.frame(t.at.now + 100);
    st.skyKey = ["newer"];
    done = true;
    t.timers.splice(0).forEach((w) => w.fn());
    expect([nameSky(), html.dataset.worldInk]).toEqual(["rgb(88,92,102)", "light"]);
    // the one for the sky now there lands, and the ink changes without a frame
    st.skyKey = [];
    t.fire("scroll");
    done = false;
    t.frame(t.at.now + 100);
    const frames = t.raf.id;
    done = true;
    t.timers.splice(0).forEach((w) => w.fn());
    expect([nameSky(), html.dataset.worldInk, t.raf.id]).toEqual(["rgb(150,170,190)", "dark", frames]);
  });

  it("lets go of the scene in the back/forward cache and starts a new one when shown again", async () => {
    const t = await boot();
    warm(t);
    const html = t.doc.documentElement, marks = () => t.doc.querySelectorAll("[data-wp-marker], [data-mark]").length;
    const had = marks(), old = t.st, press = t.doc.querySelector("[data-explore]");
    expect(had).toBeGreaterThan(0);
    press.click();
    expect(html.dataset.explore).toBe("1");
    const loseContext = vi.fn(), ext = t.gl.getExtension;
    t.gl.getExtension = (n) => (n === "WEBGL_lose_context" ? { loseContext } : ext(n));
    t.fire("pagehide", { persisted: true });
    // the graphics card is free, the still shows, the page is as it came
    expect(old.lost).toBe(true);
    expect(loseContext).toHaveBeenCalledTimes(1);
    expect(t.root.__world).toBeNull();
    expect(t.doc.querySelector("canvas")).toBeNull();
    expect([html.dataset.world, html.dataset.worldReason, html.dataset.explore]).toEqual(["static", "resting", "0"]);
    expect(press.getAttribute("aria-pressed")).toBe("false");
    expect(marks()).toBe(0);
    expect(t.frame()).toBe(false);
    // the CSS keeps the page's height until the new scene is live
    expect(html.dataset.worldResting).toBe("1");
    // of all the listeners only the one that waits for the page to be shown
    expect(Object.entries(t.handlers).filter(([, l]) => l.length).map(([k, l]) => [k, l.length])).toEqual([["pageshow", 1]]);
    t.gl.getExtension = ext;
    t.fire("pageshow", { persisted: true });
    await vi.waitFor(() => expect(t.root.__world).toBeTruthy(), { timeout: 5000 });
    expect(t.root.__world).not.toBe(old);
    warm(t);
    expect(html.dataset.world).toBe("live");
    expect(html.dataset.worldResting).toBeUndefined();
    expect(marks()).toBe(had);
    expect(t.doc.querySelectorAll("canvas")).toHaveLength(1);
    // one press is one press: the first scene's listeners are gone
    press.click();
    expect(html.dataset.explore).toBe("1");
    // really leaving
    t.fire("pagehide", {});
    expect(t.handlers.pagehide).toHaveLength(0);
    expect(t.handlers.pageshow).toHaveLength(0);
  }, 20000);

  // <html> carries the page's state under the names of two of its buttons
  // (data-explore always, data-world-quality on a slow card) and must not be
  // taken for them: their label would replace the whole page
  it("keeps the page when it is shown again and pressed anywhere", async () => {
    const t = await boot({ html: MARKUP.replace("<p data-world-hud></p>", "<p data-world-hud></p><button data-world-quality hidden>Auto</button>") });
    warm(t);
    const html = t.doc.documentElement;
    html.dataset.worldQuality = t.root.dataset.worldQuality = "1x";
    t.fire("pagehide", { persisted: true });
    t.fire("pageshow", { persisted: true });
    await vi.waitFor(() => expect(t.root.__world).toBeTruthy(), { timeout: 5000 });
    t.root.click();
    expect(html.querySelector("[data-hero]")).toBe(t.root);
    expect(html.dataset.explore).toBe("0");
    expect(html.querySelector("button[data-world-quality]").textContent).toBe("Quality: Auto");
  });

  it.each([["cannot load", (t) => { t.win.fetch = vi.fn(() => Promise.reject(new Error("offline"))); }, "error"], ["is not wanted any more", (t) => { t.win.matchMedia = vi.fn((q) => ({ matches: /reduced-motion/.test(q) })); }, "reduced-motion"]])("keeps the still when the scene %s after the page is shown again", async (_, change, reason) => {
    const t = await boot();
    warm(t);
    t.fire("pagehide", { persisted: true });
    change(t);
    t.fire("pageshow", { persisted: true });
    const html = t.doc.documentElement.dataset;
    await vi.waitFor(() => expect(html.worldReason).toBe(reason));
    await t.settle();
    expect(html.world).toBe("static");
    expect(html.worldResting).toBeUndefined();
    expect(t.root.__world).toBeNull();
  });

  // a reload and the back button start from the tier this session measured
  it.each([[14, true], [30, true], [40, true], [20, false], [28, false]])("stays live at %d ms a frame when it was live before (phone: %s)", async (ms, phone) => {
    const store = { "terrain-frame-ms": String(ms) }, session = {};
    const o = { store, dpr: 1, ...(phone ? { width: 390, height: 800, media: { "(pointer: fine)": false, "(pointer: coarse)": true } } : {}) };
    const t = build(o);
    t.win.sessionStorage = { getItem: (k) => session[k] ?? null, setItem: (k, v) => { session[k] = v; }, removeItem: (k) => { delete session[k]; } };
    await start(t.root, t.win);
    warm(t);
    const html = t.doc.documentElement.dataset;
    expect(html.world).toBe("live");
    const tier = html.worldTier;
    t.fire("pagehide", { persisted: true });
    t.fire("pageshow", { persisted: true });
    await vi.waitFor(() => expect(t.root.__world).toBeTruthy(), { timeout: 15000 });
    warm(t);
    expect([html.world, html.worldTier]).toEqual(["live", tier]);
  }, 20000);

  it("places the phone controls below the hero card or at the foot of the first screen", async () => {
    const t = await boot({ html: MARKUP.replace('<h1 class="hero-title">Hi</h1>', '<h1 class="hero-title">Hi</h1><div class="hero-text">card</div>') });
    expect(t.doc.documentElement.style.getPropertyValue("--world-ui-top")).toBe("740px");
    const base = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      return this.matches(".hero-text") ? { top: 100, left: 0, width: 300, height: 800, right: 300, bottom: 900 } : base.call(this);
    };
    t.fire("resize");
    expect(t.doc.documentElement.style.getPropertyValue("--world-ui-top")).toBe("916px");
    Element.prototype.getBoundingClientRect = base;
  });

  it("makes room for the readouts above the phone controls, and again when they come or go", async () => {
    const t = await boot({ html: MARKUP.replace('<h1 class="hero-title">Hi</h1>', '<div class="world-ui"></div><h1 class="hero-title">Hi</h1><div class="hero-text">card</div>') });
    const ui = t.doc.querySelector(".world-ui");
    const top = () => t.doc.documentElement.style.getPropertyValue("--world-ui-top");
    // not shown yet: one row of buttons
    expect(top()).toBe("740px");
    const ro = t.ros.find((r) => r.observed.includes(ui));
    let h = 115;
    Object.defineProperty(ui, "offsetHeight", { get: () => h });
    ro.cb();
    expect(top()).toBe("669px");
    h = 83;
    ro.cb();
    expect(top()).toBe("701px");
  });
});
