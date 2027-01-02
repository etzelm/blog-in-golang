import { afterEach, describe, expect, it, vi } from "vitest";
import { start, TAKEOVER_MS } from "../../../blog/public/js/terrain/world.js";
import { TIERS as DETAIL } from "../../../blog/public/js/terrain/detail.js";
import { build, MARKUP } from "./harness.js";
import { bin } from "./data.js";

afterEach(() => vi.restoreAllMocks());

// the page with the animation on, the quality button and the detail and fine mesh addresses
const HTML = MARKUP.replace('data-world-animate="0"', 'data-world-animate="1"')
  .replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-core-fine="/t/core-fine.bin" data-world-detail-t2="/d/t2.jpg" data-world-detail-t3="/d/t3.jpg" data-world-detail-next="/d/t3-next.avif" data-world-detail-next-t2="/d/t2-next.avif"')
  .replace("<p data-world-hud></p>", '<p data-world-hud></p><button data-world-quality hidden>Auto</button>');

const file = (name) => () => Promise.resolve({ arrayBuffer: async () => bin(name) });
const jpg = () => Promise.resolve({ blob: async () => ({ size: 1 }) });
const OVER = { "/t/core.bin": file("terrain-core.bin"), "/t/core-fine.bin": file("terrain-core-fine.bin"), "/d/t2.jpg": jpg, "/d/t3.jpg": jpg, "/d/t3-next.avif": jpg, "/d/t2-next.avif": jpg };
const deferred = () => { let resolve; const p = new Promise((r) => (resolve = r)); return { p, resolve }; };
const memory = (init = {}) => {
  const m = { ...init };
  return { m, getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } };
};

// o.store: localStorage, o.session: sessionStorage, o.maxTex: the GPU's texture size limit
async function boot(o = {}) {
  const store = o.store ?? {};
  const cost = { syncCost: o.syncCost ?? 0 };
  const t = build({ html: HTML, fetchOver: OVER, ...o, store, get syncCost() { return cost.syncCost; } });
  // the opening has played in this visit: what it holds back is asked for after
  // the probe (world-opening.test.js has the first visit)
  t.session = memory({ "terrain-opening": "1", ...o.session });
  if (!o.noSession) t.win.sessionStorage = t.session;
  t.win.localStorage.setItem = (k, v) => { store[k] = v; };
  t.win.AbortController = AbortController;
  t.win.createImageBitmap = o.bitmap ?? (async () => ({ close() {} }));
  const base = t.gl.getParameter;
  t.gl.getParameter = (p) => (p === "MAX_TEXTURE_SIZE" ? (o.maxTex ?? 4096) : base(p));
  const w = await start(t.root, t.win);
  return { ...t, w, st: w ? w.state : null, store, cost };
}
// the page has focus: without it the loop would only tick slowly
const warm = (t) => { t.fire("focus", { type: "focus" }); t.frame(700); t.run(9); };
const flush = async (t, n = 3) => { for (let i = 0; i < n; i++) await t.settle(); };
const stored = (t) => JSON.parse(t.session.m["terrain-tier"] || "null");
const tierOf = (t) => [t.root.dataset.worldTier, t.root.dataset.worldTierReason];

describe("the starting tier", () => {
  it("starts at tier 2 from the hints on a capable device", async () => {
    const t = await boot();
    expect(tierOf(t)).toEqual(["2", "hint-default"]);
    expect(t.st.measured).toBe(false);
  });

  it("starts at tier 1 on a small device and on a phone", async () => {
    const small = await boot({ navigator: { hardwareConcurrency: 4, deviceMemory: 8, connection: {} } });
    expect(tierOf(small)).toEqual(["1", "hint-small-device"]);
    const phone = await boot({ width: 500, height: 900, media: { "(pointer: coarse)": true, "(pointer: fine)": false } });
    expect(tierOf(phone)).toEqual(["1", "hint-phone"]);
    // the small grids go with tier 1
    expect(small.requests[0][0]).toBe("/t/wide-small.bin");
  });

  it("takes this session's measured tier, and goes to the stills for a session tier 0", async () => {
    const s = await boot({ session: { "terrain-tier": JSON.stringify({ tier: 3, reason: "probe" }) } });
    expect(tierOf(s)).toEqual(["3", "session"]);
    expect(s.st.measured).toBe(true);
    const none = await boot({ session: { "terrain-tier": JSON.stringify({ tier: 0, reason: "probe-too-slow" }) } });
    expect(none.w).toBeNull();
    expect(none.root.dataset.world).toBe("static");
    expect(none.requests).toHaveLength(0);
    // a session note that is not one is ignored
    const junk = await boot({ session: { "terrain-tier": "{nope" } });
    expect(tierOf(junk)).toEqual(["2", "hint-default"]);
  });

  it("keeps the visitor's choice over the session and the hints", async () => {
    const low = await boot({ store: { "terrain-quality": "low" }, session: { "terrain-tier": JSON.stringify({ tier: 3, reason: "probe" }) } });
    expect(tierOf(low)).toEqual(["1", "choice-low"]);
    const high = await boot({ store: { "terrain-quality": "high" } });
    expect(tierOf(high)).toEqual(["3", "choice-high"]);
    expect(high.st.measured).toBe(true);
    const unknown = await boot({ store: { "terrain-quality": "ultra" } });
    expect(tierOf(unknown)).toEqual(["2", "hint-default"]);
  });
});

describe("the probe sets the tier", () => {
  // setting a canvas size empties it: a frame that ends that way is a black screen
  it("never ends a frame with an empty canvas, whatever tier the probe picks", async () => {
    for (const o of [{}, { dpr: 3 }, { syncCost: 36 }, { width: 500, height: 900, dpr: 3, media: { "(pointer: coarse)": true, "(pointer: fine)": false } }]) {
      const t = await boot(o);
      const canvas = t.doc.querySelector(".world-canvas");
      const size = [canvas.width, canvas.height];
      ["width", "height"].forEach((k, i) => Object.defineProperty(canvas, k, { configurable: true, get: () => size[i], set: (v) => { size[i] = v; t.gl.calls.push(["emptied"]); } }));
      t.fire("focus", { type: "focus" });
      t.frame(700);
      for (let i = 0; i < 12; i++) {
        t.gl.calls.length = 0;
        if (!t.run(1)) break;
        const names = t.gl.calls.map((c) => c[0]);
        if (t.root.dataset.world !== "live") break;
        expect(names.lastIndexOf("drawElements"), JSON.stringify([o, i])).toBeGreaterThanOrEqual(names.lastIndexOf("emptied"));
      }
      vi.restoreAllMocks();
    }
  });

  it("goes to the still when that redraw fails", async () => {
    const t = await boot({ dpr: 3 });
    warm(t);
    expect(t.root.dataset.world).toBe("live");
    t.gl.drawElements = () => { throw new Error("lost"); };
    t.st.setTier(1, "test", false);
    expect([t.root.dataset.world, t.root.dataset.worldReason]).toEqual(["static", "error"]);
  });

  it("steps up to tier 3 when the frames are quick, and remembers it for the session", async () => {
    const t = await boot({ syncCost: 1 });
    warm(t);
    expect(tierOf(t)).toEqual(["3", "probe"]);
    expect(JSON.parse(t.root.dataset.worldTierPredict)).toMatchObject({ 1: expect.any(Number), 2: expect.any(Number), 3: expect.any(Number) });
    expect(stored(t)).toEqual({ tier: 3, reason: "probe" });
    expect(t.st.measured).toBe(true);
    // the canvas follows the tier's pixel ratio (2) at once
    expect(t.doc.querySelector("canvas").width).toBe(2560);
  });

  it("keeps tier 1 at the edge of its budget, and goes to the stills past it", async () => {
    const tight = await boot({ navigator: { hardwareConcurrency: 4, deviceMemory: 8, connection: {} }, syncCost: 30 });
    warm(tight);
    expect(tierOf(tight)).toEqual(["1", "probe-tight"]);
    expect(stored(tight)).toEqual({ tier: 1, reason: "probe-tight" });
    expect(tight.root.dataset.world).toBe("live");
    const slow = await boot({ navigator: { hardwareConcurrency: 4, deviceMemory: 8, connection: {} }, syncCost: 40 });
    warm(slow);
    expect(slow.root.dataset.world).toBe("static");
    expect(slow.root.dataset.worldReason).toBe("slow-first-frame");
    expect(stored(slow)).toMatchObject({ tier: 0, reason: "probe-too-slow" });
    expect(slow.raf.cb).toBeNull();
  });

  it("retries a slow measured tier at tier 1 and 1x pixels, then gives up", async () => {
    const t = await boot({ session: { "terrain-tier": JSON.stringify({ tier: 2, reason: "probe" }) }, syncCost: 36 });
    warm(t);
    expect(t.root.dataset.worldQuality).toBe("1x");
    expect(tierOf(t)).toEqual(["1", "probe-slow-retry"]);
    expect(t.root.dataset.world).toBe("live");
    expect(t.doc.querySelector("canvas").width).toBe(1280);
    // slow again at 1x: the stills, and the session remembers
    t.run(10);
    expect(t.root.dataset.world).toBe("static");
    expect(t.root.dataset.worldReason).toBe("slow-first-frame");
    expect(stored(t)).toEqual({ tier: 0, reason: "probe-too-slow" });
  });
});

// it listens while the view moves (scrolling here)
describe("the frame monitor", () => {
  const steps = (t, n) => { for (let i = 0; i < n; i++) { t.fire("scroll", {}); t.run(10, 16); } };

  it("steps down when sampled frames run late, one tier at a time, and ends at the stills", async () => {
    const t = await boot({ session: { "terrain-tier": JSON.stringify({ tier: 3, reason: "probe" }) } });
    warm(t);
    expect(tierOf(t)).toEqual(["3", "session"]);
    // on time: nothing changes
    steps(t, 12);
    expect(tierOf(t)).toEqual(["3", "session"]);
    t.cost.syncCost = 100;
    // frame by frame until the tier changes
    const until = () => { const was = tierOf(t)[0]; let n = 0; while (tierOf(t)[0] === was && n < 200) { t.fire("scroll", {}); t.run(1, 16); n++; } return n; };
    until();
    expect(tierOf(t)).toEqual(["2", "adapt-down"]);
    expect(stored(t)).toEqual({ tier: 2, reason: "adapt-down" });
    until();
    expect(tierOf(t)[0]).toBe("1");
    expect(t.root.dataset.world).toBe("live");
    steps(t, 12);
    expect(t.root.dataset.world).toBe("static");
    expect(t.root.dataset.worldReason).toBe("adapt-too-slow");
    expect(stored(t)).toMatchObject({ tier: 0, reason: "adapt-too-slow" });
    expect(t.raf.cb).toBeNull();
  });

  it("at rest steps down only after three very slow frames in a row, and keeps no other count there", async () => {
    const t = await boot({ session: { "terrain-tier": JSON.stringify({ tier: 3, reason: "probe" }) } });
    warm(t);
    t.run(700, 16);
    expect(t.st.moving).toBe(false);
    const { movedMs } = t.st, kept = t.st.tierState.samples.length;
    // over budget, but the GPU may have been asleep
    t.cost.syncCost = 200;
    t.run(30, 1000);
    expect([tierOf(t)[0], t.st.movedMs, t.st.tierState.samples.length]).toEqual(["3", movedMs, kept]);
    t.cost.syncCost = 400;
    t.run(2, 1000);
    expect(tierOf(t)[0]).toBe("3");
    t.run(1, 1000);
    expect(tierOf(t)).toEqual(["2", "adapt-down"]);
  });

  it("uses the phone budget on a coarse pointer", async () => {
    const t = await boot({ width: 500, height: 900, media: { "(pointer: coarse)": true, "(pointer: fine)": false }, session: { "terrain-tier": JSON.stringify({ tier: 2, reason: "probe" }) } });
    warm(t);
    // tier 2 budgets 24 fps (41.7 ms) on a phone, 30 fps (33.3 ms) elsewhere: 38 ms is on time here
    t.cost.syncCost = 38;
    steps(t, 24);
    expect(tierOf(t)).toEqual(["2", "session"]);
    t.cost.syncCost = 50;
    steps(t, 24);
    expect(tierOf(t)).toEqual(["1", "adapt-down"]);
  });

  it("steps up once after a quiet period, and not again", async () => {
    const t = await boot({ session: { "terrain-tier": JSON.stringify({ tier: 1, reason: "session" }) } });
    warm(t);
    // (the hold counts moving time only)
    for (let i = 0; i < 120 && tierOf(t)[0] === "1"; i++) { t.fire("scroll", {}); t.run(10, 100); }
    expect(tierOf(t)).toEqual(["2", "adapt-up"]);
    expect(stored(t)).toEqual({ tier: 2, reason: "adapt-up" });
    for (let i = 0; i < 180; i++) { t.fire("scroll", {}); t.run(10, 100); }
    expect(tierOf(t)[0]).toBe("2");
  });

  it("does not run when the visitor chose a quality", async () => {
    const t = await boot({ store: { "terrain-quality": "high" }, syncCost: 0 });
    warm(t);
    t.cost.syncCost = 100;
    steps(t, 12);
    expect(tierOf(t)).toEqual(["3", "choice-high"]);
  });
});

describe("the quality control", () => {
  it("steps Auto, Low, High, remembers the choice and moves the tier now", async () => {
    const t = await boot();
    const btn = t.doc.querySelector("[data-world-quality]");
    expect(btn.hidden).toBe(false);
    expect([btn.textContent, btn.getAttribute("aria-label")]).toEqual(["Quality: Auto", "Rendering quality: Auto"]);
    btn.click();
    expect(t.store["terrain-quality"]).toBe("low");
    expect([btn.textContent, btn.getAttribute("aria-label")]).toEqual(["Quality: Low", "Rendering quality: Low"]);
    expect(tierOf(t)).toEqual(["1", "choice-low"]);
    expect(t.doc.querySelector("canvas").width).toBe(1280);
    // a choice is not kept as this session's measurement
    expect(stored(t)).toBeNull();
    btn.click();
    expect(t.store["terrain-quality"]).toBe("high");
    expect(btn.textContent).toBe("Quality: High");
    expect(tierOf(t)).toEqual(["3", "choice-high"]);
    expect(t.doc.querySelector("canvas").width).toBe(2560);
    // back to Auto: tier 2 until the next visit measures again
    t.session.m["terrain-tier"] = JSON.stringify({ tier: 3, reason: "probe" });
    btn.click();
    expect(t.store["terrain-quality"]).toBe("auto");
    expect(tierOf(t)).toEqual(["2", "choice-auto"]);
    expect(t.session.m["terrain-tier"]).toBeUndefined();
  });

  it("works when storage is blocked", async () => {
    const t = await boot({ noSession: true });
    t.win.localStorage.setItem = () => { throw new Error("blocked"); };
    t.doc.querySelector("[data-world-quality]").click();
    expect(tierOf(t)).toEqual(["1", "choice-low"]);
  });
});

describe("detail maps and the fine mesh", () => {
  it("asks for the made-up near relief at tier 3 only", async () => {
    const t = await boot({ store: { "terrain-quality": "high" } });
    warm(t);
    await flush(t);
    const micro = () => t.calls("uniform1f").filter((c) => c[1] && c[1].name === "uMicro").map((c) => c[2]);
    t.run(2);
    expect(micro().pop()).toBe(1);
    t.doc.querySelector("[data-world-quality]").click();
    expect(tierOf(t)).toEqual(["2", "choice-auto"]);
    t.gl.calls.length = 0;
    t.run(2);
    expect(micro().pop()).toBe(0);
  });

  it("loads the 12.5 m maps and the 30 m core mesh at tier 3, draws them, and drops them with the tier", async () => {
    const t = await boot({ store: { "terrain-quality": "high" } });
    warm(t);
    await flush(t);
    const urls = t.requests.map((r) => r[0]);
    expect(urls).toEqual(["/t/wide.bin", "/t/peaks.json", "/t/core.bin", "/d/t3-next.avif", "/t/core-fine.bin"]);
    expect(t.requests[3][1]).toMatchObject({ priority: "low" });
    expect(t.requests[3][1].signal).toBeInstanceOf(AbortSignal);
    expect(t.root.dataset.worldDetail).toBe("t3");
    expect(t.root.dataset.worldFine).toBe("1");
    expect(t.st.detailTier).toBe(3);
    expect(DETAIL.t3.w).toBe(2172);
    t.run(2);
    const detailAmt = t.calls("uniform1f").filter((c) => c[1] && c[1].name === "uDetailAmt").map((c) => c[2]);
    expect(detailAmt.pop()).toBe(1);
    // the visitor lowers the quality: the fine mesh goes at tier 2, the maps at tier 1
    const btn = t.doc.querySelector("[data-world-quality]");
    t.gl.calls.length = 0;
    btn.click();
    expect(tierOf(t)).toEqual(["2", "choice-auto"]);
    expect(t.root.dataset.worldFine).toBe("0");
    expect(t.root.dataset.worldDetail).toBe("t3");
    expect(t.calls("deleteBuffer").length).toBeGreaterThanOrEqual(2);
    btn.click();
    expect(tierOf(t)).toEqual(["1", "choice-low"]);
    expect(t.root.dataset.worldDetail).toBe("none");
    expect(t.st.detailTier).toBe(0);
    // another pass at tier 1 finds nothing to do
    btn.click();
    expect(tierOf(t)).toEqual(["3", "choice-high"]);
  });

  it("loads the 25 m maps at tier 2 and no fine mesh", async () => {
    const t = await boot({ session: { "terrain-tier": JSON.stringify({ tier: 2, reason: "probe" }) } });
    warm(t);
    await flush(t);
    expect(t.requests.map((r) => r[0])).toEqual(["/t/wide.bin", "/t/peaks.json", "/t/core.bin", "/d/t2-next.avif"]);
    expect(t.root.dataset.worldDetail).toBe("t2");
    expect(t.root.dataset.worldFine).toBeUndefined();
    // a lower tier drops the maps and asks for nothing
    const n = t.requests.length;
    t.doc.querySelector("[data-world-quality]").click();
    await flush(t);
    expect(t.requests.length).toBe(n);
    expect(t.root.dataset.worldDetail).toBe("none");
    // High asks for the finer ones, in the smaller file: two sets in one visit
    t.doc.querySelector("[data-world-quality]").click();
    await flush(t);
    expect(t.requests.slice(n).map((r) => r[0])).toEqual(["/d/t3-next.avif", "/t/core-fine.bin"]);
    expect(t.root.dataset.worldDetail).toBe("t3");
    expect(t.root.dataset.worldFine).toBe("1");
  });

  it("falls back to the usual 12.5 m file when the browser cannot read the smaller one, or it is not there", async () => {
    const medium = { session: { "terrain-tier": JSON.stringify({ tier: 2, reason: "probe" }) } };
    const high = async (o) => {
      const t = await boot({ ...medium, ...o });
      warm(t);
      await flush(t);
      const n = t.requests.length;
      t.doc.querySelector("[data-world-quality]").click();
      t.doc.querySelector("[data-world-quality]").click();
      await flush(t, 6);
      expect(t.root.dataset.worldDetail).toBe("t3");
      return t.requests.slice(n).map((r) => r[0]);
    };
    let n = 0;
    // the first picture is the 25 m one, the second the smaller file
    expect(await high({ bitmap: async () => { if (++n === 2) throw new Error("no AVIF"); return {}; } })).toEqual(["/d/t3-next.avif", "/d/t3.jpg", "/t/core-fine.bin"]);
    expect(await high({ fetchOver: { ...OVER, "/d/t3-next.avif": () => Promise.resolve({ ok: false, status: 404 }) } })).toEqual(["/d/t3-next.avif", "/d/t3.jpg", "/t/core-fine.bin"]);
    // a page without its address asks for the usual one
    expect(await high({ html: HTML.replace(' data-world-detail-next="/d/t3-next.avif"', "") })).toEqual(["/d/t3.jpg", "/t/core-fine.bin"]);
  });

  it("asks for the smaller file on High also when the 25 m maps failed on the way", async () => {
    const t = await boot({ session: { "terrain-tier": JSON.stringify({ tier: 2, reason: "probe" }) }, fetchOver: { ...OVER, "/d/t2-next.avif": () => Promise.reject(new Error("offline")), "/d/t2.jpg": () => Promise.reject(new Error("offline")) } });
    warm(t);
    await flush(t);
    expect(t.root.dataset.worldDetail).toBeUndefined();
    t.doc.querySelector("[data-world-quality]").click();
    t.doc.querySelector("[data-world-quality]").click();
    await flush(t);
    expect(t.root.dataset.worldDetail).toBe("t3");
    expect(t.requests.map((r) => r[0])).not.toContain("/d/t3.jpg");
  });

  it("takes the smaller file on a page view of its own, too", async () => {
    const t = await boot({ store: { "terrain-quality": "high" } });
    warm(t);
    await flush(t);
    expect(t.requests.map((r) => r[0])).toContain("/d/t3-next.avif");
    expect(t.requests.map((r) => r[0])).not.toContain("/d/t3.jpg");
  });

  it("starts no other download when the smaller file fails after the visitor lowered the quality", async () => {
    const d = deferred();
    const t = await boot({ store: { "terrain-quality": "high" }, fetchOver: { ...OVER, "/d/t3-next.avif": () => d.p } });
    warm(t);
    await flush(t);
    const btn = t.doc.querySelector("[data-world-quality]");
    btn.click();
    btn.click();
    expect(tierOf(t)[0]).toBe("1");
    const n = t.requests.length;
    d.resolve({ ok: false, status: 500 });
    await flush(t);
    expect(t.requests.length).toBe(n);
    expect(t.root.dataset.worldDetail).toBe("none");
  });

  it("uses 25 m maps at tier 3 when the texture limit is too small for 12.5 m, and none under 1245", async () => {
    const mid = await boot({ store: { "terrain-quality": "high" }, maxTex: 2048 });
    warm(mid);
    await flush(mid);
    expect(mid.root.dataset.worldDetail).toBe("t2");
    const none = await boot({ store: { "terrain-quality": "high" }, maxTex: 1024 });
    warm(none);
    await flush(none);
    expect(none.root.dataset.worldDetail).toBeUndefined();
    expect(none.requests.map((r) => r[0])).not.toContain("/d/t3.jpg");
  });

  it("skips the maps when the core grid is not the one they were built for", async () => {
    const t = await boot({ store: { "terrain-quality": "high" }, fetchOver: { ...OVER, "/t/core.bin": file("terrain-core-small.bin") } });
    warm(t);
    await flush(t);
    expect(t.requests.map((r) => r[0])).not.toContain("/d/t3.jpg");
  });

  it("does not use the fine mesh on a phone, or without its address", async () => {
    const noAddr = await boot({ store: { "terrain-quality": "high" }, html: HTML.replace(' data-world-core-fine="/t/core-fine.bin"', "") });
    warm(noAddr);
    await flush(noAddr);
    expect(noAddr.root.dataset.worldDetail).toBe("t3");
    expect(noAddr.root.dataset.worldFine).toBeUndefined();
  });

  it("stays with the old picture when the detail download fails, and tries again later", async () => {
    let n = 0;
    const t = await boot({ store: { "terrain-quality": "high" }, fetchOver: { ...OVER, "/d/t3-next.avif": () => Promise.reject(new Error("offline")), "/d/t3.jpg": () => (n++ ? jpg() : Promise.reject(new Error("offline"))) } });
    warm(t);
    await flush(t);
    expect(t.root.dataset.worldDetail).toBeUndefined();
    expect(t.st.detailTier).toBe(0);
    t.doc.querySelector("[data-world-quality]").click();
    t.doc.querySelector("[data-world-quality]").click();
    t.doc.querySelector("[data-world-quality]").click();
    await flush(t);
    expect(t.root.dataset.worldDetail).toBe("t3");
  });

  it("uploads without closing an image that has no close", async () => {
    const t = await boot({ store: { "terrain-quality": "high" }, bitmap: async () => ({}) });
    warm(t);
    await flush(t);
    expect(t.root.dataset.worldDetail).toBe("t3");
  });

  it("rests for good when nothing outside its frame would start it again", async () => {
    const t = await boot({ store: { "terrain-quality": "high" } });
    warm(t);
    t.fire("pagehide", { persisted: true });
    expect(t.root.__world).toBeNull();
    expect(t.doc.documentElement.dataset.worldResting).toBeUndefined();
  });

  it("drops the maps when the world stops first, and aborts the download", async () => {
    const d = deferred();
    const t = await boot({ store: { "terrain-quality": "high" }, fetchOver: { ...OVER, "/d/t3-next.avif": () => d.p } });
    warm(t);
    await flush(t);
    expect(t.root.dataset.worldDetail).toBeUndefined();
    const signal = t.requests.find((r) => r[0] === "/d/t3-next.avif")[1].signal;
    t.fire("pagehide", { persisted: false });
    expect(signal.aborted).toBe(true);
    d.resolve({ blob: async () => ({}) });
    await flush(t);
    expect(t.root.dataset.worldDetail).toBeUndefined();
    expect(t.requests.map((r) => r[0])).not.toContain("/t/core-fine.bin");
  });

  describe("the fine mesh download", () => {
    const fineWith = (make) => ({ ...OVER, "/t/core-fine.bin": make });

    it("is dropped when the tier fell meanwhile", async () => {
      const d = deferred();
      const t = await boot({ store: { "terrain-quality": "high" }, fetchOver: fineWith(() => d.p) });
      warm(t);
      await flush(t);
      t.doc.querySelector("[data-world-quality]").click();
      expect(tierOf(t)[0]).toBe("2");
      d.resolve({ arrayBuffer: async () => bin("terrain-core-fine.bin") });
      await flush(t);
      expect(t.root.dataset.worldFine).toBeUndefined();
    });

    it("is dropped when the world stopped meanwhile, or while it was being built", async () => {
      const d = deferred();
      const a = await boot({ store: { "terrain-quality": "high" }, fetchOver: fineWith(() => d.p) });
      warm(a);
      await flush(a);
      a.fire("pagehide", { persisted: false });
      d.resolve({ arrayBuffer: async () => bin("terrain-core-fine.bin") });
      await flush(a);
      expect(a.root.dataset.worldFine).toBeUndefined();
      let b;
      b = await boot({ store: { "terrain-quality": "high" }, fetchOver: fineWith(() => { b.hook.onTimeout = () => b.fire("pagehide", { persisted: false }); return Promise.resolve({ arrayBuffer: async () => bin("terrain-core-fine.bin") }); }) });
      warm(b);
      await flush(b);
      expect(b.root.dataset.worldFine).toBeUndefined();
      expect(b.root.dataset.world).toBe("static");
    });

    it("is dropped when the body is empty, and the failure leaves the page as it was", async () => {
      const empty = await boot({ store: { "terrain-quality": "high" }, fetchOver: fineWith(() => Promise.resolve({ arrayBuffer: async () => null })) });
      warm(empty);
      await flush(empty);
      expect(empty.root.dataset.worldFine).toBeUndefined();
      expect(empty.root.dataset.worldDetail).toBe("t3");
      const bad = await boot({ store: { "terrain-quality": "high" }, fetchOver: fineWith(() => Promise.resolve({ arrayBuffer: async () => new ArrayBuffer(10) })) });
      warm(bad);
      await flush(bad);
      expect(bad.root.dataset.worldFine).toBeUndefined();
      expect(bad.st.lost).toBe(false);
    });
  });

  it("is fast enough to ask for the weather after the probe, not before (takeover constant)", () => {
    expect(TAKEOVER_MS).toBe(600);
  });
});

// a still camera: the GPU wait (a one-pixel read) is the price of a frame time
describe("the frame monitor at rest", () => {
  const syncs = (t) => t.calls("readPixels").filter((c) => c[3] === 1 && c[4] === 1).length;
  const rest = async () => {
    const t = await boot({ session: { "terrain-tier": JSON.stringify({ tier: 3, reason: "probe" }) } });
    warm(t);
    t.run(700, 16);
    expect(t.st.moving).toBe(false);
    return t;
  };

  it("waits for the GPU in one rest frame of ten, not in each", async () => {
    const t = await rest();
    const n = syncs(t);
    expect(t.run(40, 1000)).toBe(40);
    expect(syncs(t) - n).toBe(4);
  });

  it("times every rest frame after one took over half the very slow line, until one is quick again", async () => {
    const t = await rest();
    t.cost.syncCost = 160;
    t.run(10, 1000);
    expect(t.st.restLate).toBe(true);
    let n = syncs(t);
    t.run(5, 1000);
    expect(syncs(t) - n).toBe(5);
    t.cost.syncCost = 0;
    t.run(1, 1000);
    expect(t.st.restLate).toBe(false);
    n = syncs(t);
    t.run(9, 1000);
    expect(syncs(t) - n).toBeLessThan(2);
    expect(tierOf(t)).toEqual(["3", "session"]);
  });
});
