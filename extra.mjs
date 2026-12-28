// The Chrome checks that measure.mjs doesn't have. One part a call:
//   node extra.mjs phone|memory|visits|redraw <http://127.0.0.1:port> <folder for results>
// Same environment variables as measure.mjs. Each part starts browsers with new
// profiles inside KIT_TMP and removes them at the end.
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import puppeteer from "puppeteer-core";
import { sleep, median, proxy, drawRate, gpuBytes, longTasks, chromeGuard } from "./lib.mjs";

const [part, site, out] = process.argv.slice(2);
const chrome = process.env.CHROME || ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => fs.existsSync(p));
const headless = !!process.env.HEADLESS, rounds = Number(process.env.KIT_ROUNDS || 0);
const write = (name, v) => fs.writeFileSync(path.join(out, name), JSON.stringify(v, null, 1));
const newProfile = () => fs.mkdtempSync(path.join(process.env.KIT_TMP || os.tmpdir(), "chrome-"));
const BROWSERS = new Set();
// started by mac.sh: stop at once when told to, or when the program that started this is gone
if (process.env.KIT_TMP) {
  const quit = () => { for (const b of BROWSERS) try { b.process().kill("SIGKILL"); } catch (e) { /* gone */ } process.exit(143); };
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, quit);
  const parent = process.ppid; setInterval(() => { if (process.ppid !== parent) quit(); }, 2000).unref();
}
const start = async (profile, args = []) => { const b = await puppeteer.launch({ executablePath: chrome, headless, userDataDir: profile, defaultViewport: null, protocolTimeout: 300000, args: ["--no-first-run", "--no-default-browser-check", "--window-size=1440,1000", ...args, ...(headless ? ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] : [])] }); BROWSERS.add(b); return b; };
const drop = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
// tests without a graphics card: GL=1 names it one, GL=stub also skips the drawing
const softwareAsGpu = (page) => (process.env.GL ? page.evaluateOnNewDocument((stub) => { if (stub) for (const k of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[k] = () => {}; if (stub) WebGL2RenderingContext.prototype.readPixels = () => {}; const g = WebGL2RenderingContext.prototype.getParameter; WebGL2RenderingContext.prototype.getParameter = function (x) { const v = g.call(this, x); return typeof v === "string" && /swiftshader/i.test(v) ? "Some GPU" : v; }; }, process.env.GL === "stub") : null);
const world = (page) => page.evaluate(() => { const h = document.querySelector("[data-hero]"), w = h && h.__world, d = document.documentElement.dataset; return { state: d.world || null, why: d.worldReason, tier: d.worldTier, tierWhy: d.worldTierReason, draws: w ? w.draws : null, coarse: matchMedia("(pointer: coarse)").matches, view: `${innerWidth}x${innerHeight}@${devicePixelRatio}` }; });
// what the JavaScript heap holds after two forced clean-ups
const heap = async (cdp) => {
  for (let i = 0; i < 2; i++) { await cdp.send("HeapProfiler.collectGarbage"); await sleep(200); }
  const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value])), h = await cdp.send("Runtime.getHeapUsage").catch(() => ({}));
  return { heapMB: +(m.JSHeapUsedSize / 1e6).toFixed(1), documents: m.Documents, nodes: m.Nodes, listeners: m.JSEventListeners, buffersMB: h.backingStorageSize === undefined ? null : +(h.backingStorageSize / 1e6).toFixed(1) };
};

// ---- home on an emulated phone: bytes in the first 30 s, heap after a clean-up
async function phone() {
  const profile = newProfile(), browser = await start(profile);
  try {
    const page = (await browser.pages())[0]; await softwareAsGpu(page);
    await page.emulate({ viewport: { width: 412, height: 839, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }, userAgent: `Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) ${(await browser.version()).replace("Headless", "").replace(/\/(\d+)\..*/, "/$1.0.0.0")} Mobile Safari/537.36` });
    const cdp = await page.createCDPSession(); await cdp.send("Network.enable"); await cdp.send("Performance.enable");
    const reqs = new Map();
    cdp.on("Network.requestWillBeSent", (e) => reqs.set(e.requestId, { path: e.request.url.startsWith(site) ? new URL(e.request.url).pathname : "elsewhere", type: e.type, start: e.timestamp }));
    cdp.on("Network.loadingFinished", (e) => { const r = reqs.get(e.requestId); if (r) Object.assign(r, { bytes: e.encodedDataLength, end: e.timestamp }); });
    await page.goto(site + "/", { waitUntil: "load" }); await sleep(30000);
    const net = [...reqs.values()], kib = (f) => Math.round(net.filter(f).reduce((a, r) => a + (r.bytes || 0), 0) / 1024);
    write("phone.json", { emulated: true, world: await world(page), kib: kib(() => true), jsKib: kib((r) => r.type === "Script"), requests: net.length, ...(await heap(cdp)), network: net });
  } finally { await browser.close().catch(() => {}); drop(profile); }
}

// the heap by constructor: how many and their own size (not what they keep alive)
async function byKind(cdp) {
  let text = ""; const on = (e) => { text += e.chunk; };
  cdp.on("HeapProfiler.addHeapSnapshotChunk", on); await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false }); cdp.off("HeapProfiler.addHeapSnapshotChunk", on);
  const s = JSON.parse(text), f = s.snapshot.meta.node_fields, kinds = s.snapshot.meta.node_types[0], [T, N, S] = ["type", "name", "self_size"].map((k) => f.indexOf(k)), sum = new Map();
  for (let i = 0; i < s.nodes.length; i += f.length) { const t = kinds[s.nodes[i + T]], k = t === "object" || t === "native" ? s.strings[s.nodes[i + N]].slice(0, 60) : `(${t})`, v = sum.get(k) || [0, 0]; v[0]++; v[1] += s.nodes[i + S]; sum.set(k, v); }
  return [...sum].sort((a, b) => b[1][1] - a[1][1]).slice(0, 15).map(([k, [n, b]]) => `${k}: ${n}, ${(b / 1e6).toFixed(2)} MB`);
}

// ---- ten visits home and away, with Chrome's back-button cache on and off
async function visits(cacheOn, n) {
  const profile = newProfile(), browser = await start(profile, cacheOn ? [] : ["--disable-features=BackForwardCache"]);
  try {
    const page = (await browser.pages())[0]; await softwareAsGpu(page); await page.bringToFront();
    await page.evaluateOnNewDocument(() => addEventListener("pageshow", (e) => { window.__restored = e.persisted; }));
    const cdp = await page.createCDPSession(); await cdp.send("Performance.enable");
    await page.goto(site + "/", { waitUntil: "load" }); await sleep(30000);
    const r = { cacheOn, world: await world(page), start: await heap(cdp), each: [] };
    for (let i = 0; i < n; i++) {
      await page.goto(site + "/posts", { waitUntil: "load" }); await page.goto(site + "/", { waitUntil: "load" }); await sleep(3000);
      r.each.push(await heap(cdp));
    }
    await sleep(27000); r.end = await heap(cdp);
    if (cacheOn) r.heapByKind = await byKind(cdp).catch((e) => [String(e)]);
    // is the cache really on or off? Go away, press back, ask the page.
    await page.goto(site + "/posts", { waitUntil: "load" }); await page.evaluate(() => { setTimeout(() => history.back(), 0); }); await sleep(3000);
    r.restoredFromCache = await page.evaluate(() => (location.pathname === "/" ? !!window.__restored : null)).catch(() => null);
    return r;
  } finally { await browser.close().catch(() => {}); drop(profile); }
}
async function memory() {
  const n = rounds || 10, [on, off] = await Promise.allSettled([visits(true, n), visits(false, n)]);
  write("memory.json", { visits: n, cacheOn: on.value || { failed: String(on.reason) }, cacheOff: off.value || { failed: String(off.reason) } });
}

// ---- first visit against repeat visits: Lighthouse on home, phone profile.
// A new profile: runs 1, 2, 3. Then the browser starts again on that profile
// (run 4), and once more with its graphics cache emptied (run 5). Three such
// rounds, two more first visits, and one first visit with the profiler on, which
// names the functions in the long tasks and doesn't count in the numbers.
async function firstVisits() {
  const { default: lighthouse } = await import("lighthouse"), all = [];
  const keep = () => {
    const by = (s, k) => median(all.flat().filter((r) => r.step === s).map((r) => r[k]));
    write("visits.json", { rounds: all, longTasksFirstVisit: profiled, median: Object.fromEntries(["first", "second", "third", "restarted", "graphics cache emptied"].map((s) => [s, { performance: by(s, "performance"), tbt: by(s, "tbt"), lcp: by(s, "lcp") }])) });
  };
  const run = async (browser, step) => {
    const page = (await browser.pages())[0], cdp = await page.createCDPSession();
    await cdp.send("Network.clearBrowserCache"); await cdp.send("Storage.clearDataForOrigin", { origin: new URL(site).origin, storageTypes: "local_storage,indexeddb,cache_storage,service_workers" }).catch(() => {}); await cdp.detach();
    const { lhr: l } = await lighthouse(site + "/", { port: Number(new URL(browser.wsEndpoint()).port), output: "json", logLevel: "error", disableStorageReset: true, onlyCategories: ["performance"] });
    const items = (k) => ((l.audits[k] || {}).details || {}).items || [], num = (k) => Math.round((l.audits[k] || {}).numericValue ?? NaN);
    return { step, performance: Math.round(l.categories.performance.score * 100), tbt: num("total-blocking-time"), lcp: num("largest-contentful-paint"), tti: num("interactive"), work: Object.fromEntries(items("mainthread-work-breakdown").map((x) => [x.group, Math.round(x.duration)])), longest: items("long-tasks").sort((a, b) => b.duration - a.duration).slice(0, 3).map((x) => ({ from: String(x.url).replace(site, ""), start: Math.round(x.startTime), ms: Math.round(x.duration) })) };
  };
  const whole = rounds || 3; let profiled = null;
  for (let i = 0; i < whole + (rounds ? 0 : 2); i++) {
    const profile = newProfile(); let browser = null; const runs = [];
    try {
      browser = await start(profile);
      runs.push(await run(browser, "first"));
      if (i >= whole) continue;
      for (const s of ["second", "third"]) runs.push(await run(browser, s));
      await browser.close(); browser = await start(profile);
      runs.push(await run(browser, "restarted"));
      await browser.close(); browser = null;
      const emptied = [];
      for (const d of fs.readdirSync(profile, { recursive: true, withFileTypes: true })) if (d.isDirectory() && /^(GPUCache|ShaderCache|GrShaderCache|GraphiteDawnCache|DawnCache|DawnGraphiteCache|DawnWebGPUCache|GPUPersistentCache)$/.test(d.name)) { emptied.push(d.name); drop(path.join(d.parentPath, d.name)); }
      browser = await start(profile);
      runs.push({ ...(await run(browser, "graphics cache emptied")), emptied });
    } catch (e) { runs.push({ failed: String(e) }); } finally { if (browser) await browser.close().catch(() => {}); drop(profile); all.push(runs); }
    keep();
  }
  const profile = newProfile(); let browser = null;
  try {
    browser = await start(profile);
    const { artifacts: a } = await lighthouse(site + "/", { port: Number(new URL(browser.wsEndpoint()).port), output: "json", logLevel: "error", disableStorageReset: true, onlyCategories: ["performance"], additionalTraceCategories: "disabled-by-default-v8.cpu_profiler" });
    profiled = longTasks(a.Trace || (a.traces && a.traces.defaultPass) || {}, site);
  } catch (e) { profiled = [{ failed: String(e).slice(0, 200) }]; } finally { if (browser) await browser.close().catch(() => {}); drop(profile); }
  keep();
}

// ---- redraws a second from the page's start, the same recording Safari gets
async function redraw() {
  const profile = newProfile(), browser = await start(profile), guard = chromeGuard(browser, (m) => console.log("window:", m));
  // a covered recording is thrown away and made again, once
  const take = async () => {
    const px = await proxy(Number(new URL(site).port), { probe: false }), page = await browser.newPage();
    try {
      await softwareAsGpu(page); await page.bringToFront(); await sleep(3000); const g0 = await gpuBytes();
      page.goto(px.url("chrome")).catch(() => {});
      await sleep(45000); const g1 = await gpuBytes(), r = await px.wait("chrome", 120000);
      return r && { ...r, startRate: drawRate(r.timeline.samples, 4900, 30100), restRate: drawRate(r.timeline.samples, 29900, 60100), graphicsMB: g0 !== null && g1 !== null ? Math.round((g1 - g0) / 1e6) : null };
    } finally { px.close(); await page.close().catch(() => {}); }
  };
  try {
    const { value: r, window } = guard ? await guard.sample("redraws", take, 2) : { value: await take() };
    if (!r) throw new Error("no recording came back");
    write("redraw-chrome.json", { ...r, window });
  } finally { await browser.close().catch(() => {}); drop(profile); }
}

const parts = { phone, memory, visits: firstVisits, redraw };
if (!parts[part] || !/^http:\/\/127\.0\.0\.1:\d+$/.test(site || "") || !out) { console.error("usage: node extra.mjs phone|memory|visits|redraw http://127.0.0.1:port folder"); process.exit(2); }
if (!chrome) { console.error("Chrome is not installed"); process.exit(3); }
await parts[part]().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
