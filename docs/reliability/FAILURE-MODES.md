# Failure modes (MECE by layer)

Six layers, each failure in exactly one: 1 Client, 2 Edge, 3 Origin process,
4 Data dependencies, 5 Host and deploy, 6 Observe and respond. This file holds
the sections written on branch `feat/terrain-weather` (round 5, manager A):
layer 1 and the weather half of layer 4. The other sections come from branch
`feat/reliability` (manager B); main merges them.

Invariant for every layer 1 row: the résumé text is readable, the page
scrolls and responds within a bounded time, and the hero shows either the
live scene or its static still (never blank).

Proof column: a test name (file and test), a chaos-script scenario
(`chaos:<name>`, see `blog/src/upstream/CHAOS.md`), or "accepted risk" with the
reason. `e2e` tests in `web/e2e/faults.spec.js` carry the `@faults` tag and run
on the chromium-desktop project in CI; unit tests run in vitest (`web/test`) or
`go test`.

## Layer 1: Client (browser, GPU, network of the visitor)

| Layer | Failure | Detection | Visitor impact | Mitigation | Recovery | Proof |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | L1-01 JavaScript disabled | none needed (no script runs) | full résumé text, stills in the hero and the vistas, no scene controls | every page is server-rendered HTML; the scroll reveal is armed only by site.js | n/a | e2e `world.spec.js` "JavaScript disabled > every section's text is present and the vistas show stills" |
| 1 | L1-02 site.js or fx.js fails to load (404, 5xx, blocked) | `<html>` has no `reveal-armed`, no `data-world` | the complete page without enhancements | both modules optional; reveal armed only after its observer exists | next page load | e2e `faults.spec.js` "site.js answering 404", "fx.js answering 404" |
| 1 | L1-03 world.js fails to load or does not parse | `import()` rejects; `<html data-world="static" data-world-reason="error">` | the still in the hero | `fx.initTerrain` catch; the canvas stays transparent until the first frame | next page load | e2e "world.js failing to load", "world.js with a syntax error"; unit `faults-init.test.js` "initTerrain failure before the world is live" |
| 1 | L1-04 an exception in one init step (site.js, fx.js) | `<html data-init-error="<step> ...">` | every other feature works; text never hidden | `guard()` around each step; reveal armed last | next page load | unit `faults-init.test.js` "guard", "every step still runs when matchMedia and IntersectionObserver throw", "arms the reveal only after the observer watches every item"; e2e "an exception in an init step" |
| 1 | L1-05 an exception inside `world.start` before the scene is live | `start()` rejects; `data-world-reason="error"` | the still | fx catch; nothing visible changes before the first frame | next page load | unit `faults-init.test.js` "start throws", "start rejects (bad asset)" |
| 1 | L1-06 an exception in an animation frame after the scene is live | `tick` catch; `data-world-reason="error"` | the still fades back in; the page is unaffected | `tick` wraps the frame; `stop()` survives a dispose on a lost context | next page load | unit `world-faults.test.js` "a frame that throws" (2 tests) |
| 1 | L1-07 WebGL absent, WebGL2 missing, or `getContext` returns null | `caps.decide`; `data-world-reason="no-webgl"` / `"no-webgl2"` | the still | static path | n/a | e2e `world.spec.js` "WebGL switched off"; unit `view.test.js` decide |
| 1 | L1-08 context creation throws (GPU process crashed) | probe fails; `data-world="static"` | the still | static path | next page load | e2e `faults.spec.js` "getContext throwing" |
| 1 | L1-09 software rasteriser (SwiftShader, llvmpipe) | renderer string; `data-world-reason="software-gl"` | the still | static path | n/a | unit `world.test.js` "leaves software rasterisers to the stills"; tier table profiles b, h |
| 1 | L1-10 shader compile or link failure | `check()` throws "link:"; start rejects | the still | static path | next page load | unit `gl.test.js` "throws with the logs when linking fails"; e2e `faults.spec.js` "shader link failure" |
| 1 | L1-11 weather programs fail to compile (lazy, after live) | `applyWx` catch; `data-world-wx="error"` | live scene with clear sky, readout hidden | weather off for the page view | next page load | unit `world-wx-faults.test.js` |
| 1 | L1-12 GPU out of memory on a texture or buffer upload | `renderer.oom()` reads the GL error queue after each upload; `data-world-reason="gpu-oom"` | the still | stop and free all GPU objects | next page load | unit `world-faults.test.js` "GPU out of memory" (3 tests); e2e "GPU out of memory on upload" |
| 1 | L1-13 context lost mid-session (GPU reset, memory pressure drops the canvas), then restored | `webglcontextlost`; `data-world-reason="context-lost"` | the still fades back in | `stop()` releases listeners and GPU objects | next page load; in-page restore is not attempted (accepted: `start()` is not re-entrant and a lost GPU on this device is a reason to stay on the still) | e2e "context lost mid-session and restored"; unit `world.test.js` "stops on a lost context and on pagehide" |
| 1 | L1-14 terrain grid answers 4xx or 5xx | `get()` rejects on `ok === false` | the still | static path | next page load | unit `world-faults.test.js` "asset HTTP errors"; e2e "the wide grid answering 500", "... 404" |
| 1 | L1-15 terrain grid truncated, corrupt, or an HTML error page with 200 | `decode()` rejects it (typed error) | the still | strict header and length checks in the binary readers | next page load | unit `readers-fuzz.test.js`; e2e "the wide grid answering truncated", "corrupt", "an HTML error page" |
| 1 | L1-16 terrain asset hangs | `AbortSignal.timeout(30 s)` | the still meanwhile; the page is usable throughout | timeout | next page load | unit "asks every asset with a timeout signal"; e2e "a terrain grid that never answers" |
| 1 | L1-17 peaks.json malformed or missing | JSON or HTTP rejection | the still | static path | next page load | e2e "peaks.json malformed"; unit "peaks.json answering 404" |
| 1 | L1-18 optional layers fail after live (core grid, star catalogue, detail maps, fine mesh) | per-layer catch | live scene without that layer (no stars, coarser terrain) | each layer optional | next page load | unit `world-faults.test.js` "the core grid answering 404 after the world is live", `world.test.js` "survives a rejected fetch and an empty body", `world-stars.test.js` "shows no stars, and no random ones, when the catalogue fails to load or decode"; e2e "the core grid and the star catalogue answering 404 after live" |
| 1 | L1-19 stills, fonts or the stylesheet fail | browser | text readable unstyled or in the fallback font | `font-display: swap`; HTML carries all text | next page load | e2e "hero stills, fonts and the stylesheet answering 404" |
| 1 | L1-20 /api/weather slow or hanging | 10 s abort (`WX_TIMEOUT_MS`) | clear sky with the real sun, readout hidden (or the last good copy) | timeout; last good copy kept until 15 min old | next refresh (5 min) | unit `world-wx-faults.test.js` |
| 1 | L1-21 /api/weather 5xx | fetch rejects | as L1-20 | as L1-20 | next refresh | e2e "500: clear sky, no readout, no error"; unit `world-wx-faults.test.js` |
| 1 | L1-22 /api/weather malformed JSON | `json()` rejects | as L1-20 | as L1-20 | next refresh | e2e "malformed JSON" |
| 1 | L1-23 /api/weather schema drift or a future version | `validSnapshot` returns null or drops the bad field; `applyWx` catch | clear sky, or that piece of weather not drawn | strict client validation; unknown fields ignored | next refresh | e2e "schema drift", "a future schema version"; unit `wx-validate.test.js` |
| 1 | L1-24 /api/weather stale (server time well past the data) | ages from the server's `now`; older than 15 min = unavailable | clear sky, readout hidden | staleness never shown as current | next refresh | e2e "a stale copy (server time two days after the data)"; unit `wx-validate.test.js` |
| 1 | L1-25 clock skew between the device and the server | ages from the server's `now`; refresh timing from `performance.now()` | fresh data shown whatever the device clock says | no wall-clock comparison | n/a | e2e "client clock ahead by 3 h", "client clock behind by 3 h"; unit `wx-validate.test.js` |
| 1 | L1-26 offline mid-session, back online | fetch rejects; `online` event | no error; last copy or clear sky | refetch on `online` after a failure | immediate on reconnect | e2e "offline mid-session and back online" |
| 1 | L1-27 tab hidden and restored | `visibilitychange` | no frames and no weather requests while hidden | loop and weather paused | on show | unit `world.test.js` "pauses while hidden, resumes when visible, and redraws on resize"; e2e `anim.spec.js` "pause stops the loop, is remembered, and a hidden tab stops it too" |
| 1 | L1-28 back/forward cache | `pagehide` with `persisted` | paused, then carries on when shown | pause instead of teardown | on `pageshow` | unit `world.test.js` "pauses in the back/forward cache and carries on when shown again"; e2e: accepted (headless automation disables the cache) |
| 1 | L1-29 storage unavailable (private mode, `localStorage` throws) | try/catch around every storage access | everything works; choices (theme, quality, pause) are not remembered | guarded storage | n/a | e2e "localStorage throwing (private mode)"; unit `tiers.test.js` "storage that throws is tolerated both ways", `site.test.js` "setTheme works with no toggle and tolerates blocked storage" |
| 1 | L1-30 prefers-reduced-motion | `caps.decide` reduced-motion | the stills | static path | n/a | e2e `world.spec.js` "reduced motion" |
| 1 | L1-31 Save-Data | `caps.decide` save-data | the stills; no terrain bytes | static path | n/a | e2e "Save-Data: static (save-data), no terrain grid requested" |
| 1 | L1-32 forced colours (Windows contrast themes) | `caps.decide` forced-colors | system colours, no pictures behind text | static path; CSS hides stills and canvas | n/a | e2e "forced colours"; unit `caps-faults.test.js` |
| 1 | L1-33 prefers-contrast: more | `caps.decide` more-contrast | the stills | static path | n/a | e2e "more contrast"; unit `caps-faults.test.js` |
| 1 | L1-34 very small viewports and zoom at 200% and 400% (WCAG 1.4.10 reflow) | layout | no sideways scroll, all text reachable | fluid layout | n/a | e2e "320x256" (1280 at 400%), "640x512" (200%), "280x653"; `layout.spec.js` |
| 1 | L1-35 very large viewport (4K, DPR 2) | canvas size cap | live at a capped pixel count, or a lower tier | canvas capped at 4K pixels; tiers by measured cost per megapixel | n/a | e2e "3840x2160"; unit `world.test.js` "keeps the canvas within 4K pixels on big high-density screens"; tier table profile f |
| 1 | L1-36 slow main thread (slow CPU, 4x and 6x throttle) | long-task watcher: more than 250 ms blocked in 10 s drops one tier; below tier 1 the still (`long-tasks`) | a lower tier or the still; the page keeps scrolling | `longTaskStep`; the tier is kept for the session | next session probes again | unit `world-faults.test.js` "long tasks (slow CPU)" (3), "longTaskStep" (5); e2e "6x CPU throttle"; tier table profiles c, d, i, j |
| 1 | L1-37 slow GPU | probe (GPU-synced median) and the rolling frame monitor | a lower tier or the still | `tierFromProbe`, `adapt` | next session | unit `world.test.js` "stops when the first frames are slow"; tier table |
| 1 | L1-38 low memory or few cores reported | `caps.decide`, `initialTier` hints | the still or tier 1 | hints only lower the start | n/a | unit `view.test.js` decide; tier table profiles g, g2 |
| 1 | L1-39 a client fault in production goes unseen | none: no client telemetry (CSP `connect-src 'self'`, no RUM) | n/a | the degraded states above are designed to need no response | n/a | accepted risk: a same-origin error beacon is a layer 6 decision (manager B) |

## Layer 4: Data dependencies, weather (NWS, MRMS, on-disk weather cache)

<!-- L4W-TABLE -->
