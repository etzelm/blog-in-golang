// The home page with its live scene, for the limits gate (limits.mjs). The image
// has no graphics card, so the page would show its still picture. Here the scene
// runs with one thing taken out: the calls that draw. Everything counted here
// happens before or beside them: downloads, memory, the scene's own work on the
// main thread, the layout. Not covered: frame times, graphics memory and what
// painting adds to a press, which need a real card.
import { chromium } from "@playwright/test";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SCREENS = {
  phone: { viewport: { width: 412, height: 839 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true },
  tablet: { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
};
// Lighthouse's slow 4G
const SLOW = { offline: false, latency: 150, downloadThroughput: (1638.4 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };
const NIGHT = 6; // 6 o'clock UTC is 10 or 11 PM in Bend: stars, the Milky Way and lamps come on top
const QUALITY = "button[data-world-quality]";

/**
 * The answer of /api/clouds (blog/src/weather/clouds/encode.go), which the server
 * here has none of: without one the page never loads the code that draws clouds
 * as volumes, and neither it nor its work would count. 64 x 64 cells weigh what a
 * real grid of 128 does once it is packed (12 to 18 KiB).
 */
export function cloudGrid(time) {
  const n = 64, head = { v: 1, time, n, half: 224, warp: 2.6, mid: [6, 0], cover: 0.5, night: true, wave: 0.2 };
  for (const [k, ice] of [["upper", 1], ["lower", 0]]) head[k] = { ice, broken: 0.4, wave: 0, wind: [10, 5], any: true };
  const h = Buffer.from(JSON.stringify(head)), size = Buffer.alloc(4), planes = [];
  size.writeUInt32LE(h.length);
  // each plane holds differences to its neighbours: one step, then all cells alike
  const even = (cells, v) => { const p = Buffer.alloc(cells); p[0] = v; return p; };
  for (const [top, base] of [[160, 140], [60, 40]]) planes.push(even((n / 2) ** 2, top), even((n / 2) ** 2, base), even(n * n, 90));
  return Buffer.concat([Buffer.from("CLD1"), size, h, ...planes]);
}

/** First visits that weigh the page, each in its heaviest light: after dark in Bend. */
export const FIRST = [
  ["phone", "light", { theme: "light" }],
  ["desktop", "light", { theme: "light", tier: 3 }],
  ["desktop", "dark", { theme: "dark", tier: 3 }],
  // a slower card: the page picks medium and the visitor asks for High
  ["desktop", "light, High pressed", { theme: "light", frame: 12, high: true, tier: 3 }],
  // the scene comes late, after the pictures it covers
  ["desktop", "light, slow line", { theme: "light", slow: true, tier: 3 }],
];

// Runs in the page before its own scripts. `frame` is the frame time that the
// scene's probe reads, so that it picks the quality and not the machine here.
function setUp({ frame, hour }) {
  const gl = WebGL2RenderingContext.prototype, get = gl.getParameter;
  for (const k of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "readPixels"]) gl[k] = () => {};
  gl.getParameter = function (x) { const v = get.call(this, x); return typeof v === "string" && /swiftshader/i.test(v) ? "A graphics card" : v; };
  for (const k of ["hardwareConcurrency", "deviceMemory"]) Object.defineProperty(Navigator.prototype, k, { get: () => 8, configurable: true });
  // nor may a busy machine's long tasks lower the quality on the way
  const types = PerformanceObserver.supportedEntryTypes.filter((t) => t !== "longtask");
  Object.defineProperty(PerformanceObserver, "supportedEntryTypes", { get: () => types, configurable: true });
  try { localStorage.setItem("terrain-frame-ms", String(frame)); } catch (e) { /* about:blank */ }
  if (hour !== undefined) {
    // the next time it is `hour` o'clock UTC, running on from there
    const day = 864e5, real = Date.now, ahead = (hour * 36e5 - (real() % day) + day) % day;
    window.Date = class extends Date { constructor(...a) { if (a.length) super(...a); else super(real() + ahead); } static now() { return real() + ahead; } };
  }
  // the line of light that runs down the page for nine seconds: painting it
  // without a graphics card takes every processor from the visits beside this one
  const still = new CSSStyleSheet();
  still.replaceSync(".frame-lines::before { animation: none !important; opacity: 0; }");
  document.adoptedStyleSheets = [still];
  const v = (window.__seen = { shift: 0, shifts: [] });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { v.shift += e.value; if (e.value > 0.01) v.shifts.push(`${e.value.toFixed(3)} at ${(e.startTime / 1000).toFixed(1)} s`); } }).observe({ type: "layout-shift", buffered: true });
  // The longest that the page's scripts make a press wait, and on what; kept over
  // a click on a link. Quick presses give no "event", the first one always counts.
  const presses = new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      const ms = e.processingEnd - e.startTime, worst = JSON.parse(sessionStorage.getItem("limits-press")) || [-1];
      if ((e.interactionId || e.entryType === "first-input") && ms > worst[0]) sessionStorage.setItem("limits-press", JSON.stringify([ms, `${e.name} ${e.target?.closest?.("button, a, summary, input")?.className || ""}`]));
    }
  });
  presses.observe({ type: "first-input", buffered: true });
  presses.observe({ type: "event", buffered: true, durationThreshold: 16 });
}

async function open(form, { theme = "dark", hour, frame = 4, slow, sharp = true } = {}) {
  // the whole browser, not Playwright's small one: that keeps no page for the back button
  const browser = await chromium.launch({ channel: "chromium", args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"], ignoreDefaultArgs: ["--disable-back-forward-cache"] });
  const context = await browser.newContext({ ...SCREENS[form], ...(sharp ? {} : { deviceScaleFactor: 1 }), colorScheme: theme });
  await context.addInitScript(setUp, { frame, hour });
  await context.route("**/api/clouds", async (r) => {
    const now = await r.request().frame().evaluate(() => Date.now()).catch(() => Date.now());
    await r.fulfill({ contentType: "application/octet-stream", body: cloudGrid(new Date(now - 6e5).toISOString()) });
  });
  const page = await context.newPage(), cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  // processor time, not time on the clock: other visits run beside this one
  await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
  if (slow) await cdp.send("Network.emulateNetworkConditions", SLOW);
  const metric = async (n) => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === n).value;
  const heap = async () => { for (let i = 0; i < 2; i++) { await cdp.send("HeapProfiler.collectGarbage"); await sleep(200); } return (await metric("JSHeapUsedSize")) / 1e6; };
  return { browser, page, cdp, metric, heap };
}

// the scene must be live, or nothing measured here counts
async function live(page) {
  await page.waitForFunction(() => document.documentElement.dataset.world, null, { timeout: 60000 });
  const d = await page.evaluate(() => { const d = document.documentElement.dataset; return { world: d.world, why: d.worldReason, tier: Number(d.worldTier), sky: d.worldSky, clouds: d.worldCloudVolumes || document.querySelector("[data-hero]")?.dataset.worldCloudVolumes, draws: document.querySelector("[data-hero]")?.__world?.draws }; });
  if (d.world !== "live" || !d.draws) throw new Error(`the scene is not live (${d.world}, ${d.why})`);
  return d;
}
const press = async (page, sel) => { const b = page.locator(sel).first(); if (!(await b.isVisible())) return false; await b.click(); await sleep(500); return true; };
const toFoot = (page) => page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight * 0.8) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } });
const toTop = (page) => page.evaluate(() => scrollTo(0, 0));

/**
 * A first visit, nothing touched: bytes until 30 s after load, the heap then, the
 * main thread from 30 to 60 s, and what ten rounds to the foot and back add to the
 * heap. On a busy machine the scene's start can reach into those 30 s: over
 * `restLimit` the next 30 s are read, twice at most. A page that never rests stays over.
 */
export async function firstVisit(site, form, restLimit, { high, tier, ...o }) {
  const { browser, page, cdp, metric, heap } = await open(form, { hour: NIGHT, ...o });
  try {
    let bytes = 0, js = 0; const url = new Map(), files = new Map(), scripts = new Set();
    cdp.on("Network.responseReceived", (e) => { if (e.type === "Script") scripts.add(e.requestId); });
    cdp.on("Network.requestWillBeSent", (e) => url.set(e.requestId, e.request.url.replace(site, "").replace(/\?.*/, "").split("/").pop()));
    cdp.on("Network.loadingFinished", (e) => { bytes += e.encodedDataLength; if (scripts.has(e.requestId)) js += e.encodedDataLength; files.set(url.get(e.requestId), (files.get(url.get(e.requestId)) || 0) + e.encodedDataLength); });
    await page.goto(site + "/", { waitUntil: "load", timeout: 60000 });
    const loaded = performance.now(); await live(page);
    const after = ((performance.now() - loaded) / 1000).toFixed(1);
    if (high) { await sleep(5000); await press(page, QUALITY); await press(page, QUALITY); }
    await sleep(30000 - (performance.now() - loaded));
    const weight = bytes / 1024, code = js / 1024, s = await live(page), at30 = await heap(), rests = [];
    if (tier && s.tier !== tier) throw new Error(`the scene runs at quality ${s.tier}, not ${tier}`);
    if (tier && s.clouds !== "live") throw new Error(`no clouds as volumes (${s.clouds})`);
    while (!rests.length || (rests.length < 3 && rests.at(-1) > restLimit)) {
      const busy = await metric("TaskDuration"), t = performance.now();
      await sleep(30000);
      rests.push((((await metric("TaskDuration")) - busy) / (performance.now() - t)) * 1000 * 100);
    }
    const start = rests.length > 1 ? await heap() : at30;
    for (let i = 0; i < 10; i++) { await toFoot(page); await toTop(page); await sleep(200); }
    await sleep(5000); await live(page);
    const heaviest = [...files].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n, b]) => `${n} ${Math.round(b / 1024)}`).join(", ");
    return { got: { js: code, weight, heap: at30, rest: rests.at(-1), scrolls: (await heap()) - start }, note: `live after ${after} s, at rest ${rests.map((r) => r.toFixed(1)).join(", then ")}%, quality ${s.tier}, ${s.sky}; ${heaviest}` };
  } finally { await browser.close(); }
}

/** What ten visits home and away add to the heap, with the browser's back-button cache on. */
export async function visits(site, form) {
  const { browser, page, heap } = await open(form);
  try {
    await page.goto(site + "/", { waitUntil: "load" }); await sleep(30000); await live(page);
    const start = await heap();
    // No clean-up between the visits: a forced one empties the browser's cache
    // of compiled scripts, every kept page then holds a copy of its own, and
    // the result jumps by 3 or 4 MB from run to run.
    for (let i = 0; i < 10; i++) { await page.goto(site + "/posts", { waitUntil: "load" }); await page.goto(site + "/", { waitUntil: "load" }); await sleep(3000); }
    await sleep(27000); await live(page);
    const end = await heap();
    // were the pages left behind really kept? Go away, press back, ask
    await page.evaluate(() => addEventListener("pageshow", (e) => { window.__kept = e.persisted; }));
    await page.goto(site + "/posts", { waitUntil: "load" }); await page.evaluate(() => { setTimeout(() => history.back(), 0); }); await sleep(2000);
    if (!(await page.evaluate(() => window.__kept))) throw new Error("the browser kept no page for the back button");
    return { got: { visits: end - start, heap: start }, note: `${start.toFixed(1)} to ${end.toFixed(1)} MB` };
  } finally { await browser.close(); }
}

/** Reading on from #experience on a slow line while the scene arrives: layout shift. */
export async function reading(site, form) {
  const { browser, page } = await open(form, { slow: true });
  try {
    await page.goto(site + "/#experience", { waitUntil: "commit" });
    await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length, null, { timeout: 30000 });
    await sleep(500);
    for (let i = 0; i < 4; i++) { await page.evaluate(() => scrollBy(0, 150)); await sleep(150); }
    await live(page); await sleep(2000); await toFoot(page); await sleep(500);
    const v = await page.evaluate(() => window.__seen);
    return { got: { shift: v.shift }, note: v.shifts.join(", ") };
  } finally { await browser.close(); }
}

/** From the top to the foot, then every control and a link: layout shift, and the longest that scripts make a press wait. */
export async function using(site, form) {
  // one pixel a point: a new quality makes the page wait for its new canvas, and
  // that is software here
  const { browser, page } = await open(form, { sharp: false });
  try {
    await page.goto(site + "/", { waitUntil: "load" }); await live(page); await sleep(3000);
    await toFoot(page); await toTop(page); await sleep(500);
    const menu = ".mobile-menu summary", phone = await press(page, menu);
    if (phone) await press(page, menu);
    for (let i = 0; i < 2; i++) await press(page, "[data-theme-toggle]");
    if (await press(page, "[data-palette-open]")) { await page.keyboard.type("post", { delay: 80 }); await sleep(300); await page.keyboard.press("Escape"); await sleep(400); }
    for (const b of ["data-world-time-mode", "data-world-quality", "data-world-pause", "data-explore", "data-explore", "data-world-pause"]) await press(page, `button[${b}]`);
    await live(page);
    const v = await page.evaluate(() => window.__seen);
    if (phone) await press(page, menu);
    await press(page, phone ? '.mobile-menu a[href="/posts"]' : '.site-header a[href="/posts"]');
    await page.waitForURL("**/posts"); await sleep(300);
    const [ms, on] = await page.evaluate(() => JSON.parse(sessionStorage.getItem("limits-press")) || []);
    return { got: { shift: v.shift, press: ms }, note: [`slowest: ${on}`, ...v.shifts].join(", ") };
  } finally { await browser.close(); }
}
