// The Chrome checks that measure.mjs doesn't have. One part a call:
//   node extra.mjs phone|cases|pictures|memory|visits|redraw <http://127.0.0.1:port> <folder for results>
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

const documents = async (cdp) => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "Documents").value;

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

// ---- home in every light: both themes, by day and after dark in Bend, and with
// High pressed on a medium card; then a visit that opens the work history on a
// slow line and reads on. All at once, each in a window and profile of its own:
// bytes and layout don't depend on how fast the pictures come. The scene draws on
// the real graphics card, but the quality is given (its probe gets a frame time),
// because the limit is for the highest one. Windows may cover each other here.
const DAY = 20, NIGHT = 6, SLOW = { offline: false, latency: 150, downloadThroughput: 209715, uploadThroughput: 96000 }; // hours UTC; Lighthouse's slow 4G
const VIEW = { phone: { width: 412, height: 839, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }, tablet: { width: 820, height: 1180, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, desktop: { width: 1440, height: 900, deviceScaleFactor: 2 } };
const setUp = ({ frame, hour }) => {
  for (const k of ["hardwareConcurrency", "deviceMemory"]) Object.defineProperty(Navigator.prototype, k, { get: () => 8, configurable: true });
  const types = PerformanceObserver.supportedEntryTypes.filter((t) => t !== "longtask"); Object.defineProperty(PerformanceObserver, "supportedEntryTypes", { get: () => types, configurable: true });
  try { localStorage.setItem("terrain-frame-ms", String(frame)); } catch (e) { /* about:blank */ }
  if (hour !== undefined) { const day = 864e5, real = Date.now, ahead = (hour * 36e5 - (real() % day) + day) % day; window.Date = class extends Date { constructor(...a) { if (a.length) super(...a); else super(real() + ahead); } static now() { return real() + ahead; } }; }
  const v = (window.__shifts = []); new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) v.push([Math.round(e.startTime), +e.value.toFixed(5)]); }).observe({ type: "layout-shift", buffered: true });
};
const settled = (page) => page.waitForFunction(() => document.documentElement.dataset.world, { timeout: 60000, polling: 250 });
async function inWindow(form, theme, o, act) {
  const profile = newProfile(), browser = await start(profile, ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-features=CalculateNativeWinOcclusion"]);
  try {
    const page = (await browser.pages())[0]; await softwareAsGpu(page); await page.evaluateOnNewDocument(setUp, { frame: 4, ...o });
    await page.setViewport(VIEW[form]); await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    const cdp = await page.createCDPSession(); await cdp.send("Network.enable");
    return await act(page, cdp);
  } finally { await browser.close().catch(() => {}); drop(profile); }
}
const weigh = (form, theme, hour, o = {}) => inWindow(form, theme, { hour, ...o }, async (page, cdp) => {
  const reqs = new Map();
  cdp.on("Network.requestWillBeSent", (e) => reqs.set(e.requestId, { path: e.request.url.startsWith(site) ? new URL(e.request.url).pathname : "elsewhere" }));
  cdp.on("Network.loadingFinished", (e) => { const r = reqs.get(e.requestId); if (r) r.bytes = e.encodedDataLength; });
  await page.goto(site + "/", { waitUntil: "load" }); const loaded = Date.now(); await settled(page); let pressed = 0;
  if (o.high) { await sleep(5000); for (let i = 0; i < 2; i++) { await page.click("button[data-world-quality]"); pressed++; await sleep(500); } }
  await sleep(30000 - (Date.now() - loaded));
  const net = [...reqs.values()].filter((r) => r.bytes);
  return { form, theme, time: hour === DAY ? "day" : "night", high: !!o.high, pressed, kib: Math.round(net.reduce((a, r) => a + r.bytes, 0) / 1024), sky: await page.evaluate(() => document.documentElement.dataset.worldSky), world: await world(page), files: net.sort((a, b) => b.bytes - a.bytes).map((r) => [r.path, r.bytes]) };
});
const reading = (form) => inWindow(form, "dark", {}, async (page, cdp) => {
  await cdp.send("Network.emulateNetworkConditions", SLOW);
  await page.goto(site + "/#experience", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length, { timeout: 30000, polling: 50 });
  const painted = await page.evaluate(() => Math.round(performance.getEntriesByName("first-contentful-paint")[0].startTime));
  await sleep(500); const from = await page.evaluate(() => Math.round(performance.now()));
  for (let i = 0; i < 4; i++) { await page.evaluate(() => scrollBy(0, 150)); await sleep(150); }
  await settled(page); const liveAt = await page.evaluate(() => Math.round(performance.now())); await sleep(2000);
  await page.evaluate(async () => { for (let y = scrollY; y < document.documentElement.scrollHeight; y += innerHeight * 0.8) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } }); await sleep(500);
  const shifts = await page.evaluate(() => window.__shifts);
  return { form, shift: +shifts.reduce((a, x) => a + x[1], 0).toFixed(4), shifts, paintedMs: painted, scrolledMs: from, sceneMs: liveAt, world: await world(page) };
});
async function cases() {
  const jobs = [
    ...["dark", "light"].flatMap((t) => [DAY, NIGHT].map((h) => () => weigh("desktop", t, h))), ...["dark", "light"].map((t) => () => weigh("desktop", t, NIGHT, { frame: 12, high: true })),
    ...["dark", "light"].map((t) => () => weigh("phone", t, NIGHT)), ...["phone", "tablet", "desktop"].map((f) => () => reading(f)),
  ], done = new Array(jobs.length).fill(null); let next = 0;
  // four windows at a time
  await Promise.all([0, 1, 2, 3].map(async (n) => { await sleep(n * 2000); while (next < jobs.length) { const i = next++; done[i] = await jobs[i]().catch((e) => ({ failed: String(e).split("\n")[0].slice(0, 200) })); } }));
  write("cases.json", { weights: done.slice(0, 8), reading: done.slice(8) });
}

// ---- pictures in the articles: their real sizes, and whether the text moves when
// they come late. They come from another host; here every one is held back until
// the reader is in the text below the first of them.
const HOST = "files.mitchelletzel.com";
async function pictures() {
  const list = await fetch(site + "/posts").then((r) => r.text()), paths = [...new Set([...list.matchAll(/href="(\/article\/[^"#?]+)"/g)].map((m) => m[1]))], done = [];
  for (const form of ["desktop", "phone"]) for (const p of paths) done.push(await inWindow(form, "light", {}, async (page) => {
    let hold = true; const waiting = [], go = (r) => (process.env.KIT_FAKE_PICTURES ? r.respond({ status: 200, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1000"><rect width="2000" height="1000" fill="#888"/></svg>' }) : r.continue()).catch(() => {});
    await page.setRequestInterception(true);
    page.on("request", (r) => { if (!r.url().startsWith(`https://${HOST}/`)) return r.continue().catch(() => {}); if (hold) waiting.push(r); else go(r); });
    await page.goto(site + p, { waitUntil: "domcontentloaded" }); await sleep(1000);
    const held = await page.evaluate((h) => { document.documentElement.style.scrollBehavior = "auto"; const all = [...document.querySelectorAll("main img")].filter((i) => i.src.includes(h)); for (const i of all) i.loading = "eager"; const text = all.find((i) => i.closest(".prose")) || all[0]; if (text) scrollTo(0, text.getBoundingClientRect().bottom + scrollY - innerHeight * 0.4); return all.length; }, HOST);
    await sleep(700); const before = await page.evaluate(() => window.__shifts.length); hold = false; for (const r of waiting.splice(0)) go(r);
    await page.waitForFunction((h) => [...document.querySelectorAll("main img")].filter((i) => i.src.includes(h)).every((i) => i.complete), { timeout: 40000, polling: 250 }, HOST).catch(() => {}); await sleep(700);
    const shifts = await page.evaluate(() => window.__shifts);
    // the files' own sizes: a picture with several versions reports one fitted to the page
    const images = await page.evaluate((h) => Promise.all([...document.querySelectorAll("main img")].filter((i) => i.src.includes(h)).map(async (i) => {
      const b = i.getBoundingClientRect(), own = new Image(); own.src = i.src; await Promise.race([own.decode().catch(() => {}), new Promise((r) => setTimeout(r, 15000))]);
      return { file: new URL(i.src).pathname, width: own.naturalWidth, height: own.naturalHeight, shownAs: [Math.round(b.width), Math.round(b.height)], in: i.closest(".slider__slide") ? "slider" : i.closest(".prose") ? `text${i.className ? ", " + i.className : ""}` : "head" };
    })), HOST);
    const late = shifts.slice(before);
    return { article: p, form, held, shift: +late.reduce((a, x) => a + x[1], 0).toFixed(4), wholeVisit: +shifts.reduce((a, x) => a + x[1], 0).toFixed(4), shifts, images };
  }).catch((e) => ({ article: p, form, failed: String(e).split("\n")[0].slice(0, 200) })));
  write("pictures.json", done);
}

// the heap by constructor: how many and their own size (not what they keep alive)
async function kinds(cdp) {
  let text = ""; const on = (e) => { text += e.chunk; };
  cdp.on("HeapProfiler.addHeapSnapshotChunk", on); await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false }); cdp.off("HeapProfiler.addHeapSnapshotChunk", on);
  const s = JSON.parse(text), f = s.snapshot.meta.node_fields, kinds = s.snapshot.meta.node_types[0], [T, N, S] = ["type", "name", "self_size"].map((k) => f.indexOf(k)), sum = new Map();
  for (let i = 0; i < s.nodes.length; i += f.length) { const t = kinds[s.nodes[i + T]], k = t === "object" || t === "native" ? s.strings[s.nodes[i + N]].slice(0, 60) : `(${t})`, v = sum.get(k) || [0, 0]; v[0]++; v[1] += s.nodes[i + S]; sum.set(k, v); }
  return sum;
}
const byKind = async (cdp) => { const sum = await kinds(cdp);
  return [...sum].sort((a, b) => b[1][1] - a[1][1]).slice(0, 15).map(([k, [n, b]]) => `${k}: ${n}, ${(b / 1e6).toFixed(2)} MB`);
};

// ---- ten visits home and away, with Chrome's back-button cache on (cleaned up only
// at the start and the end, and after every visit) and off
async function visits(cacheOn, n, everyVisit) {
  const profile = newProfile(), browser = await start(profile, cacheOn ? [] : ["--disable-features=BackForwardCache"]);
  try {
    const page = (await browser.pages())[0]; await softwareAsGpu(page); await page.bringToFront();
    await page.evaluateOnNewDocument(() => addEventListener("pageshow", (e) => { window.__restored = e.persisted; }));
    const cdp = await page.createCDPSession(); await cdp.send("Performance.enable");
    await page.goto(site + "/", { waitUntil: "load" }); await sleep(30000);
    const r = { cacheOn, cleanedEveryVisit: !!everyVisit, world: await world(page), start: await heap(cdp), each: [] };
    for (let i = 0; i < n; i++) {
      await page.goto(site + "/posts", { waitUntil: "load" }); await page.goto(site + "/", { waitUntil: "load" }); await sleep(3000);
      // A forced clean-up after every visit empties Chrome's cache of compiled
      // scripts as well, and every kept page then holds its own copy. So it is
      // measured both ways: only at the start and the end, and every time.
      r.each.push(everyVisit ? await heap(cdp) : { documents: await documents(cdp) });
    }
    await sleep(27000); r.end = await heap(cdp);
    if (cacheOn) r.heapByKind = await byKind(cdp).catch((e) => [String(e)]);
    // is the cache really on or off? Go away, press back, ask the page.
    await page.goto(site + "/posts", { waitUntil: "load" }); await page.evaluate(() => { setTimeout(() => history.back(), 0); }); await sleep(3000);
    r.restoredFromCache = await page.evaluate(() => (location.pathname === "/" ? !!window.__restored : null)).catch(() => null);
    return r;
  } finally { await browser.close().catch(() => {}); drop(profile); }
}
// ---- ten rounds to the foot and back at phone size, on three fresh loads. The
// start is read when the scene is live and nothing loads or moves any more; then
// after ten rounds, after 30 s of rest, after ten more and after twenty more: a leak keeps climbing,
// a store that fills up stops.
// The first load has no heap snapshot before its last reading, because taking one
// cleans up more than a visit does.
const scrolls = (n) => inWindow("phone", "light", { hour: NIGHT }, async (page, cdp) => {
  let last = Date.now(), requests = 0; cdp.on("Network.requestWillBeSent", () => { last = Date.now(); requests++; }); cdp.on("Network.loadingFinished", () => { last = Date.now(); });
  await cdp.send("Performance.enable"); await page.goto(site + "/", { waitUntil: "load" }); const loaded = Date.now(), since = () => +((Date.now() - loaded) / 1000).toFixed(1); await settled(page); const liveAt = since();
  const drawn = async () => (await world(page)).draws, quiet = async () => { const a = await drawn(); await sleep(5000); return { idleNetwork: +((Date.now() - last) / 1000).toFixed(1), drawsIn5s: (await drawn()) - a }; };
  await sleep(25000 - (Date.now() - loaded)); let q = await quiet(); while ((q.idleNetwork < 5 || q.drawsIn5s > 3) && since() < 75) q = await quiet();
  const w = await world(page), layers = await page.evaluate(() => { const d = document.documentElement.dataset; return Object.fromEntries(["worldDetail", "worldFine", "worldLand", "worldTreeCount", "worldHouses", "worldLamps", "worldMilkyway", "worldLakes", "worldWx"].map((k) => [k, d[k]])); });
  const r = { load: n, startSettled: w.state === "live" && q.idleNetwork >= 5 && q.drawsIn5s <= 3, liveAt, startAt: since(), ...q, world: w, layers, requestsBefore: requests }, by = {};
  const rounds = async () => { for (let i = 0; i < 10; i++) { await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight * 0.8) { scrollTo(0, y); await new Promise((f) => setTimeout(f, 60)); } scrollTo(0, 0); }); await sleep(200); } await sleep(5000); };
  const read = async (k, snap) => { r[k] = await heap(cdp); if (snap) by[k] = await kinds(cdp).catch(() => null); };
  await read("start", n > 1); await rounds(); r.requestsDuringRounds = requests - r.requestsBefore; await read("after10", n > 1); await sleep(30000); await read("rested"); await rounds(); await read("after20", true); await rounds(); await rounds(); await read("after40", true); r.worldAfter = await world(page);
  const top = (a, b) => (a && b ? [...new Set([...a.keys(), ...b.keys()])].map((k) => [k, ((b.get(k) || [0, 0])[1] - (a.get(k) || [0, 0])[1]) / 1e6]).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1])).slice(0, 12).map(([k, v]) => `${k}: ${v > 0 ? "+" : ""}${v.toFixed(2)} MB`) : undefined);
  r.growthByKind = { startTo10: top(by.start, by.after10), from10To20: top(by.after10, by.after20), from20To40: top(by.after20, by.after40) };
  r.heapByKind = by.after40 && [...by.after40].sort((a, b) => b[1][1] - a[1][1]).slice(0, 15).map(([k, [c, b]]) => `${k}: ${c}, ${(b / 1e6).toFixed(2)} MB`);
  return r;
});
async function phoneAll() {
  await phone();
  const all = await Promise.all([1, 2, 3].map(async (n) => { await sleep((n - 1) * 3000); return scrolls(n).catch((e) => ({ load: n, failed: String(e).split("\n")[0].slice(0, 200) })); }));
  write("phone-scrolls.json", all);
}
async function memory() {
  // three rounds: the margin is thin, so one reading doesn't settle it
  const n = rounds || 10, take = (...a) => visits(...a).catch((e) => ({ failed: String(e).split("\n")[0].slice(0, 200) })), all = { cacheOn: [], cleanedEveryVisit: [], cacheOff: [] };
  for (let i = 0; i < 3; i++) {
    await Promise.all([["cacheOn", true, n], ["cleanedEveryVisit", true, n, true], ...(i ? [] : [["cacheOff", false, n]])].map(async ([k, ...a]) => { all[k].push(await take(...a)); }));
    write("memory.json", { visits: n, ...all });
  }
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

const parts = { phone: phoneAll, cases, pictures, memory, visits: firstVisits, redraw };
if (!parts[part] || !/^http:\/\/127\.0\.0\.1:\d+$/.test(site || "") || !out) { console.error("usage: node extra.mjs phone|cases|pictures|memory|visits|redraw http://127.0.0.1:port folder"); process.exit(2); }
if (!chrome) { console.error("Chrome is not installed"); process.exit(3); }
await parts[part]().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
