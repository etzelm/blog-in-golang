# Failure modes

Every way mitchelletzel.com can fail that we know of, sorted into six layers.
Each row says how the failure is noticed, what the visitor sees, what limits the
damage, how it recovers, and what proves it (a test, a drill, a file reference,
an accepted risk, or a gap with a proposal). Companion documents: `SLO.md`
(targets and alerts), `runbooks/` (what to do), `CHAOS.md` (drill results),
`GAME-DAY.md` (drills that need the dev environment), `PRODUCTION-READINESS.md`
(the review checklist).

## The frame

A visit travels from the visitor's browser through DNS and the CDN to one of
the origins (a container on the Studio or on a GCP VM), into the Go server, out
to its data, and back. Around that path sit two activities: shipping new
versions and noticing problems. The six layers below split that whole into
parts that do not overlap, so each failure has exactly one home.

**1. Client.** Everything on the visitor's side of the edge: the browser and
device (CPU, GPU, WebGL, memory), the JavaScript and CSS the page runs, the
browser cache, the visitor's own network and DNS resolver, and third-party
resources the browser loads by itself (web fonts, the Google sign-in script).
The layer ends where a request reaches our DNS records or the CDN.

**2. Edge.** What we operate between the visitor and an origin: DNS records and
the domain registration, the CloudFront distributions (behaviours, cache
lifetime, invalidation, error caching, the files CDN in front of S3), and every
TLS certificate on the path, both the edge certificate (ACM) and the origin
certificate that certmagic obtains on the GCP VM. The layer ends at the origin's
listening socket.

**3. Origin process.** The Go server and everything shipped inside its image
that it loads at start: routing, middleware, the page cache, templates, static
files, request limits and timeouts, its lifecycle (start-up checks, signals,
shutdown), its own use of goroutines, memory and file descriptors, and what it
writes into logs and metrics. The layer ends where the process calls out for
data (layer 4) and where the container and host begin (layer 5).

**4. Data dependencies.** Data the process reads or writes while serving
requests and that can fail or change independently of the code. Half a: the
DynamoDB tables (articles, listings, contact, auth), S3 uploads, and data files
on disk read per request (`blog/data/resume.json`, the terrain data). Half b:
the weather sources (NWS, MRMS) and the weather disk cache. The layer ends at
the data; how the process copes with a failure is that row's mitigation.

**5. Host and deploy.** How the artifact is built, shipped and run: the CI
workflows and the self-hosted runner, images and the registry, the deploy
steps, rollback, the release process (weekly develop to master sync,
Dependabot merges), secrets distribution, the accounts and platforms we deploy
to (GitHub, the AWS account, the GCP project), the container runtime, and the
hosts' resources (CPU, memory limits, disk, clock, power, network).

**6. Observe and respond.** Everything that turns failures into action: metric
scraping and log shipping from the process outward, Prometheus, Grafana and
Loki, SLOs and alert rules, notification routing, runbooks, drills, and the one
person who responds.

### Classification rules

1. A failure belongs to the layer where its cause is, not where it is detected
   or where the visitor feels it. A DynamoDB outage that empties `/posts` is a
   layer 4 row; the page cache that hides it is its mitigation.
2. One row per failure. When another layer limits the damage, that goes in the
   row's Mitigation column, never as a second row.
3. Resources: if the process exhausts a resource by itself (a leak, unbounded
   cache keys) the row is in layer 3; if the host imposes a limit or takes the
   resource away (a memory limit, another workload, a full disk) it is in
   layer 5.
4. Files: a file shipped in the image and loaded once at start (templates,
   static assets) is layer 3; a data file read while serving requests is layer
   4; any file missing because the build was wrong is the "bad image deployed"
   row in layer 5.
5. Certificates on any hop are layer 2. The disk volume that stores the origin
   certificate is layer 5.
6. A telemetry client that runs inside a request (the Loki log hook) is layer
   6: the cause of its failure is the telemetry pipeline.

Why this is exhaustive: walking a single visit touches layers 1, 2, 5 (the
host's network and container), 3 and 4 in that order and nothing else; the
code reaches production only through layer 5; and a failure that nobody notices
is a layer 6 failure. A new component gets a layer by asking where its failures
would be caused.

### Cross-cutting concerns

Security, cost and capacity are properties of rows, not layers. Each such row
sits in its cause's layer and carries a tag in the Failure column: **[sec]**,
**[cost]** or **[cap]**. `PRODUCTION-READINESS.md` has one section per concern
that lists the tagged rows, so nothing is counted twice and nothing is dropped.

### Proof column

- A test name with its file runs in CI (`go test ./...` in `blog/`, no network,
  no AWS).
- `CHAOS.md (x)` is a local drill against the real binary, run once for this
  review.
- `accepted risk` means we know and chose not to act; the reason is in the row.
- `gap: Pn` or `gap: En` points to a proposal in `PRODUCTION-READINESS.md`.

## Layer 1: Client

Scope: the visitor's browser, GPU and network.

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
| 1 | L1-40 planet positions drift (scene date outside 1800 to 2050, the range of JPL Table 1) | none at run time; unit `planets.test.js` checks 2020 to 2040 against JPL Horizons | after 2050 the planets slowly move off their real places (Saturn first); before that, at most 0.12 degrees off | computed locally from published elements, no network; a planet is drawn only with the stars (same pass, limit and tier), so no catalogue means no planets | replace the elements with Table 2 before 2050 | unit `planets.test.js` "74 dates 2020 to 2040", "places every planet in the sky over Bend"; e2e `planets.spec.js` |
| 1 | L1-41 water asset (water.bin) answers 4xx or 5xx, is truncated or corrupt, or hangs | `get()` rejects (HTTP error, 30 s timeout) or `decodeWater` throws a FormatError (magic, version, lengths, counts, indices) | live scene without lakes and rivers; no `data-world-lakes` | layer optional, strict reader, asked for once | next page load | unit `water.test.js` "rejects anything that is not a whole, consistent WTR1 file", `world-water.test.js` "shows no water, and stays live, when the asset fails, is corrupt or arrives late"; e2e `water.spec.js` "a water asset answering 404" |
| 1 | L1-42 GPU out of memory on the water upload | `renderer.oom()` after the upload; `data-world-reason="gpu-oom"` | the still | as L1-12 | next page load | unit `world-water.test.js` "ends in the still when the GPU runs out of memory on the water upload" |
| 1 | L1-43 water drawn at the wrong height (a lake hidden under the terrain or spilling over its shore) | none at run time; the build logs each lake's height, rule and fill | a small lake can sit under a coarse mesh (seen as no lake), never above the shore | heights from our own hydro-flattened grid, not NHD; flat water pulled forward by a polygon offset instead of lifted | rebuild the asset (`go run ./dev/cmd/water -src`) | Go `water_test.go` "TestLakeHeight", "TestBuildWater"; unit `water.test.js` checks three heights against NHD's recorded ones |
| 1 | L1-44 snapshot snow field missing, malformed, too old or from the future | `snow.validSnow` drops it; `data-world-snow-cover="line"` | the fixed snow line at 2.25 km, no snow line in the readout | strict checks of size, place, cells and age (model day 80 h, station fit 6 h) | next refresh | unit `snow.test.js` "validSnow", `world-snow.test.js` "keeps the fixed line and says nothing about snow" |
| 1 | L1-45 snapshot smoke field missing, malformed, or too old | `smoke.validSmoke` drops it; `data-world-smoke="missing"` | clear sky, nothing said about smoke | strict checks of density names, coverage and age (12 h) | next refresh | unit `smoke.test.js` "validSmoke", `world-smoke.test.js` "stays clear and says nothing" |
| 1 | L1-46 land cover asset (landcover.bin) answers 4xx or 5xx, is truncated or corrupt, or hangs | `get()` rejects (HTTP error, 30 s timeout) or `decodeLandCover` throws a FormatError (magic, header, lengths, class ids) | live scene with the old height-band colours; no `data-world-land` | layer optional, strict reader, asked for once | next page load | unit `landcover.test.js` "rejects anything that is not a whole, consistent LCV1 file", `world-land.test.js` "stays live without it when the asset fails, is corrupt or arrives late"; e2e `landcover.spec.js` "a land cover asset answering 404" |
| 1 | L1-47 GPU out of memory on the land cover upload | `renderer.oom()` after the upload; `data-world-reason="gpu-oom"` | the still | as L1-12; the lowest tier uploads the 250 m layer only | next page load | unit `world-land.test.js` "ends in the still when the GPU runs out of memory on the upload" |
| 1 | L1-48 ground colour is out of date or wrong for a place (burn, logging, new building, a misclassed pixel) | none at run time | a patch of ground has the colour of another class | one dated public source per build, named in NOTICE; known places are asserted | rebuild the asset from a newer release (`go run ./dev/cmd/landcover`) | Go `landcover_test.go` "TestClassify", "TestBuildLandCover"; unit `landcover.test.js` checks eight known places |
| 1 | L1-49 night-lights asset (lights.bin) answers 4xx or 5xx, is truncated or corrupt, or hangs | `get()` rejects (HTTP error, 30 s timeout) or `decodeLamps` throws a FormatError (magic, version, header, length) | live scene without town lights and sky glow; no `data-world-lamps` | layer optional, strict reader, asked for once and only when the lamps are on | next page load | unit `lights.test.js` "refuses a bad file", "stays live without lights when the asset fails, is corrupt or arrives late"; e2e `lights.spec.js` "a lights asset answering 404" |
| 1 | L1-50 GPU out of memory on the town-light points | `renderer.oom()` after the upload; `data-world-reason="gpu-oom"` | the still | as L1-12; tier 1 draws at most 8 points a cell | next page load | unit `lights.test.js` "ends in the still when the GPU runs out of memory on the upload" |
| 1 | L1-51 town lights out of date or in the wrong place (new building since the composites, or a fire or snow in one of them) | none at run time; the build logs cells and calibration | towns as of October 2022 to 2024; a lamp is placed at random inside its 460 m by 330 m cell | per pixel median of three Octobers drops a one-off; radiance under the floor is stored as dark | rebuild the asset (`go run ./dev/cmd/lights -fetch`, then `-src`) | Go `lights_test.go` "TestLightsCropsAndURL"; unit `lights.test.js` "has the towns lit and the wilderness dark" |
| 1 | L1-52 Milky Way map (milkyway.bin) answers 4xx or 5xx, is truncated or corrupt, hangs, or does not fit on the GPU | `get()` rejects (HTTP error, 30 s timeout), `decodeMilkyWay` throws a FormatError (magic, size), or `renderer.oom()` after the upload | live scene without the band (`data-world-milkyway="0"`); on GPU memory, the still | layer optional, strict reader, asked for once, not on the lowest tier | next page load | unit `milkyway.test.js` "rejects anything that is not a whole MWY1 file", `world-milkyway.test.js` "stays live without the band when the map fails or is corrupt", "stops to the still when the GPU runs out of memory on the upload"; e2e `milkyway.spec.js` "a Milky Way map answering 404" |
| 1 | L1-53 Milky Way drawn in the wrong place, or the extinction numbers drift | none at run time; the map is corrected for the panorama's 3.8 degree turn at build time | a band offset from the stars | unit tests with known answers (galactic centre, pole, Vega, Magellanic Clouds, airmass table) | rebuild the map (`go run ./dev/cmd/milkyway -src`) | Go `milkyway_test.go`; unit `milkyway.test.js`, `extinction.test.js` |
| 1 | L1-54 snapshot fires field missing, malformed or old, or the fire texture cannot be made | `fires.validFires` drops it; `data-world-fires`; `data-world-wx="error"` | no glow, nothing said (a texture error turns live weather off for the page view) | shape, range and age checks; entry cap 4000 | next refresh | unit `fires.test.js` "validFires", `world-fires.test.js` |
| 1 | L1-55 standing trees too slow, or their program does not compile | frame times (the tier monitor); a compile error stops the live scene as for any program (L1 GPU rows) | the page steps down a quality tier, and the lowest has no trees | at most 72,000 places looked at on the high tier and 24,000 on the medium one; none above 2.2 km over the ground; `data-world-trees="0"` | next page view | unit `trees.test.js`; e2e `trees.spec.js` |
| 1 | L1-56 ground light no longer matches the sky (sky.js changed, light.js table not) | n/a | colours of sky and ground drift apart | the table is derived again and compared in a test | rebuild the table | unit `light.test.js` "is what the sky's atmosphere lets through" |
| 1 | L1-57 the towns' houses too slow, or their program does not compile | frame times (the tier monitor); a compile error stops the live scene as for any program (L1 GPU rows) | the page steps down a quality tier, and the lowest has no houses | one draw of about 63,000 points, built once in about 20 ms; `data-world-town="0"` | next page view | unit `town.test.js`; e2e `town.spec.js` |

## Layer 2: Edge

The distributions cannot be read from this repository; where their settings
matter, the row says "unknown" and the proposal asks.

| Layer | Failure | Detection | Visitor impact | Mitigation | Recovery | Proof |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | Origin unreachable (container, host or origin TLS down) | None external; `BlogTargetDown` once rules are loaded | Cached pages keep serving (HTML `s-maxage` one year, static files immutable). Cache misses fail: the first visit after an invalidation, uncached paths (contact, realtor API), other edge locations. Right after a master deploy the edge is empty, so a broken origin then takes the whole site down | Long edge lifetime; container `restart: unless-stopped`. Origin failover between the Studio and GCP: unknown, no origin group described anywhere | Bring the origin back; no automatic failover is known | gap: E1, E2 (origin group, custom error pages). `blog/src/handlers/blog.handlers.go` HTMLCacheControl |
| 2 | Edge caches a broken page from the origin for a year | Deploy smoke check: `/posts` without gzip must be complete and list an article | A bad page served to everybody until the next invalidation | Origin only stores complete 200 renders (single flight, buffered), degraded pages and error pages go out `no-store`, page responses carry `Vary: Accept-Encoding` | Fix or roll back, then invalidate `/*` | TestPageCache_* in `blog/pagecache_faults_test.go`; TestDataOutageDegradesAsDesigned in `blog/server_test.go`; `.github/workflows/studio-workflow.yml` plain_check |
| 2 | Invalidation skipped or failed | A failed AWS call fails the job; an empty `DISTRIBUTION_ID1` only logs a warning | Old HTML for up to a year after a deploy (safe for assets: their URLs carry a content hash) | Step runs only after a good GCP deploy | Run `create-invalidation` by hand | gap: E4 (fail on empty id, wait for completion) |
| 2 | Smoke test passes before the invalidation reaches every edge location | None | A deploy looks green while some locations still serve the old build | Retries in the smoke loop (meant for transient 403s) | Wait, rerun the smoke step | gap: E4 |
| 2 | Edge serves a gzip body to a client that cannot read it, or the reverse [sec] | None at the edge | Garbled or empty page for that client | Origin sends one `Vary: Accept-Encoding` on every page response and compresses after its cache; how the distribution keys on Accept-Encoding: unknown | Invalidate `/*` | TestPageRoutes_HEADVaryAndMetrics in `blog/app_pagecache_test.go`; gap: E6 (cache policy review) |
| 2 | Error page cached at the edge | None | A 404 or 5xx shown for a good URL until the edge copy expires | Error pages and degraded pages are `no-store`; the distribution's minimum error caching time is unknown (the workflow notes about 10 s) | Invalidate the path | TestPanicGives500PageAndServerKeepsServing, TestDataOutageDegradesAsDesigned in `blog/server_test.go`; TestWaitersShareTheLeadersOutageResponse (a 5xx page is `no-store`; before it kept the one-year `s-maxage`) in `blog/src/pagecache/pagecache_test.go`; gap: E2 |
| 2 | Files CDN object missing or private (résumé PDF, images) | Public smoke list requests them | 403 on the PDF or images | Upload with `public-read`, wildcard invalidation | Rerun publish-resume | `.github/workflows/public-urls.txt` |
| 2 | DNS record or domain registration lost | None | Total outage | None known; registrar and record TTLs unknown | Restore the record or renew the domain | gap: E3 (domain expiry probe), E5 |
| 2 | Edge certificate (ACM) expires [sec] | None | Certificate error for every visitor | ACM renews by itself only with DNS validation; the method used is unknown | Revalidate in ACM | gap: E3 |
| 2 | Origin certificate (certmagic, GCP) not renewed [sec] | None | CloudFront cannot validate the origin: 502 on misses (if it talks HTTPS to that name) | certmagic renews about 30 days ahead; certificates live on a host volume, so a recreate keeps them; port 80 and 443 published for ACME. The server now builds its HTTPS servers itself (same certmagic configuration) so shutdown covers them | Free port 80, fix DNS, restore the certificate directory, wait out rate limits | TestHTTPSRedirect in `blog/server_test.go` (redirect only); gap: E3, P10 |
| 2 | A new route is not in the smoke list [cost] | None | A broken route ships unnoticed | None | Add it to the list | `.github/workflows/public-urls.txt` (static list) |

## Layer 3: Origin process

| Layer | Failure | Detection | Visitor impact | Mitigation | Recovery | Proof |
| --- | --- | --- | --- | --- | --- | --- |
| 3 | Client without gzip gets a 200 with an empty body after a gzip client warmed the page (old cache stored live gzip headers next to a plain body) | Deploy smoke check without gzip | Crawlers, link previews and uptime checks saw blank pages | Replaced: the page cache stores the plain body and an allow-listed set of headers, compresses after the cache, sends matching Content-Length | Fixed in code | TestPageCache_GzipWarmsThenPlainClient, TestPageCache_PlainWarmsThenGzipClient in `blog/pagecache_faults_test.go` (both failed on the old cache) |
| 3 | Parallel first requests store a page stitched from several renders | `blog_page_cache_requests_total{result="coalesced"}` shows concurrent misses | A corrupted page, kept for a year by the old cache and possibly by the CDN | Single flight per key: one render, everybody else waits and gets its result | Fixed in code | TestPageCache_ParallelFirstHitsStoreOneCleanBody (failed on the old cache: 131115 bytes stored against 49857), TestSingleFlightRendersOncePerKey in `blog/src/pagecache/pagecache_test.go` |
| 3 | Concurrent requests behind a failed render each wait for their own upstream budget [cap] | `blog_page_cache_requests_total{result="degraded"}`, page latency alerts | During an outage, the requests that arrived together wait twice as long (5 s instead of 2.5 s) | Waiters share the failed render's result: the stale page, or the degraded `no-store` page; failures that set a cookie and plain 404s still render per request | Fixed in code | CHAOS.md (d) found it; TestWaitersShareTheLeadersOutageResponse, TestWaitersShareTheStalePageWhenTheLeaderFails in `blog/src/pagecache/pagecache_test.go` (both fail on the earlier code) |
| 3 | Cache keys not bounded: memory grows with requests [sec] [cap] | `blog_page_cache_entries`, `blog_page_cache_bytes`, `BlogMemoryHigh` | Process killed at the memory limit | Key is method plus cleaned path; query parameters only by allow-list (none); at most 128 pages or 16 MiB, least recently used evicted | Fixed in code | TestPageCache_QueryStringDoesNotCreateEntries (failed on the old cache), TestManyDistinctPathsStayBounded, TestKeyIgnoresQueryUnlessAllowListed |
| 3 | The cache serves one visitor's response to another (cookies, sessions) [sec] | None needed | A session cookie or private page leaked | Never stores Set-Cookie or `no-store`/`private` responses; requests with the realtor session cookies or an Authorization header bypass it; only allow-listed headers are kept | Fixed in code | TestOnlyCleanSuccessesAreStored, TestStoredHeadersAreAllowListed, TestSessionRequestsBypassTheCache, TestPageRoutes_SessionBypass |
| 3 | A wrong page stays in the origin cache | `X-Page-Cache` header, version metric | Old content after a data change | One hour TTL; `SIGHUP` purges without a restart; a restart empties it | `docker kill -s HUP <container>` | TestTTLExpiryRerenders, TestPurgeAndInvalidate, TestRunHandlesSIGHUPAndSIGTERM |
| 3 | Handler panic | `blog_panics_total`, `BlogPanics`, error log with route and stack | 500 page for that request | Recovery middleware: logs, counts, renders the 500 page with `no-store`; the process keeps serving; a panic inside a cached render leaves no stuck single flight | None needed | TestPanicGives500PageAndServerKeepsServing, TestPanicInHandlerLeavesNoStuckFlight |
| 3 | Slow client or slow headers hold connections (slowloris) [sec] [cap] | `go_goroutines`, `process_open_fds` | Other visitors wait or are refused | ReadHeaderTimeout 10 s, ReadTimeout 30 s, WriteTimeout 2 m, IdleTimeout 2 m on plain and HTTPS servers (before: none on the Studio origins) | Connections time out | TestNewServerLimits; CHAOS.md (load) |
| 3 | Oversized request body or headers [sec] [cap] | 413 and 431 in `blog_http_requests_total` | None for normal visitors | Body limits: 64 KiB default, 1 MiB listing, 10 MiB upload, 413 before a handler reads; 64 KiB header limit (431 from net/http) | None needed | TestBodyLimits, TestNewServerLimits |
| 3 | Deploy or stop sends SIGTERM while requests are in flight | Log lines "shutting down", "shutdown complete" | Before: requests cut mid-response | Listener closes at once, in-flight requests get up to 8 s (`SHUTDOWN_GRACE`), inside Docker's default 10 s stop timeout; the image uses the exec form ENTRYPOINT, so the Go process receives the signal | Container recreated by the deploy | TestServeDrainsInFlightRequestsOnShutdown, TestServeReportsADrainThatTimesOut, TestRunHandlesSIGHUPAndSIGTERM; `blog/Dockerfile` ENTRYPOINT; CHAOS.md (a) |
| 3 | Process killed (SIGKILL, out of memory) | Container restart count, `BlogTargetDown` if it does not return | Requests in flight fail; nothing else | `restart: unless-stopped`; CDN serves cached pages meanwhile; the page cache refills on demand | Automatic restart | accepted risk; CHAOS.md (b) |
| 3 | Wrong configuration at start (DEPLOYMENT, PORT, DOMAIN, SHUTDOWN_GRACE) | Exit code 1 with the reason in the log | Container restarts in a loop; deploy health wait fails | Checked before serving; message names the variable | Fix the compose env | TestLoadConfig, TestRunFailsFastOnBadConfig |
| 3 | Optional configuration missing (AWS credentials, METRICS_TOKEN in prod) [sec] | Warning at start | Articles degraded; `/metrics` open | Starts degraded, says so | Set the variable | TestLoadConfigWarnsAndDegrades |
| 3 | Templates missing or unparsable at start | Exit code 1, "no templates match" or "do not parse" | Container does not start | Checked before serving | Roll back the image | TestNewEngineTemplateFailures |
| 3 | Liveness check restarts a healthy server during a dependency outage | n/a | Would turn a degraded site into a down one | `/healthz` touches no dependency, and Docker does not restart a container for being unhealthy; no readiness endpoint, because nothing consumes one | n/a | TestHealthzHandler in `blog/app_test.go`; `.github/docker-compose/studio.master.yml` healthcheck |
| 3 | Goroutines, memory or file descriptors grow under sustained or burst load [cap] | Dashboard "Process resources", `BlogMemoryHigh` | Slow pages, then a restart | Timeouts above, bounded page cache, bounded DynamoDB calls, bounded log queue | Restart | CHAOS.md load test: 0 errors at 20 and 200 connections, p99 8 ms and 128 ms, goroutines and fds return to baseline |
| 3 | `/metrics` under load or open to the public [sec] | `BlogTargetDown` on a token mismatch | None | Bearer token when `METRICS_TOKEN` is set (warning when it is not, in prod); labels are route templates, so cardinality is fixed | Set the token | TestMetricsAuth_TokenSet in `blog/app_test.go`, TestLoadConfigWarnsAndDegrades |
| 3 | Logs carry secrets, tokens or query strings [sec] | Review | Credentials in Loki | Access log records method, path without query, route template, status, latency, client IP; never headers or bodies; visitors never see AWS error text | n/a | `blog/app.go` accessLogMiddleware; TestDataOutageDegradesAsDesigned (no error detail in pages). Client IPs are personal data: accepted risk, retention is Loki's setting |
| 3 | Wall clock jumps (NTP step, VM resume) | n/a | Pages expire early or late | Cache ages use Go's monotonic clock (`time.Now` differences), not wall time | n/a | TestTTLExpiryRerenders (injected clock); CHAOS.md (h) |
| 3 | Image upload with a malformed form panicked (nil form) [sec] | `blog_panics_total` | 500 | Now 400 "invalid upload". The upload itself is unauthenticated: tracked on its own card | n/a | `blog/src/handlers/realtor.handlers.go`; accepted risk for the auth part (separate security card) |
| 3 | Contact form robot-check numbers are shared globals written by a timer [sec] | None | A data race; worst case a wrong sum once every three hours | None | n/a | accepted risk (written every 3 h, read per request) |

## Layer 4a: Data dependencies (DynamoDB, S3, local files)

| Layer | Failure | Detection | Visitor impact | Mitigation | Recovery | Proof |
| --- | --- | --- | --- | --- | --- | --- |
| 4 | DynamoDB slow | `blog_dependency_request_duration_seconds`, latency burn alerts | Warm pages unaffected; cold pages wait at most 2.5 s | Each page's lookups run under the request's context with a 2.5 s budget, 1 s per attempt, 800 ms to connect | Automatic | TestArticlePanels_SlowSourceWithinBudgetSucceeds in `blog/src/models/articles_test.go`; CHAOS.md (d) |
| 4 | DynamoDB unreachable (blackhole, network, region) | `outcome="timeout"`, `BlogDynamoDBFailing`, `BlogPagesDegraded` | Home page renders (no AWS needed); stored pages served fresh or stale (up to 7 days); without a copy `/posts`, article and category pages answer 503 with `Retry-After: 60` and the "temporarily unavailable" page, all `no-store` | Bounded call, then degrade; never a hung request or a stack trace | Automatic when DynamoDB returns; nothing negative was cached | TestArticlePanels_BlackholeEndsAtTheCallersDeadline, TestDataOutageServesStalePage, TestDataOutageDegradesAsDesigned; `web/e2e/outage.spec.js`; CHAOS.md (c) |
| 4 | DynamoDB throttles | `outcome="error"` after retries | None if a retry succeeds | 3 attempts with jittered exponential backoff (max 400 ms); the shared client's retry quota stops retries during a sustained outage | Automatic | TestArticlePanels_ThrottledThenRecovers; CHAOS.md (d) |
| 4 | DynamoDB 5xx every time | `outcome="error"` | As unreachable | Gives up after 3 attempts | Automatic | TestArticlePanels_PersistentErrorsGiveUpAfterMaxAttempts |
| 4 | AWS credentials missing [sec] | Warning at start, `outcome="error"` | As unreachable | Fails fast without network calls when no credential source exists | Set the credentials | TestArticlePanels_NoCredentialsAnywhereFailsFast, TestLoadConfigWarnsAndDegrades |
| 4 | AWS credentials rejected or expired (rotation) [sec] | `outcome="error"`, log names the AWS error | As unreachable | Not retried | Update the secret, recreate the containers | TestArticlePanels_RejectedCredentials; runbooks/dynamodb.md |
| 4 | Article table missing or misnamed | `outcome="missing_table"`, `BlogArticleTableMissing`, deploy smoke check (`/posts` must list an article) | Empty article list | Treated as a definite answer (no articles), logged at error level, not retried | Fix `ARTICLES` | TestMissingTableIsADefiniteAnswer; `.github/workflows/studio-workflow.yml` plain_check |
| 4 | Malformed or partial items | Warning per skipped item | Missing post | Bad items skipped; if every item is bad, the source counts as unavailable | Fix the item (the article daemon writes them) | TestArticlePanels_MalformedItemsAreSkipped, TestArticleByID_NotFoundVersusUnavailable |
| 4 | Article list larger than one scan page | None | Posts missing from the list (before) | Scans follow pages, at most 10 | n/a | TestArticlePanels_FollowsScanPages |
| 4 | A negative result (empty list, outage page) cached for a year | `X-Page-Cache: degraded` | Before: "No Posts" kept at the edge for a year | Degraded responses are never stored and go out `no-store`; error pages `no-store`; a stored page is preferred | Automatic | TestDegradedResponsesAreNeverStoredAndPreferAStoredPage, TestDataOutageDegradesAsDesigned |
| 4 | An outage answered as "not found" on article and category pages (before) | `BlogPagesDegraded`; 503s count against the availability SLO | Before: 404 for an article that exists. Now: 503 with `Retry-After: 60` and the "temporarily unavailable" page in the site's look, résumé link first, `no-store`; the home page is unaffected; a missing article is still 404 once the source answers | Page cache serves a stored copy (fresh or stale) first; the 503 is never stored | Automatic when DynamoDB returns | TestPagesAnswer503WhileArticlesUnavailable in `blog/src/handlers/fake_dynamo_test.go`, TestDataOutageDegradesAsDesigned in `blog/server_test.go`, `web/e2e/outage.spec.js` |
| 4 | Handler tests give different answers with and without AWS credentials [cost] | CI image build (real credentials) and a laptop (none) disagree | None | Outage-sensitive handler tests use the fake endpoint, so they are hermetic; tests that change credentials restore them (`t.Setenv`), so a later test cannot silently run without them | n/a | `useFakeDynamo` in `blog/src/handlers/fake_dynamo_test.go` |
| 4 | Contact form cannot be saved | Error log | 500 page with a generic message (before: the raw AWS error text) | Request-scoped 2.5 s deadline | Visitor retries | TestContactResponse_Success in `blog/src/handlers/blog.handlers_test.go` (accepts 500) |
| 4 | S3 upload slow or down | Error log | Upload fails | 30 s deadline per upload request | Retry | `blog/src/handlers/realtor.handlers.go` uploadTimeout; gap: no fault test |
| 4 | Listings table slow or down (realtor demo) | Error log | Realtor demo shows no listings | 2.5 s deadline per call | Automatic | `blog/src/models/realtor.models.go`; accepted risk (demo) |
| 4 | `resume.json` missing or corrupt | Warning at start, error log per request | Home page renders without work history | Fallback to an empty résumé; templates carry the intro | Fix the file (it is in the image: see layer 5 bad image) | TestLoadConfigWarnsWhenResumeIsBroken; `blog/src/handlers/blog.handlers.go` AboutPage |
| 4 | Terrain data missing | Warning per request | Home page hero without the terrain | Falls back to the plain hero | Fix the data | `blog/src/handlers/blog.handlers.go` AboutPage |
| 4 | Uncached URLs drive DynamoDB calls (random categories or article ids) [cost] [sec] | `blog_dependency_requests_total` rate | None | 404s are not cached, so each one is a scan or a get; the table is tiny | n/a | accepted risk; gap: P14 (short-lived cache of the article list) |

## Layer 4b: Weather data

Scope: NWS, MRMS and the on-disk weather cache. The disk running out of space
is a layer 5 row (the host takes the resource); its handling is in L4W-16.

Bounds for this section (stated in `blog/src/weather/sources.go` and tested):
`/api/weather` answers within `answerBudget` (1.5 s) plus serialization in every
scenario; with a snapshot in memory it answers at once and never waits on
upstream (a snapshot older than 30 s starts one detached rebuild, single
flight, capped at 25 s). A cold start without a disk cache answers
`{"status":"unavailable","reason":"warming"}` with `Cache-Control: no-store`
after at most 1.5 s; with a disk cache it answers the stored data, marked
stale, after at most 1.5 s. Upstream calls happen only inside a visitor request
(no timers, no polling); per key they never exceed the source's
`MinInterval` and `HourlyCeiling` (obs and MRMS 14 per hour, grid 3). The
breaker opens after 5 consecutive failures for 30 minutes, then allows one
probe (half-open): a failed probe re-opens it, a good one closes it.
Goroutines return to baseline after every fault test (counter check, no
dependency). Tests run with a fake clock and an `httptest` TLS upstream; no
test reaches the network.

| Layer | Failure | Detection | Visitor impact | Mitigation | Recovery | Proof |
| --- | --- | --- | --- | --- | --- | --- |
| 4 | L4W-01 upstream slow (answers after the source timeout) | per-request timeout (8 to 20 s by source); `blog_upstream_errors_total{source}`; Warn log with source, host, duration | none at once: the last snapshot is served; data ages, then that piece disappears | stale-while-revalidate on our endpoint; backoff with jitter | first good answer after the backoff | `TestFaultSlowUpstream`; chaos:all-slow-3s |
| 4 | L4W-02 upstream hangs after the headers | the same timeout covers the body | as L4W-01 | as L4W-01 | as L4W-01 | `TestFaultHangAfterHeaders`, upstream `TestFaultHangAfterHeadersEndsAtTimeout`; chaos:all-hang |
| 4 | L4W-03 connection reset mid-body | transport error; errors counter | as L4W-01 | as L4W-01 | as L4W-01 | `TestFaultConnectionReset`, `TestFaultConnectionResetProductionTransport`; chaos:all-reset |
| 4 | L4W-04 DNS failure | `*net.DNSError`; errors counter, "no such host" logged | as L4W-01 | as L4W-01 | as L4W-01 | `TestFaultDNSFailure` |
| 4 | L4W-05 TLS failure (untrusted or wrong certificate) | handshake error with the system roots | as L4W-01 | never skip verification | as L4W-01 | `TestFaultTLSUntrustedCert`, `TestFaultTLSUntrustedCertProductionTransport` |
| 4 | L4W-06 429 with `Retry-After` (seconds or HTTP date) or without | status; next call not before `Retry-After` (capped at 6 h), else the backoff floors then the breaker | as L4W-01 | honour `Retry-After`; backoff; breaker | after the stated time | `TestFaultRateLimited`, `TestFaultRetryAfterIsHonoured`, upstream `TestFaultRetryAfterForms`; chaos:nws-obs-429 |
| 4 | L4W-07 5xx (500, 502, 503) | status; errors counter | as L4W-01 | backoff, breaker | as L4W-01 | `TestFaultServerErrors`; chaos:nws-obs-503 |
| 4 | L4W-08 200 with malformed, truncated, empty or HTML JSON; truncated or corrupt GRIB2 (gzip or inner) | strict parser rejects; result label `invalid` | the old entry stays (stale, with its true time); without one that piece is missing | parse before storing; never cache a bad body | next good answer | `TestFaultMalformedBodies`, `TestFaultCorruptGRIB`; fuzz `FuzzParseObs`, `FuzzParseGrid`, `FuzzDecodeS3List`, `FuzzDecodeMRMS`, `FuzzDecodeSubset`; chaos:radar-corrupt |
| 4 | L4W-09 schema drift (fields missing, renamed, wrong type or unit, null, extra) | required field missing or wrong: record rejected; optional missing: value absent; extra ignored | that value or record not shown; nothing invented | strict, typed parsing | next good answer | `TestFaultSchemaDriftObservations` (10 variants), `TestFaultSchemaDriftGrid` (6) |
| 4 | L4W-10 absurd values (temperature outside -60..60 C, wind outside 0..100 m/s, visibility out of range, timestamps more than 10 min ahead or older than MaxStale, radar time ahead) | range checks in the parsers; `Build` drops future and too-old records | the value or record is not shown; the next station takes over | range checks on both server and client (`validSnapshot`) | next good answer | `TestFaultAbsurdObservationValues`, `TestFaultAbsurdGridValues`, `TestFaultRadarTimes` |
| 4 | L4W-11 oversized body (and a lying `Content-Length`) | body cap per source | as L4W-08 | `MaxBytes` per source, read through a limit | next good answer | `TestFaultOversizedBody`, upstream `TestFaultOversizeAndLyingLength` |
| 4 | L4W-12 redirect to another host (or the same host) | `CheckRedirect` refuses every redirect; https host allow-list | as L4W-08 | constant URLs, no redirects | next good answer | `TestFaultRedirect`, upstream `TestFaultRedirectsNeverFollowed` |
| 4 | L4W-13 partial availability: radar down with stations up, stations down with radar up, forecast grid down | per-source state; `blog_upstream_data_age_seconds{source,key}` grows | each source degrades alone: radar stale then gone at 30 min, stations gone after 2 h, forecast after 6 h | independent sources in one snapshot | per source | `TestFaultPartialAvailability` (6 subtests); chaos:radar-down, chaos:nws-grid-down |
| 4 | L4W-14 recovery after an outage (thundering herd) | breaker half-open probe | none | single flight per key; breaker; one probe | 500 concurrent visitors at recovery cause exactly 1 call per key | `TestFaultRecoveryNoThunderingHerd`, upstream `TestFaultRecoveryNoHerd` |
| 4 | L4W-15 breaker states (open after 5 failures, 30 min, half-open probe) | `breaker` refusals counted in `blog_upstream_cache_total` | as L4W-01 | breaker | good probe closes and resets | `TestFaultBreaker`, upstream `TestFaultBreakerTimeline` |
| 4 | L4W-16 disk cache unwritable at start or while running (including a write failing because the disk is full) | write error logged once; store runs memory-only | none (after a restart one refetch per source) | memory fallback; lock-file failure no longer stops fetching (defect fixed) | next restart with a writable dir | `TestFaultDiskCacheUnwritable`, upstream `TestFaultStoreDiskFullAndReadOnly` |
| 4 | L4W-17 disk cache corrupt (meta, body, length or SHA-256 mismatch) or from an older or unknown format | entry ignored, logged once | none: treated as cold for that key | `format` field and `body_sha256` in the meta (both added); atomic writes | refetch within the rate rules | `TestFaultDiskCacheCorruptAtStart` (10 variants), upstream `TestFaultStoreDamagedEntries` (12); fuzz `FuzzStoreLoad` |
| 4 | L4W-18 process restart with a warm cache | entries loaded from disk | none: 0 upstream calls, original data times | disk store shared across processes with a lock file | immediate | `TestFaultRestartWarm`, `TestLiveRestartUsesDiskCache` |
| 4 | L4W-18b process restart with a warm cache while every upstream hangs | the budget runs out with the build still waiting | the stored data, marked stale (status partial), never "warming" | when the 1.5 s budget expires, a snapshot is built from the cache alone (`upstream.CacheOnly`: no call, no wait, failure counts untouched) | the running build replaces it when upstream answers or times out | `TestFaultRestartWarmCacheUpstreamHangs`, upstream `TestCacheOnlyNeverCalls`; chaos:all-hang (defect found by the walk, fixed) |
| 4 | L4W-19 process restart with a cold cache | `reason: "warming"` | clear sky for at most one refresh | 1.5 s answer budget, then warming | first build (one call per key) | `TestFaultRestartCold`, `TestDeadlineColdHangingProviderAnswersWarmingWithinBudget`; chaos:cold-baseline, chaos:cold-all-down |
| 4 | L4W-20 many concurrent visitors during an outage | goroutine count; calls per key | all answered within the deadline (unavailable or stale) | single flight; snapshot from memory | as the outage ends | `TestFaultManyVisitorsDuringOutage` (1000 visitors x 3 waves: at most 2 calls per key, goroutines back to baseline + 2); chaos:half-errors |
| 4 | L4W-21 our endpoint waits on upstream | answer-time bound tests | none: never longer than the budget | detached single-flight build, stale-while-revalidate | n/a | `TestDeadlineWarmHangingProviderAnswersOldSnapshotAtOnce` (200 concurrent, 1 build), `TestDeadlineClientGoneDoesNotCancelBuild`, `TestDeadlineNoBuildWithoutRequests` |
| 4 | L4W-22 a build panics (a parser bug) | recovered; Error log "weather build panicked" | unavailable snapshot, no crash | `recover` in the build goroutine | next rebuild | `TestFaultBuildPanicIsRecovered`; fuzz targets keep parsers panic-free |
| 4 | L4W-23 calls with no visitors, or more often than allowed | `blog_upstream_calls_total` | n/a | demand-driven calls only; `MinInterval`; `HourlyCeiling` | n/a | `TestLiveZeroCallsWithoutDemand` (24 h, 0 calls), `TestLiveCallsAreBoundedByRefreshIntervals`, `TestHourlyCeiling` |
| 4 | L4W-24 recorded test data shown as live | `status: "fixture"`, Warn log at start | a fixture readout says "Fixture" | env-only switch; production sets no `WEATHER` | n/a | `TestFixtureIsNeverLiveAndKeepsRecordedTimes`, `TestFixtureModesWarnLoudly` |
| 4 | L4W-25 the chaos injector enabled in production by accident | build tag `chaos` (absent from every Dockerfile and workflow build) and raw `ENV_NAME == "dev"`; Error log when refused | n/a | three independent gates | n/a | `chaos_default_test.go`, `chaos_build_test.go` (no `go build` line passes tags), `TestChaosRefusedOutsideDev`, `TestChaosReplayIsWiredOnlyWithChaosActive` |
| 4 | L4W-26 radar shows no echo where it is precipitating (weak coverage east of the crest) | station present weather against the radar cell | precipitation drawn around the station; readout says "no echo (weak coverage east of the crest)" | station wins locally; never present no echo as no precipitation | n/a | `TestStationWinsWhereRadarShowsNothing` |
| 4 | L4W-27 an upstream changes its terms or rate guidance | none automated | n/a | contact User-Agent; rates well under guidance | manual | accepted risk: terms recorded in `blog/src/weather/DATA-SOURCES.md` (read 2026-12-27); review yearly |
| 4 | L4W-28 NSIDC ignores Range (answers 200 with the whole tar) | `snodas` request count; Range answered 200 | none | the whole tar (under 32 MB) is kept and the depth member is cut from it; no second request | n/a | `TestSnowFaultRangeNotSupported`, upstream `TestRangedIgnoredRangeCostsOneRequest`, `TestRangedIgnoredRangeOverMaxBytes` |
| 4 | L4W-29 the SNODAS tar changes during the walk | If-Range answered 200 with the new tar | none | the walk starts again on the new whole tar; parts of two tars are never mixed | n/a | upstream `TestRangedObjectChangesMidFetch`, `TestRangedObjectSizeChangeIsInvalid` |
| 4 | L4W-30 SNODAS depth member truncated (short 206 body, tar ends early) | `ErrShort` or a walk error; `blog_upstream_calls_total{source="snodas",result="error"}` | the previous day stays (stale); without one, the SNOTEL fit or the fixed line | strict sizes; nothing stored | next try after 3 h | `TestSnowFaultTruncatedMember`, upstream `TestRangedShortBodyIsErrShort` |
| 4 | L4W-31 SNODAS member is not gzip, or the gzip is corrupt (CRC) | decoder error; result `invalid` | as L4W-30 | gzip trailer checked before the grid is kept | as L4W-30 | `TestSnowFaultBadGzip`; fuzz `FuzzSnodasDepth` |
| 4 | L4W-32 SNODAS grid of the wrong size (product layout changed) | exact 6935 x 3351 int16 required; result `invalid` | as L4W-30 | no guessing at a new layout | manual: update `snow/depth.go` from the new product header | `TestSnowFaultWrongGridSize` |
| 4 | L4W-33 today's SNODAS file not posted yet (404 before about 14:00 UTC, or late) | 404; errors counter | the previous day, with its own date in the readout | ask for the previous UTC day before 15:00 UTC; a missing day is tried again after 3 h at the earliest | when NSIDC posts it | `TestSnowFaultTodayMissing` |
| 4 | L4W-34 no SNODAS at all on a cold start (404, NSIDC down, connection refused) | errors counter, then the breaker | the SNOTEL fit, labelled; without it the fixed line | per-source state; the snapshot never waits on it | first good walk | `TestSnowFaultNotFoundCold`, `TestSnowFaultNSIDCDown` |
| 4 | L4W-35 NSIDC slow or hanging (a ranged fetch can take longer than the 25 s snapshot build) | 90 s source timeout | none: the build reads SNODAS from the cache at once; one detached refresh per process | detached refresh with its own timeout | next try | `TestSnowFaultSlow`, upstream `TestRangedTimeoutEndsTheFetch` |
| 4 | L4W-36 SNODAS or SNOTEL called without visitors, more than once for a day, or above the ceilings | `blog_upstream_calls_total{source="snodas"|"snotel"}` | n/a | demand-driven; a stored day is never fetched again; ranged requests after the first count against the ceiling | n/a | `TestSnowNoDemandNoCalls`, `TestSnowFirstHitsMakeOneWalk` (64 first hits: 6 range requests, 1 SNOTEL call), `TestSnowSameDayNeverFetchedAgain`, `TestSnowHourlyCeilings`, `TestSnowRestartFromDiskMakesNoCalls`; upstream `TestRangedCeilingRefusesLaterRequests`, `TestRangedParallelFirstGetsMakeOneFetch` |
| 4 | L4W-37 SNOTEL down, empty, or with fewer than 4 usable stations | errors counter; `FitDepth` refuses | with SNODAS: no cross-check; without: the fixed line | at least 4 stations and depth growing with height, readings at most 6 h old | next hourly call | `TestSnowFromSnotelFit`, snow `TestFitDepth`; fuzz `FuzzParseSnotel` |
| 4 | L4W-38 NSIDC stops posting SNODAS (the data set is on "Basic" service) | data age grows; snapshot falls back to SNOTEL after 72 h | the station fit, labelled | fallback source | manual | accepted risk, recorded in `blog/src/weather/DATA-SOURCES.md` |
| 4 | L4W-39 HMS smoke file missing (404 early in the UTC day, or a gap) | 404; `blog_upstream_errors_total{source="hms-smoke"}` | the previous file stays (stale, up to 12 h); without one, clear sky | per-source state; the UTC day of now minus 3 h | next try after the interval | `TestSmokeFaultFileMissing` |
| 4 | L4W-40 HMS KML malformed, not KML, or with absurd polygons (coordinates out of range, rings under 3 points, bad times) | strict parser rejects; result `invalid` | the old entry stays; without one, clear sky | strict typed parsing; limits on placemarks and points | next good file | `TestSmokeFaultMalformedKML`, `TestSmokeFaultAbsurdPolygons`; fuzz `FuzzParseHMS` |
| 4 | L4W-41 HMS file oversized (a huge fire day, or junk) | `MaxBytes` 16 MB | as L4W-40 | body cap; only polygons near the box are stored | next good file | `TestSmokeFaultOversized` |
| 4 | L4W-42 HMS slow, hanging or down | 15 s timeout; backoff, breaker | clear sky (or the last file) | as L4W-01 | first good answer | `TestSmokeFaultSlow`, `TestSmokeFaultServerDown` |
| 4 | L4W-43 HMS polygon times ahead of our clock | ignored by `Assess` | that polygon does not count | nothing from the future is shown | n/a | `TestSmokeFaultFutureTimes` |
| 4 | L4W-44 smoke aloft read as ground air quality | n/a | the readout says "smoke aloft" and names HMS | wording; no AirNow, no concentration numbers | n/a | unit `smoke.test.js` "names smoke aloft in the readout"; e2e `smoke.spec.js` |
| 4 | L4W-45 SWPC Kp or OVATION down, slow, malformed, truncated or oversized | strict parsers (`aurora.ParseKp`, `ParseOvation`: every cell of the view must be there); `MaxBytes` 256 KB and 4 MB; `blog_upstream_errors_total{source="swpc-kp"|"swpc-ovation"}` | no glow and nothing said (the usual sky); a cached Kp counts for at most 3 h, OVATION 1 h | only during a storm is OVATION asked for; 15 min floor, 5 per hour ceiling; `WEATHER_AURORA=off` | first good answer | `TestAuroraBadOrMissingUpstream`, `TestParseKpRejects`, `TestParseOvationStormFixtureAndRejects`; fuzz `FuzzParseKp`, `FuzzParseOvation` |
| 4 | L4W-46 northern lights drawn when none can be seen | Kp window for now below 6.67, no OVATION inside the view line, or a model run older than 90 min | none: nothing is drawn | both rules must agree; the client washes the glow out by daylight, moon, cloud and smoke, draws none without weather or on the lowest tier | n/a | `TestAuroraVisibleOnlyByBothRules`; unit `aurora.test.js`, `world-aurora.test.js`; e2e `aurora.spec.js` |
| 4 | L4W-47 an OWRD or USGS gauge down, slow, malformed, oversized, or answering for another station | strict parsers; the answer's station must be the one asked for; `blog_upstream_errors_total{source="owrd-flow"|"usgs-flow"}` | that river keeps its plain look; the last value stays up to 12 h, marked stale | one entry per OWRD station, so one bad gauge costs one river; 12 h age limit | first good answer | `TestGatherWater`, `TestFlowFrom`, `TestParseOWRD`, `TestParseUSGS`; fuzz `FuzzParseOWRD`, `FuzzParseUSGS` |
| 4 | L4W-48 a gauge reads nonsense (negative, absurd, ice affected) | values outside 0 to 200000 cfs and USGS ice qualifiers are dropped | as L4W-47 | line width bounded to 0.6 to 1.6 of normal whatever the value | next good value | `TestParseOWRD`, `TestParseUSGS`; unit `flow.test.js` |
| 4 | L4W-49 daily air temperatures missing, full of gaps, or from another season | fewer than 3 stations make no day; over 15 percent of days missing, a record ending over 5 days ago, or another water year is refused | open lakes and nothing said about ice | no estimate from a poor record | next good answer | `TestLakeTempFrom`, `TestParseTemps`; unit `flow.test.js`, `world-flow.test.js`; fuzz `FuzzParseTemps` |
| 4 | L4W-50 the ice estimate read as an observation | n/a | none | the readout says "estimated from air temperatures", the credit "not an observation of the ice" | n/a | unit `flow.test.js` "says frozen lakes or open water, as an estimate"; e2e `flow.spec.js` |
| 4 | L4W-51 SNOTEL air temperatures missing, old (over 3 h), served stale, or out of range | the snapshot has no `inversion`; `blog_upstream_calls_total{source="snotel"}` | no layer and no line; the scene as without the feature | ages and ranges checked, at least two sites; nothing assumed | next hourly call | `TestInversionOffWhenMissingOrStale`, `TestSnotelStoredForm` |
| 4 | L4W-52 one bad valley or high sensor (a false inversion) | n/a | fog or haze drawn that is not there | two stations per level, medians, half of the high sites must agree, 2 C margin | `WEATHER_INVERSION=off` | `TestInversionThresholds` |
| 4 | L4W-53 old disk cache entry (depth only) after a release | n/a | no inversion until the next SNOTEL call | both stored forms are read | next hourly call | `TestSnotelStoredForm` |
| 4 | L4W-54 one FIRMS file missing, slow, malformed or oversized | `blog_upstream_errors_total{source="firms"}`; result `invalid` | the other satellites show, marked stale; all four down: no fires, nothing said | strict parser, 32 MB cap, 20 s timeout, backoff, breaker; the stored file for up to 12 h | next try after the interval | `TestFiresFaults`, `TestFiresOversized`; fuzz `FuzzParseFIRMS` |
| 4 | L4W-55 old detections shown as burning now | age in the readout | only the last 24 h, with the age of the newest | 24 h window on server and browser; recorded data keeps its own date | next refresh | `TestFiresFrom`, unit `fires.test.js` "drops detections that pass 24 hours" |
| 4 | L4W-56 FIRMS called too often or without visitors | `blog_upstream_calls_total{source="firms"}` | n/a | demand-driven; `MinInterval` 30 min and 2 per hour per file; `WEATHER_FIRES=off` | n/a | `TestFiresLiveBoundedCalls`, `TestWeatherFiresSwitch` |
| 4 | L4W-57 GIBS slow, hanging or down | 15 s timeout; backoff, breaker | the last image up to 75 min (marked stale), then the station or forecast sheet | as L4W-01 | first good answer | `TestSatelliteLiveFetch` |
| 4 | L4W-58 GIBS answers junk, an error document or an empty image | strict parsers; result `invalid` | the old entry stays; otherwise no satellite | size, format and no-data checks | next good image | `TestSatelliteBadAnswers`, `TestDecodeImage`, `FuzzGOESImage` |
| 4 | L4W-59 GOES images stop or fall behind | image age | station or forecast sheet after 75 min | age check on server and browser | images resume | `TestSatelliteNotShown`, unit `sat.test.js` |
| 4 | L4W-60 low cloud invisible in infrared read as clear sky | station layer not seen in the pixels around it | station sheet, readout says why | blind check; low cloud away from stations is still missed (accepted) | cloud lifts | `TestSatelliteBlindToLowCloud` |
| 4 | L4W-61 GIBS changes its colormap | colours off the ramp become no data; image refused | station or forecast sheet | under 90 % known pixels is refused; a reordered ramp of the same colours would not be caught | update the ramp | `TestTemperatureKnownColours` |
## Layer 5: Host and deploy

| Layer | Failure | Detection | Visitor impact | Mitigation | Recovery | Proof |
| --- | --- | --- | --- | --- | --- | --- |
| 5 | Build fails (Go, React or Docker) | Red check, GitHub email | None: old containers keep serving | PR gate runs unit, integration and e2e tests; two build attempts; deploy needs the build | Fix forward or revert | `.github/workflows/studio-workflow.yml` studio-build and build-push |
| 5 | Self-hosted runner down | None: jobs wait for a runner | None at once; deploys, Dependabot merges and the weekly sync stop silently | `restart: unless-stopped`, ephemeral registration | Restart the runner on the Studio | gap: P9 |
| 5 | Deploy half done: Studio updated, GCP not | Red job | Origins run different builds; edge not invalidated | Fixed step order, stop on first failure | Rerun with force_deploy, or roll back the Studio | workflow deploy job |
| 5 | GCP step fails after removing the old container | Red job | GCP origin serves nothing until fixed | `set -e` stops before the removal when the load fails; the replaced image is now kept as `blog:previous` and the step checks the new container runs | `rollback.sh gcp` on the VM | `.github/scripts/rollback.sh`, `.github/docker-compose/ROLLBACK.md`; not executed here |
| 5 | Bad image deployed (builds, passes tests, wrong at runtime) | Health wait on the Studio deploys (`compose up --wait`); smoke check without gzip on `/posts` | Bad pages until rollback; at the edge until the next invalidation | Sha-tagged images, `:previous` kept, newest five sha tags kept; one-command rollback | `.github/scripts/rollback.sh studio-prod`, then revert on master and invalidate | `.github/docker-compose/ROLLBACK.md`; not executed here (needs the hosts); before this change rollback meant a revert and a full pipeline run |
| 5 | Weekly develop to master sync ships an unreviewed change | Tests and e2e only | Whatever passed tests reaches production | Test gate on the PR | Revert on master | accepted until decided: the owner's token makes the merge job admin-merge it; gap: P7 |
| 5 | Two deploys at once, or a hung step holds the only runner | None | Interleaved deploys | None | Cancel the run | gap: P8 (concurrency group, timeouts) |
| 5 | GCP VM down | None external | Depends on the unknown CloudFront origin setup | `restart: unless-stopped`, 512 MB memory limit | Start the VM | gap: E1, P9 |
| 5 | Studio down (also hosts the runner and the monitoring) | None: the monitoring is on the same machine | Studio origin gone, deploys stop, nobody is told | `restart: unless-stopped` | Start the Studio | gap: external probe (SLO.md) |
| 5 | Host takes CPU away (shared machine, other workloads) [cap] | Latency burn alerts | Slower cache misses | Page cache hits cost little CPU; the CDN carries most traffic | Free the host | CHAOS.md (e) |
| 5 | Container memory limit reached [cap] | Restart count, `BlogMemoryHigh` | Requests in flight fail; restart | Bounded caches and queues keep the heap small; GCP sets `GOMEMLIMIT=400MiB` under its 512 MB limit | Automatic restart | CHAOS.md (f): killed and restarted at 48 MiB under 50 connections; Studio has no limit (gap: P9) |
| 5 | Disk full on a host [cap] | None | Deploy load fails; logs and certmagic writes fail | Container logs now rotate (3 x 10 MB); old sha images pruned; the server writes nothing else to disk on the Studio | Prune, resize | `.github/docker-compose/*.yml` logging; CHAOS.md (i) |
| 5 | Host clock wrong | None | TLS validation errors (layer 2 effect) | Page cache uses the monotonic clock | Fix NTP | accepted risk |
| 5 | Image registry down | Push or pull fails, red job | None | A failed pull aborts before replacing anything; rollback never pulls; but a registry outage also blocks the GCP deploy (the arm64 push comes first in the same step) | Bring the registry back | gap: P6, P12 |
| 5 | Secrets rotated in one place only [sec] | Articles degraded (rejected credentials), `BlogTargetDown` (metrics token) | Degraded pages | None | Update the GitHub secret, recreate all three containers, update the Prometheus scrape token | gap: P11 (rotation runbook, split keys) |
| 5 | Cloud account or platform access lost (billing, revoked keys, GitHub outage) [cost] | Errors everywhere at once | Depends on the service lost | None | Restore access | accepted risk |

## Layer 6: Observe and respond

| Layer | Failure | Detection | Visitor impact | Mitigation | Recovery | Proof |
| --- | --- | --- | --- | --- | --- | --- |
| 6 | Alerts reach nobody (no Alertmanager, rules not loaded, no contact point) | n/a | Outages last until someone looks | Rules, unit tests, dashboard and runbooks are in the repository | Load the rules, add one route | gap: SLO.md "How alerts reach Mitchell today" |
| 6 | Monitoring shares a failure domain with an origin and the runner | n/a | A Studio outage is invisible | None | External probe | gap: SLO.md, E3 |
| 6 | Burn alerts page on a quiet night (low traffic) | n/a | n/a | At least 5 errors in the last hour before a fast-burn page | n/a | `monitoring/alerts/blog-slo.rules.test.yml` (quiet-night case stays silent) |
| 6 | An outage does not fire the alert it should | n/a | Unnoticed outage | Rule unit tests for every alert | n/a | `promtool test rules monitoring/alerts/blog-slo.rules.test.yml` (Prometheus 3.17.0) |
| 6 | Slow or unreachable Loki holds visitors' requests | `BlogLogsDropped` | Before: every request waited for its log line to reach Loki (no timeout) | Log lines queued (1024) and shipped by one goroutine with a 2 s timeout; full queue drops and counts | Automatic | TestAsyncHookNeverBlocksTheCaller, TestLokiBlackholeDoesNotSlowLogging in `blog/loghook_test.go` |
| 6 | Metric labels explode (per path or per query) [cost] | Prometheus memory | n/a | Route templates only; page cache results are a fixed set | n/a | `blog/app.go` metricsMiddleware |
| 6 | Dashboard edited in Grafana and lost | n/a | n/a | The JSON in `monitoring/dashboards/` is the source of truth | Export and commit | `monitoring/README.md` |
| 6 | Runbook commands rot | Game day | Slower response | Runbooks name exact commands; drills in GAME-DAY.md | Fix the runbook | GAME-DAY.md (not run: needs the dev environment) |
| 6 | The only responder is unavailable | n/a | Outage lasts longer | The CDN and the page cache keep the site readable for days without action | n/a | accepted risk (personal site) |
