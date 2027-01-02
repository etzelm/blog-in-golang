import { afterEach, describe, expect, it, vi } from "vitest";
import { SKY_WAIT_MS, start } from "../../../blog/public/js/terrain/world.js";
import { build, MARKUP } from "./harness.js";
import { gridBody } from "./cloudgrid.js";

afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse("2026-12-28T22:50:00Z");
const iso = (ms) => new Date(ms).toISOString();
const snap = (o = {}) => ({ v: 1, status: "live", now: iso(NOW), bend: { name: "Bend", station: "KBDN", time: iso(NOW - 240000), text: "Overcast" }, clouds: { cover: 1, baseM: 3036, source: "forecast" }, ...o });
const page = (extra = "") => MARKUP.replace('data-world-animate="0"', 'data-world-animate="1" data-world-weather="1"' + extra)
  .replace("<p data-world-hud></p>", '<p data-world-hud></p><p data-world-wx-text hidden></p>');

async function boot({ vistas = 0, tier = 3, extra = "", body = snap(), grid = { low: [3, 4.5, 30] }, hold, freeze = true, prep = () => {} } = {}) {
  const asked = [];
  let answer;
  const t = build({
    html: page(extra) + '<div class="vista" data-near></div>'.repeat(vistas), store: { ...(freeze ? { "terrain-freeze": JSON.stringify({ y: 1, animate: true }) } : {}), "terrain-quality": tier > 1 ? "high" : "low" },
    fetchOver: {
      "/api/weather": () => Promise.resolve({ ok: true, json: async () => body }),
      "/api/clouds": () => { asked.push(1); const r = grid ? { ok: true, status: 200, arrayBuffer: async () => gridBody({ time: iso(NOW - 360000), ...grid }) } : { ok: true, status: 204 }; return hold ? new Promise((ok) => { answer = () => ok(r); }) : Promise.resolve(r); },
    },
  });
  const short = t.win.setTimeout;
  t.win.setTimeout = (f, ms) => (ms < 9000 ? short(f, ms) : 0);
  t.win.clearTimeout = () => {};
  t.win.Date = { now: () => NOW };
  t.win.AbortController = AbortController;
  prep(t);
  const w = await start(t.root, t.win);
  const go = async (n = 6) => {
    for (let i = 0; i < n; i++) {
      t.fire("scroll");
      t.run(4);
      await t.settle();
    }
  };
  await go();
  return { ...t, w, asked, go, answer: () => answer() };
}
const INVERSION = { kind: "fog", topM: 1200, density: 1, strengthC: 5, visKm: 0.2, time: iso(NOW - 600000) };
const text = (t) => t.doc.querySelector("[data-world-wx-text]").textContent;
const shaded = (t) => t.calls("uniform1f").filter((c) => c[1] && c[1].name === "uShadeOn").at(-1)[2];

describe("clouds as volumes in the world", () => {
  it("asks for the grid after the weather, draws it and says what is measured", async () => {
    const t = await boot();
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudVolumes).toBe("live"); });
    await t.go(2);
    expect(shaded(t)).toBe(1);
    expect(text(t)).toContain("measured by GOES-18 6 min ago, base from KBDN, detail finer than 2 km filled in");
    expect(text(t)).not.toContain("cloud cover: forecast");
    // a lower quality goes back to the sheet
    t.w.state.setTier(1, "test");
    await t.go(2);
    expect(shaded(t)).toBe(0);
    expect(text(t)).toContain("cloud cover: forecast");
    t.w.stop("test");
  });
  it("lays the view with the sheet over the scene when the volumes come in", async () => {
    const drawn = [];
    const t = await boot({ hold: true });
    const real = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (kind) {
      return kind === "2d" ? { drawImage: (...a) => drawn.push([a[0].className, t.root.dataset.worldCloudVolumes || "none"]) } : real.call(this, kind);
    });
    t.answer();
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudVolumes).toBe("live"); });
    expect(drawn).toEqual([["world-canvas", "none"]]);
    t.w.stop("test");
  });
  // Nov 30, 2026: "mostly clear", by an older picture of the cloud over Bend alone
  it("has words for the sky that the clouds it draws make", async () => {
    const body = snap();
    body.bend.text = "Clear";
    const said = async (grid) => {
      const t = await boot({ grid, body });
      await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudVolumes).toBe("live"); });
      await t.go(2);
      t.w.stop("test");
      return text(t);
    };
    expect(await said({ low: [3, 4.5, 30] })).toContain("Bend: High cloud");
    expect(await said({ n: 64, low: (x) => (x < 38 ? [3, 9, 30] : null) })).toMatch(/Bend: (Some high cloud|Mostly clear)/);
    expect(await said({})).toContain("Bend: Clear");
  });
  it("rests between two sections where land shows, also in a new layout", async () => {
    // a cloud from the ground up on the way from the Deschutes to the high vista only
    const km = (i) => (224 * Math.sinh(((i + 0.5) / 64 - 1) * 2.6)) / Math.sinh(2.6);
    const low = (x, y) => (Math.abs(6 + km(x) - 8) < 5 && Math.abs(-km(y) + 12.5) < 5 ? [1, 5, 60] : null);
    const t = await boot({ vistas: 1, freeze: false, grid: { n: 128, low }, prep: (h) => {
      h.doc.querySelector(".vista").getBoundingClientRect = () => ({ top: 1810 - h.win.scrollY, left: 0, width: 100, height: 200, right: 100, bottom: 2010 - h.win.scrollY });
    } });
    const gap = () => t.w.state.anchors.filter((a) => a.gap);
    await vi.waitFor(async () => { await t.go(1); expect(gap()).toHaveLength(1); });
    const [{ y, was, shot }] = gap();
    expect(y).toBe(1910);
    expect(t.w.state.anchors.map((a) => a.y)).toEqual(t.w.state.anchors.map((a) => a.y).sort((a, b) => a - b));
    expect(was.under || 0).toBe(0);
    expect(shot.under).toBe(1);
    expect(shot.eye).not.toEqual(was.eye);
    t.fire("resize");
    await t.go(2);
    expect(gap().map((a) => a.shot)).toEqual([shot]);
    t.w.stop("test");
  });
  it("takes the camera under a low deck, by the deck's own base", async () => {
    const t = await boot({ grid: { low: [2.5, 3.2, 12] } });
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldUnder).toBeTruthy(); });
    const under = t.w.state.anchors.filter((a) => a.shot.under);
    expect(under.length).toBeGreaterThan(3);
    for (const { shot } of under) expect(shot.eye[2]).toBeLessThan(2.4);
    t.w.stop("test");
  });
  it("stands over a fog that reaches the ground, in clear air", async () => {
    const t = await boot({ body: snap({ bend: { ...snap().bend, text: "Fog", visMi: 0.25 } }), grid: { low: [0.4, 2.4, 15] } });
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldUnder).toContain("hero"); });
    await t.go(60);
    expect(t.w.state.anchors[0].shot.eye[2]).toBeGreaterThan(2.6);
    const fogK = t.calls("uniform2fv").filter((c) => c[1] && c[1].name === "uFogK").at(-1);
    expect(fogK[2][1]).toBeLessThan(0.02);
    t.w.stop("test");
  });
  // one change of picture for a reader, not one for the weather and one for the clouds
  it("the still waits for the first grid, and gives way to all of it at once", async () => {
    const t = await boot({ hold: true, freeze: false, prep: ({ win }) => {
      const set = win.setTimeout;
      win.setTimeout = (f, ms) => (ms === SKY_WAIT_MS ? 0 : set(f, ms));
    } });
    expect([t.root.dataset.world, t.root.dataset.worldWx, t.asked.length]).toEqual([undefined, "live", 1]);
    t.answer();
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.world).toBe("live"); });
    expect(t.root.dataset.worldCloudVolumes).toBe("live");
    expect(t.w.state.before).toBeFalsy();
    t.w.stop("test");
  });
  it("keeps the live scene, with the sheet, when a cloud program does not link", async () => {
    const t = await boot({ prep: ({ gl }) => {
      const param = gl.getProgramParameter;
      gl.getProgramParameter = (p, k) => (k === "LINK_STATUS" && p.shaders.some((x) => /uniform float uPass/.test(x.src)) ? false : param(p, k));
    } });
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudVolumes).toBe("broken"); });
    await t.go(3);
    expect(t.root.dataset.world).toBe("live");
    expect(text(t)).toContain("cloud cover: forecast");
    t.w.stop("test");
  });
  it("leaves the camera and the readout alone for an old grid", async () => {
    const t = await boot({ grid: { low: [2.5, 3.2, 12], time: iso(NOW - 3 * 3600000) } });
    expect(t.asked.length).toBeGreaterThan(0);
    expect(t.root.dataset.worldCloudVolumes).toBeUndefined();
    expect(t.w.state.anchors.some((a) => a.shot.under)).toBe(false);
    expect(text(t)).toContain("cloud cover: forecast");
    t.w.stop("test");
  });
  it("asks for the grid at once when the quality comes up", async () => {
    // the lowest tier asks once, for its sheet (world-low-sheet.test.js)
    const t = await boot({ tier: 1 });
    expect(t.asked).toHaveLength(1);
    t.w.state.setTier(3, "test");
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudVolumes).toBe("live"); });
    expect(t.asked).toHaveLength(2);
    // and not again for a change that keeps the clouds
    t.w.state.setTier(2, "test");
    await t.go(1);
    expect(t.asked).toHaveLength(2);
    t.w.stop("test");
  });
  it("in a valley's fog the readout has the sheet's words, as the volumes are not drawn", async () => {
    const t = await boot({ body: snap({ inversion: INVERSION }) });
    await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudVolumes).toBe("live"); });
    await t.go(2);
    expect(shaded(t)).toBe(0);
    expect(text(t)).toContain("valley inversion");
    expect(text(t)).not.toContain("GOES-18");
    t.w.stop("test");
  });
  it("keeps the sheet where volumes are too much, switched off or not to be had", async () => {
    // the lowest tier asks for the grid only for its sheet (world-low-sheet.test.js)
    for (const o of [{ tier: 1 }, { extra: ' data-world-volumes="0"' }]) {
      const t = await boot(o);
      expect(t.asked).toHaveLength(o.tier ? 1 : 0);
      expect(t.root.dataset.worldCloudVolumes).toBeUndefined();
      expect(shaded(t)).toBe(0);
    }
    // a page that is heavy already: three stills loaded on the way
    const heavy = await boot({ extra: "", vistas: 3 });
    expect(heavy.asked).toHaveLength(0);
    const none = await boot({ grid: null, extra: ' data-world-clouds-src="/api/clouds"' });
    expect(none.asked.length).toBeGreaterThan(0);
    expect(shaded(none)).toBe(0);
  });
  // names and rings hung over grey cloud where no mountain was to be seen
  it("names no summit that the clouds hide", async () => {
    const near = (t) => t.doc.querySelectorAll(".peak.is-near").length;
    const open = await boot({ grid: { low: [6, 7, 5] } });
    await vi.waitFor(async () => { await open.go(1); expect(open.root.dataset.worldCloudVolumes).toBe("live"); });
    await open.go(2);
    expect(near(open)).toBeGreaterThan(0);
    const shut = await boot({ grid: { low: [1.3, 7, 60] } });
    await vi.waitFor(async () => { await shut.go(1); expect(shut.root.dataset.worldCloudVolumes).toBe("live"); });
    await shut.go(2);
    expect(near(shut)).toBe(0);
    for (const t of [open, shut]) t.w.stop("test");
    // Mount Bachelor on Nov 30, 2026, a fifth of the sight left: only grey to see
    for (const [tau, lost] of [[2.2, true], [0.8, false]]) {
      const t = await boot({ grid: { low: [3, 4.5, tau] } });
      await vi.waitFor(async () => { await t.go(1); expect(t.root.dataset.worldCloudVolumes).toBe("live"); });
      expect(t.w.state.feed.hides([0, 0, 6], [0, 0, 2])).toBe(lost);
      t.w.stop("test");
    }
  });
});
