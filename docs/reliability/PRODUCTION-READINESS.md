# Production readiness review

A checklist in the style of a production readiness review for
mitchelletzel.com. Every item is marked:

- **done**, with the evidence (a test in `blog/`, a drill in `CHAOS.md`, or a
  file);
- **gap**, with the proposal that closes it (list at the end);
- **n/a**, with the reason.

Nothing is marked done without a test, a drill result or a file reference.
Failure rows referenced here are in `FAILURE-MODES.md`.

Items marked **(deploy PR)** ship in a separate pull request that changes the
deploy pipeline and compose files (sha-tagged images, `:previous`,
`rollback.sh`, `compose up --wait`, log rotation, `GOMEMLIMIT`, the smoke check
without gzip, the dashboard). Until that pull request is merged they are not in
production.

## 1. Ownership

| Item | State | Evidence or proposal |
| --- | --- | --- |
| A named owner for the service, the hosts and the cloud accounts | done | Mitchell Etzel; `runbooks/README.md` escalation sections |
| An on-call rotation | n/a | Personal site, one person. The CDN lifetime and the page cache are designed to keep the site readable for days without action (`FAILURE-MODES.md` layer 6, last row) |
| Runbooks for every alert | done | `runbooks/` (one page per alert, linked from each rule's `runbook` annotation in `monitoring/alerts/blog-slo.rules.yml`) |

## 2. Service level objectives

| Item | State | Evidence or proposal |
| --- | --- | --- |
| SLIs defined from metrics that exist | done | `SLO.md`; metrics in `blog/app.go`, `blog/server.go`, `blog/src/pagecache` |
| SLOs with numbers and windows | done | `SLO.md`: availability 99.5%, home page 99.9%, latency 99% under 0.5 s, completeness 99%, 30 days |
| Error budget policy | done | `SLO.md` "Error budget policy" |
| Burn-rate alerts, tested | done | `monitoring/alerts/blog-slo.rules.yml`; `promtool check rules` (28 rules) and `promtool test rules` pass (Prometheus 3.17.0) |
| Alerts reach a person | gap | P15 |
| Edge (CDN, DNS) availability measured | gap | P15 (external probe), E3 |

## 3. Capacity

| Item | State | Evidence or proposal |
| --- | --- | --- |
| Load test with latency percentiles and resource peaks | done | `CHAOS.md` load section (sustained and burst, p50/p95/p99, goroutines, memory, file descriptors) |
| Memory bounded by design | done | Page cache 128 pages or 16 MiB (TestManyDistinctPathsStayBounded); log queue 1024 lines (TestAsyncHookNeverBlocksTheCaller); request bodies capped (TestBodyLimits) |
| Connections bounded | done | Server timeouts (TestNewServerLimits); drain on stop (TestServeDrainsInFlightRequestsOnShutdown) |
| Container limits | GCP: `mem_limit` done, `GOMEMLIMIT` **(deploy PR)**; gap for the Studio | GCP `mem_limit: 512m` and `GOMEMLIMIT=400MiB` in `.github/docker-compose/gcp.master.yml` (48 MiB was too small: CHAOS.md (f)); Studio containers have no memory limit (proposal P9 covers host alerting; a limit is a one-line compose change left to Mitchell because the Studio is shared) |
| Capacity rows | done | Rows tagged [cap] in `FAILURE-MODES.md` layers 3 and 5 |

## 4. Dependencies

| Item | State | Evidence or proposal |
| --- | --- | --- |
| Every dependency listed with its failure behaviour | done | `FAILURE-MODES.md` layer 4a (DynamoDB, S3, local files); layer 4b (weather) by its owner |
| Timeouts on every outbound call | done | DynamoDB: 2.5 s per page, 1 s per attempt (TestArticlePanels_BlackholeEndsAtTheCallersDeadline); contact, auth, listings: request-scoped 2.5 s; S3 upload: 30 s; Loki: 2 s (TestLokiBlackholeDoesNotSlowLogging) |
| Bounded retries with backoff and jitter | done | SDK standard retryer, 3 attempts, max backoff 400 ms (TestArticlePanels_ThrottledThenRecovers, TestArticlePanels_PersistentErrorsGiveUpAfterMaxAttempts) |
| The core page works without the dependency | done | Home page renders with DynamoDB down (TestDataOutageDegradesAsDesigned) |
| Degraded mode is designed, not accidental | done | Stored pages served stale (TestDataOutageServesStalePage); without a copy, `/posts`, article and category pages answer 503 with `Retry-After` and a designed page (P13, done); nothing negative cached |
| Fault-injection tests in CI for the dependency | done | `blog/src/models/articles_test.go` with the fake endpoint in `blog/src/ddbfake` (no network, no AWS) |
| Local drills against the real binary | done | `CHAOS.md` (a) to (g); `blog/dev/cmd/fakeaws`, `blog/dev/cmd/loadgen` |

## 5. Failure modes

| Item | State | Evidence or proposal |
| --- | --- | --- |
| A failure-mode table that covers the system without overlap | done | `FAILURE-MODES.md`: six layers with boundaries and classification rules |
| Every row has a test, a drill, an accepted risk or a gap | done | Proof column in `FAILURE-MODES.md` |
| Known page cache faults fixed with regression tests | done | Three faults reproduced with failing tests on the old cache, then fixed (`blog/pagecache_faults_test.go`) |
| Game day for the shared dev environment | gap (written, not run) | `GAME-DAY.md`; needs Mitchell's go because it touches the service machine |

## 6. Deploy and rollback

| Item | State | Evidence or proposal |
| --- | --- | --- |
| Every change tested before production | done | PR gate `studio-build` (unit, integration, e2e) in `.github/workflows/studio-workflow.yml` |
| Post-deploy check that fails the job on a broken page | **(deploy PR)** | Smoke check without gzip: `/posts` must be complete, uncompressed and list an article (develop and master steps) |
| Health wait before the deploy is declared done | **(deploy PR)**, not executed against the hosts | `compose up --wait --wait-timeout 120` on the Studio deploys; GCP checks the container runs |
| Previous version kept; rollback is one command | **(deploy PR)**, not executed against the hosts; today: revert and redeploy (runbooks/README.md) | Sha tags, `:previous`, `.github/scripts/rollback.sh`, `.github/docker-compose/ROLLBACK.md` |
| Graceful shutdown inside the stop timeout | done | 8 s drain under Docker's 10 s default (TestRunHandlesSIGHUPAndSIGTERM; CHAOS.md (a)) |
| Start-up fails fast on bad configuration | done | TestLoadConfig, TestRunFailsFastOnBadConfig, TestNewEngineTemplateFailures |
| Canary before production | gap | P5 |
| The PR gate gives a true answer when the runner host is busy | gap | P16. On 2026-12-27 the `studio-build` check of PR #1079 failed twice. The Chromium projects passed, then every mobile WebKit test stalled until the job was killed (exit 137) while the shared host was heavily loaded. A red gate caused by load also blocks Dependabot auto-merges |
| Unreviewed changes cannot reach production | gap | P7 |
| Deploys cannot overlap; steps time out | gap | P8 |

## 7. Observability

| Item | State | Evidence or proposal |
| --- | --- | --- |
| Request rate, errors by route class, latency histogram | done | `blog_http_requests_total`, `blog_http_request_duration_seconds` (route templates, fixed buckets) |
| Cache, dependency, panic, build and log-delivery metrics | done | `blog_page_cache_*`, `blog_dependency_*`, `blog_panics_total`, `blog_build_info`, `blog_log_entries_dropped_total` (TestPageRoutes_HEADVaryAndMetrics, TestPanicGives500PageAndServerKeepsServing) |
| Dashboard as code | **(deploy PR)** (CI provisions Grafana from master, so the JSON ships with the deploy changes) | `monitoring/dashboards/blog.json` rows "SLOs", "Page cache and dependencies", "Process resources" |
| Structured logs without secrets | done | JSON access log with path (no query), route, status, latency (`blog/app.go`); AWS errors only in logs |
| Telemetry cannot slow requests | done | TestLokiBlackholeDoesNotSlowLogging |
| Alert routing | gap | P15 |

## 8. Security

Rows tagged [sec] in `FAILURE-MODES.md`. Summary:

| Item | State | Evidence or proposal |
| --- | --- | --- |
| No response shared across sessions by a cache | done | TestSessionRequestsBypassTheCache, TestOnlyCleanSuccessesAreStored, TestStoredHeadersAreAllowListed |
| Request size and slow-client limits | done | TestBodyLimits, TestNewServerLimits |
| Error detail never shown to visitors | done | TestDataOutageDegradesAsDesigned; contact form generic message |
| Metrics endpoint protected | done | TestMetricsAuth_TokenSet; start-up warning when open in prod |
| Bounded cache keys | done | TestPageCache_QueryStringDoesNotCreateEntries |
| Unauthenticated image upload and a hard-coded listing key | gap | Tracked on its own security card; not changed here |
| Certificate expiry monitoring (edge and origin) | gap | E3, P10 |
| Secrets rotation procedure, key separation | gap | P11 |
| Registry authentication | gap | P12 |

## 9. Data

| Item | State | Evidence or proposal |
| --- | --- | --- |
| Corrupt or partial data cannot take a page down | done | TestArticlePanels_MalformedItemsAreSkipped |
| The résumé page does not depend on a database | done | Reads `blog/data/resume.json` from the image; TestDataOutageDegradesAsDesigned |
| Backups of the article table | n/a here | The articles are generated from `daemon/articles` in git and written by CI; the table can be rebuilt from the repository |
| Backup of the origin certificate directory | gap | P10 |

## 10. Cost

| Item | State | Evidence or proposal |
| --- | --- | --- |
| Request floods cannot multiply database cost without limit | gap | Uncached 404 URLs each cost one DynamoDB call: P14 |
| CDN offload | done | One-year edge lifetime for HTML and static files (`blog/src/handlers/blog.handlers.go`, `blog/app.go`) |
| Metric cardinality fixed | done | Route templates and fixed label sets (`blog/app.go`, `blog/src/pagecache`) |

## Proposals

Repository-only changes are already in this branch (marked "in branch"); the
rest need Mitchell, a host, or a cloud account.

| Id | Change | Risk | State |
| --- | --- | --- | --- |
| P1 | Sha-tagged images, `:previous` kept, `rollback.sh`, ROLLBACK.md | Low; default behaviour unchanged; not executed against the hosts | deploy PR |
| P2 | Smoke check without gzip that requires a complete `/posts` with an article link | False failure if `/posts` ever lists no articles on purpose | deploy PR |
| P3 | `compose up --wait` on Studio deploys | Needs Compose 2.1 or later on the runner | deploy PR |
| P4 | Container log rotation (3 x 10 MB) | Negligible | deploy PR |
| P5 | Canary: run the new image on a spare port, smoke it, then recreate prod | Needs a port and runner network access | written |
| P6 | Build amd64 and deploy GCP before the arm64 registry push | Step reorder in the production path | written |
| P7 | Stop admin-merging owner PRs (the weekly sync): merge job only for `dependabot[bot]`, or a required reviewer environment | Weekly sync then needs a click | written; touches the Dependabot job and the sync workflow |
| P8 | `concurrency` group and `timeout-minutes` on build and deploy jobs | Low | written |
| P9 | Alerts for runner down, GCP disk, Studio container health; memory limit on the Studio containers | Host changes | written |
| P10 | Nightly backup of the certmagic directory; TLS expiry probe on the origin name | Host changes | written |
| P11 | Split the AWS key by use (runtime, CDN invalidation, CI); rotation runbook; pinned ssh host key; keys not on the ssh command line | AWS and runner changes | written |
| P12 | Registry authentication and a retention policy that keeps sha and previous tags | Host change | written |
| P13 | Handler-level "temporarily unavailable" state: 503 with Retry-After for `/posts`, article and category pages during an outage; 7 existing handler tests made hermetic with the fake endpoint and their assertions updated; the credential leak in `TestAuthResponse_BadPassword` (and the same leak in `TestCreateDynamoDBClient_Success`) fixed with `t.Setenv` | Approved by Mitchell ("go on all", 2026-12-27) | done |
| P14 | Cache the article list in the models for 60 s (single flight), so 404 floods cost at most one scan a minute | Article edits show up a minute later at the origin | written |
| P15 | Load `monitoring/alerts/blog-slo.rules.yml` in Prometheus (or as Grafana alert rules); one notification route (page to phone, ticket to email); one external uptime and TLS probe that does not run on the Studio | Changes outside this repository | written |
| P16 | Keep the e2e gate reliable on the shared self-hosted runner host. Options: (a) per-project timeouts and fewer workers when the host is loaded; (b) WebKit as a smoke set on pull requests, with the full matrix nightly; (c) a `concurrency` group so only one `studio-build` runs at a time (with P8); (d) CPU and memory reservations for the runner container | (a) slower runs; (b) a WebKit-only bug can reach develop and is found the next night; (c) queued pull requests wait longer; (d) less capacity for other work on the host | written; proposal only |
| E1 | CloudFront origin group: GCP primary, Studio secondary, fail over on 5xx | Two origins can serve different builds for a while | written |
| E2 | Custom error responses with a short error-caching time; optionally `stale-if-error` on HTML | Distribution change | written |
| E3 | External probes: public site, origin name, TLS expiry for both names, domain expiry; ACM expiry alarm | New probe or AWS resources | written |
| E4 | Fail the master deploy when `DISTRIBUTION_ID1` is empty; wait for the invalidation to complete before the smoke check | Needs `cloudfront:GetInvalidation` | written |
| E5 | Route53 health check and DNS failover (only without E1) | Cost, TTLs | written |
| E6 | Cache policy review: honour origin `s-maxage`, bypass `no-cache` paths, normalise Accept-Encoding, short error caching | Distribution change | written |
