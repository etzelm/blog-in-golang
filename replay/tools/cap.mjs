// cap.mjs CASES.json BASEURL SNAPDIR OUT [shard/of] [only-ids]: draw every case.
import { launch, openPage, sleep } from "./cdp.mjs";
import { createRequire } from "node:module";
import fs from "node:fs";
const require = createRequire("/g/node/package.json");
const [, , casesF, BASE, SNAPS, OUT, shard = "0/1", only = ""] = process.argv;
const [sh, of] = shard.split("/").map(Number);
export const VIEWS = {
  phone: { w: 390, h: 664, dpr: 1.5, mobile: true }, phonetall: { w: 390, h: 844, dpr: 1.5, mobile: true }, phonesmall: { w: 375, h: 548, dpr: 1.5, mobile: true }, phoneland: { w: 844, h: 390, dpr: 1.5, mobile: true }, tablet: { w: 820, h: 1180, dpr: 1, mobile: true },
  short: { w: 1280, h: 665, dpr: 1 }, laptop: { w: 1440, h: 900, dpr: 1 }, desktop: { w: 1920, h: 1080, dpr: 1 }, wide: { w: 2560, h: 1080, dpr: 1 },
};
// runs in the page before anything else: the moment, the graphics card's name,
// a steady frame time, the visitor's settings, and the weather answer
function prelude(o) {
  if (window.__glance) return; window.__glance = 1;
  const D = Date, off = o.now - D.now();
  class X extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + off); } static now() { return D.now() + off; } }
  window.Date = X;
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!C) continue; if (o.noaniso) { const x = C.prototype.getExtension; C.prototype.getExtension = function (n) { return /anisotropic/.test(n) ? null : x.call(this, n); }; } const g = C.prototype.getParameter;
    C.prototype.getParameter = function (x) { const v = g.call(this, x); return typeof v === "string" && /swiftshader|llvmpipe|softpipe/i.test(v) ? "Some GPU" : v; };
  }
  Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get: () => 8 });
  if ("deviceMemory" in Navigator.prototype) Object.defineProperty(Navigator.prototype, "deviceMemory", { get: () => 8 });
  if (window.PerformanceObserver) { const PO = window.PerformanceObserver; Object.defineProperty(PO, "supportedEntryTypes", { get: () => [] }); }
  try { localStorage.setItem("terrain-frame-ms", String(o.frameMs)); if (o.theme) localStorage.setItem("theme", o.theme); if (o.quality) localStorage.setItem("terrain-quality", o.quality); if (o.medium && !sessionStorage.getItem("terrain-tier")) sessionStorage.setItem("terrain-tier", '{"tier":2,"reason":"probe"}'); } catch (e) {}
  const F = window.fetch;
  if (F) window.fetch = function (u, i) {
    const p = String(u && u.url || u);
    const wait = (ms) => new Promise((r, no) => { setTimeout(r, ms); if (i && i.signal) i.signal.addEventListener("abort", () => no(new DOMException("x", "AbortError"))); });
    if (p.includes("/api/weather")) return wait(o.wxDelay).then(() => o.snap ? new Response(o.snap, { status: 200, headers: { "content-type": "application/json" } }) : new Response("no", { status: 503 }));
    if (p.includes("/api/clouds")) return wait(o.wxDelay + 150).then(() => o.snap && o.grid ? new Response(Uint8Array.from(atob(o.grid), (c) => c.charCodeAt(0)), { status: 200, headers: { "content-type": "application/octet-stream" } }) : new Response(null, { status: o.snap ? 204 : 503 }));
    if (/\/public\/(terrain|js)/.test(p)) return wait(o.net).then(() => F.call(window, u, i));
    return F.call(window, u, i);
  };
}
// what the page says about itself, and every text with its box
function look() {
  const H = document.documentElement, d = { ...H.dataset }, W = innerWidth, V = innerHeight, r = (x) => Math.round(x * 10) / 10;
  const hero = document.querySelector("[data-hero]"), st = hero && hero.__world;
  const vis = (el) => { for (let e = el; e && e !== H; e = e.parentElement) { const c = getComputedStyle(e); if (c.display === "none" || c.visibility === "hidden" || +c.opacity < 0.2) return false; } return true; };
  const boxed = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const c = getComputedStyle(e); if ((c.backgroundColor !== "rgba(0, 0, 0, 0)" && c.backgroundColor !== "transparent") || parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== "none" && parseFloat(c.borderLeftWidth) > 0 || /hidden|clip/.test(c.overflowX)) return e; } return null; };
  const texts = [], bad = [];
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (!n.data.trim() || !n.parentElement || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(n.parentElement.tagName)) continue;
    const g = document.createRange(); g.selectNodeContents(n); const b = g.getBoundingClientRect();
    if (b.width < 2 || b.height < 2 || b.bottom < 0 || b.top > V) continue;
    const el = n.parentElement; if (el.closest(".countup-src, .sr-only, .skip-link") || !vis(el)) continue;
    const top = document.elementFromPoint(Math.min(W - 1, Math.max(0, b.left + b.width / 2)), Math.min(V - 1, Math.max(0, b.top + b.height / 2)));
    const c = getComputedStyle(el), cov = !!top && !el.contains(top) && !top.contains(el) && (c.pointerEvents !== "none" || !!top.closest(".site-header, .hero-text, main > .section, .btn, .route-strip, .site-footer"));
    if (el.closest(".visually-hidden, .search-label") || (c.clip !== "auto" && c.clip !== "")) continue;
    const t = n.data.trim().replace(/\s+/g, " ").slice(0, 60);
    texts.push({ t, ...(cov ? { cov } : {}), x: r(b.left), y: r(b.top), w: r(b.width), h: r(b.height), c: c.color, s: parseFloat(c.fontSize), k: el.className && String(el.className).slice(0, 30) || el.tagName });
    const q = boxed(el), Q = q && q.getBoundingClientRect();
    if (Q && (b.left < Q.left - 1 || b.right > Q.right + 1 || b.top < Q.top - 2 || b.bottom > Q.bottom + 2) && Q.width > 0) bad.push({ why: "outside its box", cov, t, box: String(q.className).slice(0, 40) || q.tagName, by: [r(Q.left - b.left), r(b.right - Q.right), r(Q.top - b.top), r(b.bottom - Q.bottom)] });
    if (b.right > W + 1 || b.left < -1) bad.push({ why: "off the screen sideways", cov, t, by: [r(-b.left), r(b.right - W)] });
  }
  const rect = (q) => [...document.querySelectorAll(q)].filter(vis).map((e) => { const b = e.getBoundingClientRect(); return { q: String(e.className).slice(0, 30), t: e.textContent.trim().replace(/\s+/g, " ").slice(0, 40), x: r(b.left), y: r(b.top), w: r(b.width), h: r(b.height) }; }).filter((b) => b.w > 0 && b.h > 0 && b.y < V && b.y + b.h > 0);
  const T = (q) => { const e = document.querySelector(q); return e && !e.hidden && vis(e) ? [...(e.children.length ? e.children : [e])].map((x) => x.textContent.trim()).join(" // ") : ""; };
  return { ds: d, hd: hero ? { sky: hero.dataset.worldWxSky, cloud: hero.dataset.worldWxCloud, precip: hero.dataset.worldWxPrecip, precipEcho: hero.dataset.worldWxEcho } : {}, wx: T("[data-world-wx-text]"), time: T("[data-world-time]"), hud: T("[data-world-hud]"), y: scrollY, sw: H.scrollWidth, W, V,
    panels: rect(".site-header, .hero-text, .hero-title, main > .section, .vista-caption, .world-ui .btn, .world-readouts > *, .world-hud, .tl-card, .site-footer"), labels: rect(".peak.is-near .peak-label, .wp.is-on .wp-label"), texts, bad,
    st: st ? { tier: st.tier, dpr: st.dpr, sun: st.sky && st.sky.sun.alt, moon: st.sky && st.sky.moon && st.sky.moon.alt, cover: st.wx && st.wx.cover, baseKm: st.wx && st.wx.baseKm, draws: st.draws, smokeK: st.smokeK, feed: st.feed && st.feed.state() } : null };
}
const STOPS = () => { const out = [{ n: "top", y: 0 }], V = innerHeight; let k = 0;
  document.querySelectorAll(".vista, main > .section, [data-waypoint]").forEach((e) => { const b = e.getBoundingClientRect(), top = b.top + scrollY, v = e.classList.contains("vista");
    const n = v ? "gap-" + (++k) : e.id; if (n === "experience") return; out.push({ n, y: Math.max(0, Math.round(v ? top + b.height / 2 - V / 2 : top - V * 0.16)) }); });
  out.push({ n: "end", y: document.documentElement.scrollHeight }); return out; };
// the opening: ten frames a second for 2.5 s, then four, then one, to ten
// seconds; a case marked dense draws all hundred
const OPEN = []; for (let t = 100; t <= 10000; t += t < 2500 ? 100 : t < 5000 ? 250 : 1000) OPEN.push(t);
const DENSE = Array.from({ length: 100 }, (_, i) => (i + 1) * 100);
const QUICK = process.env.QUICK ? process.env.QUICK.split(",") : null; // only these stops, a short opening
const openTimes = (c) => process.env.TIMES ? process.env.TIMES.split(',').map(Number) : QUICK ? [500, 1500, 1700, 1900, 2100, 2300, 2500, 2700, 2900, 3500, 4000, 5000, 6000, 7000, 10000] : c.dense ? DENSE : c.data === "late" ? [...new Set([...OPEN.filter((t) => t <= 2500 || t > 6600), ...Array.from({ length: 9 }, (_, i) => 5000 + i * 200)])].sort((a, b) => a - b) : OPEN;
async function run(c, engines) {
  const dir = `${OUT}/${c.id}`; fs.mkdirSync(dir, { recursive: true });
  const v = VIEWS[c.view], still = c.quality === "still";
  const snapF = `${SNAPS}/${c.hour}${c.data === "nosat" ? ".nosat" : c.data === "oldobs" ? ".oldobs" : ""}.json`;
  const snap = fs.readFileSync(snapF, "utf8");
  // the cloud grid of the same hour; none without the satellite, and made without the airports when their reports are old
  const gridF = `${process.env.GRIDS || "/g/grids"}/${c.hour}${c.data === "oldobs" ? ".oldobs" : ""}.bin`;
  const grid = c.data !== "nosat" && fs.existsSync(gridF) ? fs.readFileSync(gridF).toString("base64") : null;
  const o = { now: Date.parse(JSON.parse(snap).now) + 20000, frameMs: 4, noaniso: !!process.env.NOANISO, medium: c.quality === "medium", theme: c.theme === "system" ? null : c.theme, quality: c.quality === "low" ? "low" : null, wxDelay: c.data === "late" ? 4200 : 250, net: c.net === "slow" ? 900 : 80, snap: c.data === "missing" ? null : snap, grid };
  const src = `(${prelude})(${JSON.stringify(o)})`;
  const recs = [], T0 = Date.now(); let P;
  const save = (n, buf, meta) => { if (buf) fs.writeFileSync(`${dir}/${n}.jpg`, buf); recs.push({ n, ...meta }); };
  if (c.browser === "chromium") {
    const p = await openPage(engines.cdp, { ...v, scheme: c.theme === "system" ? "light" : "dark", reduced: still }); P = p;
    await p.init(src); await p.start(BASE + "/");
    let at = 0;
    for (const t of openTimes(c)) { const b = await p.step(t - at, { format: "jpeg", quality: 82 }); at = t; save("t" + String(t).padStart(5, "0"), b, { t, ...(await p.eval(look)) }); }
    const stops = (await p.eval(STOPS)).filter((s) => !QUICK || QUICK.includes(s.n));
    for (const [i, s] of stops.entries()) {
      await p.eval((y) => { document.documentElement.style.scrollBehavior = "auto"; scrollTo(0, y); }, s.y);
      for (const ms of [60, 100, 800]) await p.step(ms);
      let b = await p.step(300, { format: "jpeg", quality: 82 });
      save("s" + String(i).padStart(2, "0") + "-" + s.n, b, { stop: s.n, ...(await p.eval(look)) });
    }
    fs.writeFileSync(dir + "/log.txt", p.logs.join("\n")); await p.close();
  } else {
    const br = await engines.pw(c.browser);
    const ctx = await br.newContext({ viewport: { width: v.w, height: v.h }, deviceScaleFactor: c.browser === "webkit" ? v.dpr : 1, ...(c.browser === "webkit" && v.mobile ? { isMobile: true, hasTouch: true } : {}), colorScheme: c.theme === "system" ? "light" : "dark", reducedMotion: still ? "reduce" : "no-preference" });
    const logs = [];
    await ctx.route((u) => u.hostname !== "127.0.0.1" && /^https?:$/.test(u.protocol), (r) => r.request().resourceType() === "image" ? r.fulfill({ contentType: "image/jpeg", path: "/tools/ph.jpg" }) : r.fulfill({ status: 204, body: "" }));
    const p = await ctx.newPage(); p.on("pageerror", (e) => logs.push("pageerror " + e.message.slice(0, 300)));
    await p.clock.install({ time: o.now }); await p.clock.pauseAt(o.now + 2000);
    await ctx.addInitScript({ content: src });
    p.goto(BASE + "/", { waitUntil: "commit" }).catch(() => {});
    await sleep(700);
    let at = 0;
    // fake timers: each step lets every due timer and frame callback run once
    const adv = async (ms) => { for (let left = ms; left > 0; left -= 250) { await p.clock.fastForward(Math.min(250, left)); await sleep(20); } };
    const times = openTimes(c).filter((t) => t <= 1500 ? t % 200 === 100 : t % 500 === 0);
    for (const t of times) { await adv(t - at); at = t; await sleep(t < 2500 ? 120 : 60); const b = await p.screenshot({ type: "jpeg", quality: 82, timeout: 90000 }); save("t" + String(t).padStart(5, "0"), b, { t, ...(await p.evaluate(look)) }); }
    const stops = (await p.evaluate(STOPS)).filter((s) => !QUICK || QUICK.includes(s.n));
    for (const [i, s] of stops.entries()) {
      await p.evaluate((y) => { document.documentElement.style.scrollBehavior = "auto"; scrollTo(0, y); }, s.y);
      await sleep(200); await adv(300); await sleep(700); await adv(500);
      // these two browsers run the text's fade on the real clock: wait until what is in view has come up
      await p.waitForFunction(() => ![...document.querySelectorAll('.reveal')].some((e) => { const b = e.getBoundingClientRect(); return b.top < innerHeight * 0.85 && b.bottom > 60 && +getComputedStyle(e).opacity < 0.99; }), null, { timeout: 6000, polling: 100 }).catch(() => {}); await sleep(100);
      const b = await p.screenshot({ type: "jpeg", quality: 82, timeout: 90000 });
      save("s" + String(i).padStart(2, "0") + "-" + s.n, b, { stop: s.n, ...(await p.evaluate(look)) });
    }
    fs.writeFileSync(dir + "/log.txt", logs.join("\n")); await ctx.close();
  }
  fs.writeFileSync(dir + "/done.json", JSON.stringify({ case: c, sec: (Date.now() - T0) / 1000, recs }));
  const last = recs.filter((r) => r.t).at(-1);
  return `${((Date.now() - T0) / 1000) | 0}s ${last.ds.world} ${last.ds.worldReason} tier ${last.ds.worldTier} wx ${last.ds.worldWx}`;
}
const cases = JSON.parse(fs.readFileSync(casesF, "utf8")).filter((c, i) => (only ? only.split(",").includes(c.id) : true));
let cdp = null; const pws = {};
const engines = { get cdp() { return cdp; }, pw: async (n) => { const pw = require("playwright"); return (pws[n] ||= await pw[n].launch(n === "firefox" ? { firefoxUserPrefs: { "webgl.force-enabled": true } } : {})); } };
if (sh % 2) cases.reverse(); // two ends of one queue
for (const c of cases) {
  try { fs.mkdirSync(`${OUT}/${c.id}`); } catch (e) { continue; } // somebody has it
  for (let k = 0; k < 2; k++) {
    try {
      if (c.browser === "chromium" && !cdp) cdp = await launch(["--use-angle=" + (process.env.ANGLE || "gl-egl")]);
      console.log(c.id, await run(c, engines)); break;
    } catch (e) { console.log(c.id, "FAILED", e.message.slice(0, 200)); if (cdp) { cdp.close(); cdp = null; } for (const n in pws) { await pws[n].close().catch(() => {}); delete pws[n]; } }
  }
}
process.exit(0);
