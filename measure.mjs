// Measures the site in the Chrome of this machine and writes the raw files.
//   node measure.mjs <site address> [--out DIR] [--only lh,use] [--runs 5] [--types home,posts] [--stills 1]
// --stills 1: still pictures in place of the live scene, by the site's own setting:
// the note it keeps for the session when a device is too slow (tier 0).
// The first page opens in a new Chrome window with a profile of its own. When
// the site wants a sign-in, sign in there: the script waits until the home page
// shows, and never sees or stores what is typed. The profile is deleted at the end.
// KIT_TMP = folder for the browser profile (default: the system's temporary folder).
// CHROME = path to the browser, HEADLESS=1 = no window, GL=1 = let software GL pass as a graphics card, GL=stub = and draw nothing (tests).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import puppeteer from "puppeteer-core";
import { chromeGuard } from "./lib.mjs";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const site = (process.argv[2] || "").replace(/\/$/, "");
if (!/^https?:\/\//.test(site)) { console.error("usage: node measure.mjs https://the-site"); process.exit(2); }
const out = path.resolve(arg("out", path.join(os.homedir(), "blog-dev-evidence")));
const only = arg("only", "lh,use").split(",");
const runs = Number(arg("runs", 5)), stills = arg("stills", "") === "1";
const useStills = (page) => page.evaluateOnNewDocument(() => { try { sessionStorage.setItem("terrain-tier", JSON.stringify({ tier: 0, reason: "probe-too-slow" })); } catch (e) { /* about:blank */ } });
const chrome = process.env.CHROME || ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => fs.existsSync(p));
const headless = !!process.env.HEADLESS;
fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync(path.join(process.env.KIT_TMP || os.tmpdir(), "blog-kit-"));
// Nothing of the sign-in reaches a file: traces lose their network log and all
// but a few response headers, and the value of every cookie is cut from every file.
const secrets = new Set();
const learn = async (cdp) => { for (const c of (await cdp.send("Network.getAllCookies")).cookies) if (c.value.length >= 6) { secrets.add(c.value); secrets.add(encodeURIComponent(c.value)); } };
const KEEP = /^(cache-control|content-encoding|content-type|content-length|etag|vary|server-timing|x-page-cache)$/i;
const scrub = (t) => { if (!t || !t.traceEvents) return t; const traceEvents = t.traceEvents.filter((e) => !/netlog/.test(e.cat || "")); for (const e of traceEvents) { const d = e.args && e.args.data; if (d && Array.isArray(d.headers)) d.headers = d.headers.filter((h) => KEEP.test(h.name)); } return { traceEvents }; };
const save = (name, v) => { let s = typeof v === "string" ? v : JSON.stringify(scrub(v)); for (const x of secrets) s = s.split(x).join("[cut]"); fs.writeFileSync(path.join(out, name + ".gz"), zlib.gzipSync(s)); return name + ".gz"; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => { const s = a.filter((x) => x !== null && x !== undefined).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1) : null; };

const BROWSERS = new Set();
// started by mac.sh: stop at once when told to, or when the program that started this is gone
if (process.env.KIT_TMP) {
  const quit = () => { for (const b of BROWSERS) try { b.process().kill("SIGKILL"); } catch (e) { /* gone */ } process.exit(143); };
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, quit);
  const parent = process.ppid; setInterval(() => { if (process.ppid !== parent) quit(); }, 2000).unref();
}
const browser = await puppeteer.launch({ executablePath: chrome, headless, userDataDir: profile, defaultViewport: null, protocolTimeout: 300000, args: ["--no-first-run", "--no-default-browser-check", "--window-size=1440,1000", ...(headless ? ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] : [])] });
BROWSERS.add(browser);
// home's frame times and processor use count only from a window nobody covered (lib.mjs)
const guard = process.env.KIT_TMP ? chromeGuard(browser, (m) => console.log("window:", m)) : null;
const clean = async (type, what, take) => (guard && type === "home" ? guard.sample(what, take) : { value: await take(1), window: undefined });
const summary = { site: new URL(site).host, at: new Date().toISOString(), machine: { os: `${os.type()} ${os.release()} ${os.arch()}`, cpu: os.cpus()[0].model, cores: os.cpus().length, ram: Math.round(os.totalmem() / 2 ** 30) + " GB" }, chrome: await browser.version(), stills, lighthouse: {}, use: {} };
const flush = () => fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(summary, null, 1));

// tests without a graphics card
const softwareAsGpu = (page) => page.evaluateOnNewDocument((stub) => {
  if (stub) for (const k of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "readPixels"]) WebGL2RenderingContext.prototype[k] = () => {};
  const g = WebGL2RenderingContext.prototype.getParameter;
  WebGL2RenderingContext.prototype.getParameter = function (x) { const v = g.call(this, x); return typeof v === "string" && /swiftshader/i.test(v) ? "Some GPU" : v; };
}, process.env.GL === "stub");
// Every press of one new visit: [what was pressed, event, ms until the next picture, ms until the page's scripts were done]
async function fresh(p) {
  const done = {};
  for (const [form, view] of [["desktop", null], ["phone", { width: 412, height: 839, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }]]) { done[form] = [];
    for (let n = 0; n < 5; n++) {
      const context = await browser.createBrowserContext();
      try {
        const page = await context.newPage(); if (stills) await useStills(page); if (process.env.GL) await softwareAsGpu(page);
        await page.setViewport(view || (headless ? { width: 1440, height: 900 } : null)); await page.bringToFront();
        await page.evaluateOnNewDocument(() => { new PerformanceObserver((l) => { const all = JSON.parse(sessionStorage.getItem("kit-presses") || "[]"); for (const e of l.getEntries()) if (e.interactionId) { const b = e.target && e.target.closest ? e.target.closest("a, button, summary, input") || e.target : null; all.push([b ? (b.getAttribute("aria-label") || b.getAttribute("class") || b.tagName).slice(0, 40) : "?", e.name, Math.round(e.duration), Math.round(e.processingEnd - e.startTime)]); } sessionStorage.setItem("kit-presses", JSON.stringify(all)); }).observe({ type: "event", buffered: true, durationThreshold: 16 }); });
        await page.goto(site + p, { waitUntil: "load" });
        // a visitor's first press comes about two seconds after the page
        await sleep(2000);
        const press = async (sel) => { const el = await page.$(sel); if (!el || !(await el.isVisible())) return false; await (form === "phone" ? el.tap() : el.click()).catch(() => {}); await sleep(600); return true; };
        const menu = ".mobile-menu summary", small = await press(menu); if (small) await press(menu);
        for (let i = 0; i < 2; i++) await press("[data-theme-toggle]");
        if (await press("[data-palette-open]")) { await page.keyboard.type("post", { delay: 80 }); await sleep(300); await page.keyboard.press("Escape"); await sleep(400); }
        for (const k of ["data-world-time-mode", "data-world-quality", "data-world-pause", "data-explore", "data-explore", "data-world-pause"]) await press(`button[${k}]`);
        if (small) await press(menu);
        const to = p === "/posts" ? "/contact" : "/posts", left = await press(small ? `.mobile-menu a[href="${to}"]` : `.site-header a[href="${to}"]`);
        await sleep(400); if (!left || new URL(page.url()).pathname !== to) throw new Error("the link was not followed");
        const events = await page.evaluate(() => JSON.parse(sessionStorage.getItem("kit-presses") || "[]")); if (!events.length) throw new Error("no press was seen");
        const top = [...events].sort((a, b) => b[2] - a[2])[0]; done[form].push({ slowest: top[2], on: top[0], events });
      } catch (e) { done[form].push({ failed: String(e.message || e).split("\n")[0].slice(0, 160) }); } finally { await context.close().catch(() => {}); }
    } }
  return done;
}
const raws = {};

try {
  const first = (await browser.pages())[0] || (await browser.newPage());
  await first.goto(site + "/", { waitUntil: "domcontentloaded" }).catch(() => {});
  const isHome = () => first.evaluate(() => !!document.querySelector("[data-hero]")).catch(() => false);
  if (!(await isHome())) console.log("\n>>> Sign in to the site in the Chrome window that just opened. This waits up to 10 minutes.\n");
  for (let i = 0; i < 600 && !(await isHome()); i++) await sleep(1000);
  if (!(await isHome())) throw new Error("the home page never showed");
  console.log("home page is in; measuring");
  { const c = await first.createCDPSession(); await learn(c); await c.detach(); }
  summary.assets = await first.evaluate(() => [...document.querySelectorAll("[data-hero]")].flatMap((e) => Object.values(e.dataset)).filter((v) => /[?&]v=/.test(v)).slice(0, 3).map((v) => v.replace(/^https?:\/\/[^/]+/, "")));
  await first.goto(site + "/posts", { waitUntil: "domcontentloaded" });
  const link = (sel) => first.evaluate((s) => { const a = document.querySelector(s); return a && new URL(a.href).pathname; }, sel);
  const all = { home: "/", posts: "/posts", category: await link('main a[href^="/category/"], a[href^="/category/"]'), article: await link('main a[href^="/article/"], a[href^="/article/"]'), contact: "/contact" };
  const types = Object.fromEntries(Object.entries(all).filter(([k, v]) => v && arg("types", Object.keys(all).join(",")).split(",").includes(k)));
  summary.pages = types;
  flush();

  // ---- Lighthouse: every page type, phone and desktop, median of the runs
  if (only.includes("lh")) {
    const { default: lighthouse, desktopConfig } = await import("lighthouse");
    const port = Number(new URL(browser.wsEndpoint()).port);
    // the setting lives in one tab, so with stills Lighthouse gets that tab
    const own = stills ? await browser.newPage() : undefined; if (own) await useStills(own);
    for (const [type, p] of Object.entries(types)) for (const form of ["mobile", "desktop"]) {
      const rows = [];
      for (let n = 1; n <= runs; n++) {
        // keep the sign-in, drop everything the page itself stored
        const cdp = await first.createCDPSession();
        await cdp.send("Network.clearBrowserCache");
        await learn(cdp);
        await cdp.send("Storage.clearDataForOrigin", { origin: new URL(site).origin, storageTypes: "local_storage,indexeddb,cache_storage,service_workers" }).catch(() => {});
        await cdp.detach();
        const r = await lighthouse(site + p, { port, output: "json", logLevel: "error", disableStorageReset: true, onlyCategories: ["performance", "accessibility", "best-practices", "seo"] }, form === "desktop" ? desktopConfig : undefined, own);
        const shown = own ? await own.evaluate(() => ({ state: document.documentElement.dataset.world || null, why: document.documentElement.dataset.worldReason || null })).catch(() => null) : undefined;
        const l = r.lhr, num = (k) => { const a = l.audits[k]; return a && a.numericValue !== undefined ? +a.numericValue.toFixed(3) : null; };
        const row = { ...Object.fromEntries(Object.entries(l.categories).map(([k, c]) => [k, c.score === null ? null : Math.round(c.score * 100)])), fcp: num("first-contentful-paint"), lcp: num("largest-contentful-paint"), cls: num("cumulative-layout-shift"), tbt: num("total-blocking-time"), si: num("speed-index"), bytes: num("total-byte-weight"), failed: Object.values(l.audits).filter((a) => a.score !== null && a.score < 0.9 && a.scoreDisplayMode !== "informative").map((a) => a.id), error: l.runtimeError ? l.runtimeError.code : undefined, world: shown };
        rows.push(row);
        delete l.audits["screenshot-thumbnails"]; delete l.audits["final-screenshot"]; delete l.fullPageScreenshot;
        row.file = save(`lh-${type}-${form}-${n}.json`, l);
        if (n === 1) save(`lh-${type}-${form}-${n}.trace.json`, r.artifacts.Trace || (r.artifacts.traces && r.artifacts.traces.defaultPass) || {});
      }
      const med = Object.fromEntries(["performance", "accessibility", "best-practices", "seo", "fcp", "lcp", "cls", "tbt", "si", "bytes"].map((k) => [k, median(rows.map((x) => x[k]))]));
      summary.lighthouse[`${type} ${form}`] = { median: med, runs: rows };
      console.log(`${type} ${form}`.padEnd(18), JSON.stringify(med));
      flush();
    }
  }

  // ---- In use: load, rest, scroll, pointer, interactions, memory
  if (only.includes("use")) for (const [type, p] of Object.entries(types)) {
    const page = await browser.newPage(); await page.bringToFront(); if (stills) await useStills(page);
    if (guard && type === "home") await guard.ready(); // before the load, so that nothing is touched from 30 to 60 s
    await page.setViewport(headless ? { width: 1440, height: 900 } : null);
    if (process.env.GL) await softwareAsGpu(page);
    await page.evaluateOnNewDocument(() => {
      const v = (window.__v = { lcp: 0, el: "", shift: 0, events: [], long: [] });
      const on = (type, f, o = {}) => { try { new PerformanceObserver((l) => l.getEntries().forEach(f)).observe({ type, buffered: true, ...o }); } catch (e) { /* not here */ } };
      on("largest-contentful-paint", (e) => { v.lcp = e.startTime; v.el = e.element ? e.element.tagName + "." + e.element.className : ""; });
      on("layout-shift", (e) => { if (!e.hadRecentInput) v.shift += e.value; });
      on("event", (e) => { if (e.interactionId) v.events.push([e.name, Math.round(e.duration), Math.round(e.startTime)]); }, { durationThreshold: 16 });
      on("longtask", (e) => v.long.push([Math.round(e.startTime), Math.round(e.duration)]));
    });
    const cdp = await page.createCDPSession();
    await cdp.send("Network.enable"); await cdp.send("Performance.enable"); await cdp.send("Network.setCacheDisabled", { cacheDisabled: true }); await cdp.send("Network.clearBrowserCache"); // the scene's own frame doesn't follow the first of the two
    const reqs = new Map();
    cdp.on("Network.requestWillBeSent", (e) => reqs.set(e.requestId, { path: e.request.url.startsWith(site) ? new URL(e.request.url).pathname : new URL(e.request.url).host || "data", type: e.type, start: e.timestamp }));
    cdp.on("Network.responseReceived", (e) => { const r = reqs.get(e.requestId); if (r) Object.assign(r, { status: e.response.status, protocol: e.response.protocol, encoding: e.response.headers["content-encoding"] || e.response.headers["Content-Encoding"] || "" }); });
    cdp.on("Network.loadingFinished", (e) => { const r = reqs.get(e.requestId); if (r) Object.assign(r, { bytes: e.encodedDataLength, end: e.timestamp }); });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    await page.tracing.start({ categories: ["devtools.timeline", "blink.user_timing", "loading", "latencyInfo", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame"] });
    await page.goto(site + p, { waitUntil: "load" });
    await sleep(30000);
    const files = [save(`use-${type}-load.trace.json`, JSON.parse(Buffer.from(await page.tracing.stop()).toString()))];
    const net = [...reqs.values()], sum = (f) => Math.round(net.filter(f).reduce((a, r) => a + (r.bytes || 0), 0) / 1024);
    files.push(save(`use-${type}-network.json`, net));
    const u = (summary.use[type] = { path: p, weightKiB: { all: sum(() => true), js: sum((r) => r.type === "Script"), css: sum((r) => r.type === "Stylesheet"), fonts: sum((r) => r.type === "Font"), images: sum((r) => r.type === "Image"), other: sum((r) => !["Script", "Stylesheet", "Font", "Image"].includes(r.type)) }, requests: net.length });
    const met = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    const world = () => page.evaluate(() => { const h = document.querySelector("[data-hero]"), w = h && h.__world, d = document.documentElement.dataset, c = document.querySelector("canvas"); let gpu = ""; try { const g = document.createElement("canvas").getContext("webgl2"), x = g.getExtension("WEBGL_debug_renderer_info"); gpu = g.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : g.RENDERER); } catch (e) { gpu = "none"; } return { state: d.world, why: d.worldReason, tier: d.worldTier, tierWhy: d.worldTierReason, frameMs: d.worldFrameMs, draws: w ? w.draws : null, canvas: c ? c.width + "x" + c.height : null, view: innerWidth + "x" + innerHeight + "@" + devicePixelRatio, gpu }; });
    // processor seconds used by this browser's processes (macOS and Linux)
    // processor seconds of this Chrome and everything it started (macOS and Linux ps)
    const cpu = () => {
      const kids = new Map(), secs = new Map();
      for (const l of execFileSync("ps", ["-axo", "pid=,ppid=,time="], { maxBuffer: 1 << 26 }).toString().split("\n")) {
        const m = l.trim().match(/^(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):([\d.]+)$/);
        if (!m) continue;
        secs.set(+m[1], (+m[3] || 0) * 86400 + (+m[4] || 0) * 3600 + +m[5] * 60 + +m[6]);
        kids.set(+m[2], [...(kids.get(+m[2]) || []), +m[1]]);
      }
      const sum = (pid) => (secs.get(pid) || 0) + (kids.get(pid) || []).reduce((t, k) => t + sum(k), 0);
      return sum(browser.process().pid);
    };
    const heap = async () => { await cdp.send("HeapProfiler.collectGarbage"); return +((await met()).JSHeapUsedSize / 1e6).toFixed(1); };
    u.heapMB = await heap();
    // at rest, 30 s
    let wb, cb; const raw = {};
    const rest = await clean(type, "at rest", async (n) => {
      if (n > 1) await sleep(5000);
      const from = await page.evaluate(() => Math.round(performance.now() / 1000)), a = await met(), wa = await world(), ca = cpu(), t0 = Date.now();
      // every 5 s: seconds since the first look, processor seconds of all Chrome processes, seconds the main thread was busy, draws
      raw.rest = [[0, 0, 0, 0]]; for (let i = 1; i <= 6; i++) { await sleep(t0 + i * 5000 - Date.now()); raw.rest.push([+((Date.now() - t0) / 1000).toFixed(2), +(cpu() - ca).toFixed(2), +((await met()).TaskDuration - a.TaskDuration).toFixed(4), wa.draws === null ? null : (await world()).draws - wa.draws]); }
      const b = await met(); wb = await world(); cb = cpu(); const s = (Date.now() - t0) / 1000;
      return { mainPct: +(((b.TaskDuration - a.TaskDuration) / s) * 100).toFixed(2), allProcessesPct: +(((cb - ca) / s) * 100).toFixed(1), drawsPerSecond: wa.draws === null ? null : +((wb.draws - wa.draws) / s).toFixed(2), fromSecond: from };
    });
    u.rest = { ...rest.value, window: rest.window };
    u.world = wb; u.processorSeconds = +cb.toFixed(1);
    // moving: real wheel and pointer input, frame times from the page
    const frames = async (what, act) => {
      await page.evaluate(() => { window.__f = []; let last = 0; const step = (n) => { if (last) window.__f.push(n - last); last = n; window.__r = requestAnimationFrame(step); }; window.__r = requestAnimationFrame(step); });
      const d0 = (await world()).draws, t = Date.now();
      await act();
      const secs = (Date.now() - t) / 1000, f = await page.evaluate(() => { cancelAnimationFrame(window.__r); return window.__f; });
      raw[what] = { seconds: secs, sceneDraws: d0 === null ? null : (await world()).draws - d0, frameMs: f.map((x) => +x.toFixed(1)) };
      u[what] = { frames: f.length, middleMs: pct(f, 0.5), p95Ms: pct(f, 0.95), worstMs: pct(f, 1), drawsPerSecond: d0 === null ? null : +(((await world()).draws - d0) / secs).toFixed(1) };
    };
    const vp = await page.evaluate(() => [innerWidth, innerHeight]);
    let moves = null;
    const moved = await clean(type, "moving", async (n) => {
      if (n > 1) { await page.evaluate(() => scrollTo(0, 0)); await sleep(3000); }
      await page.tracing.start({ categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "gpu"] });
      await page.mouse.move(vp[0] * 0.8, vp[1] / 2);
      await frames("scroll", async () => { for (let i = 0; i < 240; i++) { await page.mouse.wheel({ deltaY: i < 160 ? 90 : -180 }); await sleep(25); } });
      await page.evaluate(() => scrollTo(0, 0)); await sleep(500);
      await frames("pointer", async () => { for (let i = 0; i < 240; i++) { await page.mouse.move(vp[0] * (0.5 + 0.35 * Math.sin(i / 18)), vp[1] * (0.5 + 0.2 * Math.cos(i / 11))); await sleep(16); } });
      moves = JSON.parse(Buffer.from(await page.tracing.stop()).toString());
    });
    u.moving = { window: moved.window };
    u.worldAfterMoving = (await world()).state || null;
    files.push(save(`use-${type}-move.trace.json`, moves));
    // interactions: theme twice, search open, type, close; on home the scene buttons
    const press = async (sel) => { const el = await page.$(sel); if (el && (await el.isVisible())) { await el.click().catch(() => {}); await sleep(900); return true; } return false; };
    const controls = async () => {
      for (let i = 0; i < 2; i++) await press("[data-theme-toggle]");
      if (await press("[data-palette-open]")) { await page.keyboard.type("post", { delay: 80 }); await sleep(300); await page.keyboard.press("Escape"); await sleep(400); }
      for (const k of ["data-world-time-mode", "data-world-quality", "data-world-pause", "data-explore", "data-explore", "data-world-pause"]) await press(`button[${k}]`);
      await page.evaluate(() => { try { localStorage.removeItem("terrain-quality"); } catch (e) { /* no storage */ } });
    };
    // memory after ten rounds
    for (let i = 0; i < 10; i++) { await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += 900) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 40)); } scrollTo(0, 0); }); await sleep(300); }
    await sleep(3000); u.heapAfterScrollsMB = await heap();
    // hidden tab: nothing may be drawn
    if (wb.draws !== null) { const m0 = (await world()).draws; await page.evaluate(async () => { scrollTo(0, 300); await new Promise((r) => setTimeout(r, 800)); scrollTo(0, 0); }); await sleep(500); u.drawsBeforeHiding = (await world()).draws - m0; const cover = await browser.newPage(); await cover.bringToFront(); await sleep(1500); const h0 = (await world()).draws; await sleep(8000); u.hiddenDraws = (await world()).draws - h0; u.wasHidden = await page.evaluate(() => document.hidden); u.worldWhenHidden = (await world()).state || null; await cover.close(); }
    // last, because Low, one of the qualities it passes, lets go of most of the scene
    await controls();
    const v = await page.evaluate(() => window.__v);
    Object.assign(u, { lcpMs: Math.round(v.lcp), lcpElement: v.el, shiftWholeVisit: +v.shift.toFixed(4), longTasks: v.long.slice(0, 12), longestTaskMs: Math.max(0, ...v.long.filter((x) => x[0] < 30000).map((x) => x[1])), errors });
    await page.close();
    // response time: five new visits as a desktop and five as a phone, nothing
    // stored, every control once and a link at the end
    const five = await (guard && type === "home" ? guard.sample("presses", () => fresh(p), 2) : fresh(p).then((value) => ({ value })));
    u.interactionMs = Object.fromEntries(Object.entries(five.value).map(([form, vs]) => [form, { each: vs.map((x) => (x.failed ? null : x.slowest)), middle: vs.some((x) => x.failed) ? null : median(vs.map((x) => x.slowest)), slowest: vs.map((x) => x.failed || x.on) }])); u.interactionMs.window = five.window;
    raw.presses = Object.fromEntries(Object.entries(five.value).map(([form, vs]) => [form, vs.map((x) => x.events || x.failed)]));
    raws[type] = raw; fs.writeFileSync(path.join(out, "samples-chrome.json"), JSON.stringify(raws));
    u.files = files;
    console.log("in use", type.padEnd(9), JSON.stringify({ kib: u.weightKiB.all, js: u.weightKiB.js, rest: u.rest, scroll: u.scroll, pointer: u.pointer, inp: [u.interactionMs.desktop.middle, u.interactionMs.phone.middle], heap: [u.heapMB, u.heapAfterScrollsMB], world: wb.state + "/" + wb.tier }));
    flush();
  }
  summary.done = new Date().toISOString();
  flush();
  console.log("\nDone. Files are in " + out);
} catch (e) { summary.failed = String(e && e.stack); flush(); console.error(e); process.exitCode = 1; } finally {
  await browser.close().catch(() => {});
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
