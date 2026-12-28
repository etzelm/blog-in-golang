// Runs inside the home page, added by the kit's local proxy. It counts the scene's
// redraws once a second from the start, waits until the scene is up and 28 s
// have passed, runs probe.js unchanged, and posts both back to the proxy.
(() => {
  const cfg = __CFG__;
  const d = document.documentElement.dataset, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const world = () => { const h = document.querySelector("[data-hero]"); return h && h.__world; };
  const T = { samples: [], events: {}, hiddenAt: [], pointerSame: 0, pointerMoved: 0 };
  const count = (n) => { T.events[n] = (T.events[n] || 0) + 1; };
  for (const n of ["resize", "focus", "blur", "pointermove", "pointerdown", "scroll", "wheel", "keydown"])
    addEventListener(n, (e) => { if ((n !== "focus" && n !== "blur") || e.target === window) count(n); }, { passive: true });
  // a resting mouse can still send moves: same place as before, or a real move
  let px = null; addEventListener("pointermove", (e) => { if (!e.isTrusted) return; const at = e.clientX + "," + e.clientY; if (at === px) T.pointerSame++; else T.pointerMoved++; px = at; }, { passive: true });
  document.addEventListener("visibilitychange", () => { if (document.hidden) T.hiddenAt.push(Math.round(performance.now())); });
  try { new ResizeObserver(() => count("bodySize")).observe(document.body); } catch (e) { /* not here */ }
  let lcp = null; try { new PerformanceObserver((l) => l.getEntries().forEach((e) => { lcp = Math.round(e.startTime); })).observe({ type: "largest-contentful-paint", buffered: true }); } catch (e) { /* not here */ }
  const sample = () => { const w = world(); T.samples.push([Math.round(performance.now()), w ? w.draws : null, document.hidden ? 0 : 1, document.hasFocus() ? 1 : 0, d.worldAnim || "", T.pointerMoved, T.pointerSame]); };
  sample();
  setInterval(sample, 1000);
  const settled = () => { const w = world(); return d.world === "static" || (d.world === "live" && w && w.probe.length >= 10); };
  (async () => {
    while (!settled() && performance.now() < 60000) await wait(250);
    T.settledMs = settled() ? Math.round(performance.now()) : null;
    let result = null, error = null;
    if (cfg.probe) {
      await wait(Math.max(0, 28000 - performance.now()));
      T.lcpMs = lcp; // before the probe scrolls: what it uncovers would count too
      T.probeAt = Math.round(performance.now());
      try { await __PROBE__; result = JSON.parse(window.__probe); } catch (e) { error = String(e); }
    } else await wait(Math.max(0, 61000 - performance.now()));
    sample();
    const nav = performance.getEntriesByType("navigation")[0] || {}, state = { world: d.world, why: d.worldReason, tier: d.worldTier, tierWhy: d.worldTierReason };
    const paint = performance.getEntriesByName("first-contentful-paint")[0];
    try { await fetch("/__kit/" + cfg.token, { method: "POST", body: JSON.stringify({ label: new URLSearchParams(location.search).get("kit"), agent: navigator.userAgent, result, error, timeline: T, state, loadMs: Math.round(nav.loadEventEnd || 0), fcpMs: paint ? Math.round(paint.startTime) : null, scrollY }) }); } catch (e) { /* the kit has stopped */ }
    // a tab with no history may close itself; if it may not, it says it is done
    window.close();
    await wait(1500);
    location.replace("about:blank");
  })();
})();
