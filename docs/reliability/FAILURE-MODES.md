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
