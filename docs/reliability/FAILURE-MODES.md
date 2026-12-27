# Failure modes

Every way mitchelletzel.com can fail that we know of, sorted into six layers.
Each row says how the failure is noticed, what the visitor sees, what limits the
damage, how it recovers, and what proves it (a test, a drill, a file reference,
an accepted risk, or a gap with a proposal). Companion documents: `SLO.md`
(targets and alerts), `runbooks/` (what to do), `CHAOS.md` (drill results),
`GAME-DAY.md` (drills that need the dev environment), `PRODUCTION-READINESS.md`
(the review checklist).

Items marked **(deploy PR)** ship in a separate pull request that changes the
deploy pipeline and compose files (sha-tagged images, `:previous`,
`rollback.sh`, `compose up --wait` **(deploy PR)**, log rotation, `GOMEMLIMIT **(deploy PR)**`, the smoke check
without gzip, the dashboard). Until that pull request is merged they are not in
production.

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

Rows for this layer come from the client and weather work (the terrain scene,
device tiers and the weather data path).

## Layer 2: Edge

The distributions cannot be read from this repository; where their settings
matter, the row says "unknown" and the proposal asks.

| Layer | Failure | Detection | Visitor impact | Mitigation | Recovery | Proof |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | Origin unreachable (container, host or origin TLS down) | None external; `BlogTargetDown` once rules are loaded | Cached pages keep serving (HTML `s-maxage` one year, static files immutable). Cache misses fail: the first visit after an invalidation, uncached paths (contact, realtor API), other edge locations. Right after a master deploy the edge is empty, so a broken origin then takes the whole site down | Long edge lifetime; container `restart: unless-stopped`. Origin failover between the Studio and GCP: unknown, no origin group described anywhere | Bring the origin back; no automatic failover is known | gap: E1, E2 (origin group, custom error pages). `blog/src/handlers/blog.handlers.go` HTMLCacheControl |
| 2 | Edge caches a broken page from the origin for a year | Deploy smoke check **(deploy PR)**: `/posts` without gzip must be complete and list an article | A bad page served to everybody until the next invalidation | Origin only stores complete 200 renders (single flight, buffered), degraded pages and error pages go out `no-store`, page responses carry `Vary: Accept-Encoding` | Fix or roll back, then invalidate `/*` | TestPageCache_* in `blog/pagecache_faults_test.go`; TestDataOutageDegradesAsDesigned in `blog/server_test.go`; `.github/workflows/studio-workflow.yml` plain_check **(deploy PR)** |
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
| 3 | Client without gzip gets a 200 with an empty body after a gzip client warmed the page (old cache stored live gzip headers next to a plain body) | Deploy smoke check without gzip **(deploy PR)** | Crawlers, link previews and uptime checks saw blank pages | Replaced: the page cache stores the plain body and an allow-listed set of headers, compresses after the cache, sends matching Content-Length | Fixed in code | TestPageCache_GzipWarmsThenPlainClient, TestPageCache_PlainWarmsThenGzipClient in `blog/pagecache_faults_test.go` (both failed on the old cache) |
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
| 4 | Article table missing or misnamed | `outcome="missing_table"`, `BlogArticleTableMissing`, deploy smoke check **(deploy PR)** (`/posts` must list an article) | Empty article list | Treated as a definite answer (no articles), logged at error level, not retried | Fix `ARTICLES` | TestMissingTableIsADefiniteAnswer; `.github/workflows/studio-workflow.yml` plain_check **(deploy PR)** |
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

Rows for this half come from the weather data path work (NWS, MRMS and the
weather disk cache).

## Layer 5: Host and deploy

| Layer | Failure | Detection | Visitor impact | Mitigation | Recovery | Proof |
| --- | --- | --- | --- | --- | --- | --- |
| 5 | Build fails (Go, React or Docker) | Red check, GitHub email | None: old containers keep serving | PR gate runs unit, integration and e2e tests; two build attempts; deploy needs the build | Fix forward or revert | `.github/workflows/studio-workflow.yml` studio-build and build-push |
| 5 | Self-hosted runner down | None: jobs wait for a runner | None at once; deploys, Dependabot merges and the weekly sync stop silently | `restart: unless-stopped`, ephemeral registration | Restart the runner on the Studio | gap: P9 |
| 5 | Deploy half done: Studio updated, GCP not | Red job | Origins run different builds; edge not invalidated | Fixed step order, stop on first failure | Rerun with force_deploy, or roll back the Studio | workflow deploy job |
| 5 | GCP step fails after removing the old container | Red job | GCP origin serves nothing until fixed | `set -e` stops before the removal when the load fails; the replaced image is now kept as `blog:previous` and the step checks the new container runs | `rollback.sh gcp` on the VM | `.github/scripts/rollback.sh`, `.github/docker-compose/ROLLBACK.md`; not executed here |
| 5 | Bad image deployed (builds, passes tests, wrong at runtime) | Health wait on the Studio deploys (`compose up --wait` **(deploy PR)**); smoke check without gzip on `/posts` | Bad pages until rollback; at the edge until the next invalidation | Sha-tagged images, `:previous` kept, newest five sha tags kept; one-command rollback | `.github/scripts/rollback.sh studio-prod`, then revert on master and invalidate | `.github/docker-compose/ROLLBACK.md`; not executed here (needs the hosts); before this change rollback meant a revert and a full pipeline run |
| 5 | Weekly develop to master sync ships an unreviewed change | Tests and e2e only | Whatever passed tests reaches production | Test gate on the PR | Revert on master | accepted until decided: the owner's token makes the merge job admin-merge it; gap: P7 |
| 5 | Two deploys at once, or a hung step holds the only runner | None | Interleaved deploys | None | Cancel the run | gap: P8 (concurrency group, timeouts) |
| 5 | GCP VM down | None external | Depends on the unknown CloudFront origin setup | `restart: unless-stopped`, 512 MB memory limit | Start the VM | gap: E1, P9 |
| 5 | Studio down (also hosts the runner and the monitoring) | None: the monitoring is on the same machine | Studio origin gone, deploys stop, nobody is told | `restart: unless-stopped` | Start the Studio | gap: external probe (SLO.md) |
| 5 | Host takes CPU away (shared machine, other workloads) [cap] | Latency burn alerts | Slower cache misses | Page cache hits cost little CPU; the CDN carries most traffic | Free the host | CHAOS.md (e) |
| 5 | Container memory limit reached [cap] | Restart count, `BlogMemoryHigh` | Requests in flight fail; restart | Bounded caches and queues keep the heap small; GCP sets `GOMEMLIMIT **(deploy PR)**=400MiB` under its 512 MB limit | Automatic restart | CHAOS.md (f): killed and restarted at 48 MiB under 50 connections; Studio has no limit (gap: P9) |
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
