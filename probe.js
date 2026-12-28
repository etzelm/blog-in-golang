// Paste into the Web Inspector console of blog-dev's home page (Mac, iPhone or iPad Safari).
// Runs 75 seconds: leave the device alone, it scrolls by itself. Changes nothing.
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), pick = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1) : null; };
  const hero = document.querySelector("[data-hero]"), w = hero && hero.__world, d = document.documentElement.dataset, nav = performance.getEntriesByType("navigation")[0] || {};
  const seen = { lcp: null, shift: null, slowest: null };
  const on = (type, f, o) => { try { if (!PerformanceObserver.supportedEntryTypes.includes(type)) return; new PerformanceObserver((l) => l.getEntries().forEach(f)).observe({ type, buffered: true, ...o }); } catch (e) { /* not in this browser */ } };
  on("largest-contentful-paint", (e) => { seen.lcp = Math.round(e.startTime); });
  on("layout-shift", (e) => { if (!e.hadRecentInput) seen.shift = +((seen.shift || 0) + e.value).toFixed(4); });
  on("event", (e) => { if (e.interactionId) seen.slowest = Math.max(seen.slowest || 0, Math.round(e.duration)); }, { durationThreshold: 16 });
  let gpu = "none"; try { const g = document.createElement("canvas").getContext("webgl2"), x = g.getExtension("WEBGL_debug_renderer_info"); gpu = g.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : g.RENDERER); } catch (e) { /* none */ }
  const state = () => ({ world: d.world, why: d.worldReason, tier: d.worldTier, tierWhy: d.worldTierReason, frameMs: d.worldFrameMs, draws: w ? w.draws : null });
  const frames = async (act) => { const f = []; let last = 0, go = true; const step = (t) => { if (last) f.push(t - last); last = t; if (go) requestAnimationFrame(step); }; requestAnimationFrame(step); const d0 = w ? w.draws : 0, t0 = performance.now(); await act(); go = false; const s = (performance.now() - t0) / 1000; return { frames: f.length, middleMs: pick(f, 0.5), p95Ms: pick(f, 0.95), worstMs: pick(f, 1), drawsPerSecond: w ? +((w.draws - d0) / s).toFixed(1) : null, sceneDraws: w ? w.draws - d0 : null, seconds: +s.toFixed(2), frameMs: f.map((x) => +x.toFixed(1)) }; };
  console.log("Measuring for 75 seconds. Please do not touch the page.");
  const y0 = scrollY; scrollTo(0, 0); await wait(2000);
  const out = { kit: 1, at: new Date().toISOString(), agent: navigator.userAgent, view: `${innerWidth}x${innerHeight}@${devicePixelRatio}`, touch: navigator.maxTouchPoints, canvas: (() => { const c = document.querySelector("canvas"); return c && c.width + "x" + c.height; })(), gpu, before: state(), loadMs: Math.round(nav.loadEventEnd || 0) };
  // at rest
  const a = w ? w.draws : 0; await wait(25000); out.restDrawsPerSecond = w ? +((w.draws - a) / 25).toFixed(2) : null;
  // down to the foot and back
  const foot = document.documentElement.scrollHeight - innerHeight, run = (ms, from, to) => new Promise((r) => { const t0 = performance.now(); const go = (t) => { const k = Math.min(1, Math.max(0, (t - t0) / ms)); scrollTo(0, from + (to - from) * k); k < 1 ? requestAnimationFrame(go) : r(); }; requestAnimationFrame(go); });
  out.scroll = await frames(async () => { await run(20000, 0, foot); await run(10000, foot, 0); });
  // a drag of the view, in explore mode, where there is one
  const btn = document.querySelector("[data-explore]");
  if (w && btn && d.world === "live") { btn.click(); await wait(1500); out.explore = await frames(async () => { const c = document.querySelector("canvas"), ev = (n, x) => c.dispatchEvent(new PointerEvent(n, { pointerId: 1, pointerType: "mouse", bubbles: true, clientX: x, clientY: innerHeight / 2 })); ev("pointerdown", 100); for (let i = 0; i < 240; i++) { ev("pointermove", 100 + 80 * Math.sin(i / 20)); await new Promise(requestAnimationFrame); } ev("pointerup", 100); }); btn.click(); await wait(1000); }
  const res = performance.getEntriesByType("resource"); out.kib = Math.round((res.reduce((s, e) => s + (e.transferSize || 0), 0) + (nav.transferSize || 0)) / 1024); out.requests = res.length;
  await wait(500); Object.assign(out, seen, { after: state() }); scrollTo(0, y0);
  const text = JSON.stringify(out); console.log("RESULT " + text); window.__probe = text; return "Done. Copy the RESULT line above.";
})();
