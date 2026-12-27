# Local chaos drills and load test

These experiments ran once, for this review, against the real server binary
built from this branch, on one developer machine, with
`blog/dev/cmd/fakeaws` standing in for DynamoDB and S3 and
`blog/dev/cmd/loadgen` generating load. Nothing touched a shared or
production service. The machine was shared and busy (load average 21 to 34),
so every timing is an upper bound. Repeatable fault-injection tests for the
same paths run in CI; see the Proof column in `FAILURE-MODES.md`.

Code facts the drills rely on: DynamoDB budget 2.5 s per page, 1 s per attempt,
3 attempts, backoff up to 400 ms (`blog/src/models/articles.go`); shutdown
grace 8 s (`blog/server.go`).

Faults are set on the fake with
`curl -X POST 'http://127.0.0.1:<fake port>/_fault?mode=ok|blackhole|throttle&latency=<d>&fail_first=<n>'`.
`kill -HUP <server pid>` empties the page cache, so a drill can start cold.

## Load test

URL mix, cycled: `/ /posts /article/2..5 /robots.txt /healthz /metrics`.
Peaks were sampled from `/metrics` during each run.

| Run | Requests | req/s | p50 | p95 | p99 | max | Errors | Peak goroutines | Peak RSS | Peak fds |
|---|---|---|---|---|---|---|---|---|---|---|
| 20 connections, 30 s, warm | 320303 | 10674 | 1.39 ms | 4.80 ms | 8.06 ms | 75.9 ms | 0 | 58 | 224 MiB | 38 |
| 200 connections, 5 s, warm | 48976 | 9720 | 13.5 ms | 60.3 ms | 128 ms | 337 ms | 0 | 408 | 258 MiB | 227 |
| cold cache, 300 ms upstream, 20 connections, 15 s | 111128 | 7407 | 1.64 ms | 7.73 ms | 13.5 ms | 618 ms | 0 | 75 | 258 MiB | 37 |
| cold cache, 300 ms upstream, 200 connections, 5 s | 44007 | 8790 | 12.5 ms | 75.6 ms | 128 ms | 652 ms | 0 | 435 | 259 MiB | 262 |
| container, no limits, 20 connections, 8 s | n/a | 5705 | 3.19 ms | n/a | 8.6 ms | n/a | 0 | n/a | 113 MiB | n/a |

Reading: no errors and no panics. Goroutines and file descriptors follow the
number of connections (about 2 and 1.2 per connection) and fall back after
each run, so nothing leaks. With a cold cache the 300 ms upstream cost is
paid about once per page, not once per request. The RSS on the bare host
includes a large access log stream at 10k requests per second; the same
server in a container used 113 MiB.

## Experiments

Each one is written as hypothesis, steady state, injection, observation,
result, and fix or accepted risk.

### (a) SIGTERM in the middle of a request
- Hypothesis: the request in flight completes and the process exits 0 within the 8 s grace.
- Steady state: server up, fake latency 0.
- Injection: cold cache, fake latency 2 s, request `/article/2`, `kill -TERM` 0.7 s later. Variant: latency 800 ms, SIGTERM after 0.5 s.
- Observation: log "shutting down: draining in-flight requests", then "shutdown complete"; exit 0 after 2.1 s; a new connection during the drain was refused. The client got its answer (a degraded 404 with `no-store`, because each upstream call took longer than the 1 s attempt limit). Variant: client got 200 after 1.6 s, exit 0 after 1.6 s.
- Result: confirmed.
- Fix or accepted risk: none needed. The 404 was the outage answer of row "An outage answered as not found"; since P13 was applied (after this drill) the same request answers 503 with `Retry-After` (TestPagesAnswer503WhileArticlesUnavailable).

### (b) SIGKILL in the middle of a request
- Hypothesis: the client sees a failed connection and Docker restarts the process.
- Injection: as (a) with `kill -KILL`.
- Observation: exit status 137; client got an empty reply after 0.8 s. In (f) Docker restarted the killed container 7 times under `restart: unless-stopped` and `/healthz` answered each time.
- Result: confirmed.
- Fix or accepted risk: accepted. Requests in flight are lost and the page cache starts empty. The Studio compose files have a `/healthz` healthcheck; the GCP compose file has none, and a Docker healthcheck only marks a container unhealthy, it does not restart it.

### (c) DynamoDB blackhole
- Hypothesis: stored pages keep being served; with an empty cache pages come back degraded and uncached within about 2.5 s; the home page renders.
- Steady state: `/ /posts /article/2 /category/Technology` warm.
- Injection: fault `mode=blackhole`; requests; SIGHUP; requests; `mode=ok`.
- Observation: warm pages 200 from the cache in under 1 ms. Cold: `/` and `/posts` 200 `no-store` degraded in 2.5 s with the page shell; `/article/2` and `/category/Technology` 404 `no-store` degraded in 2.5 s; `/healthz` 200 in under 1 ms. Upstream timeouts counted per operation; no panics. After `mode=ok` the next request rendered and was stored; no degraded page was kept.
- Result: confirmed for timing, caching and the home page. Article and category pages answered 404 during this drill; P13, applied afterwards, makes `/posts`, article and category pages answer 503 with `Retry-After` (covered by tests and `web/e2e/outage.spec.js`, not re-run as a drill).

### (d) DynamoDB latency 1.5 s and throttling
- Hypothesis: latency stays bounded and the server recovers at once.
- Injection: cold cache each time; latency 1.5 s; 10 parallel cold `/article/4`; throttle the first 2, then the first 5 calls; `mode=ok`.
- Observation: 1.5 s is above the 1 s attempt limit, so pages came back degraded in 2.5 s. The 10 parallel requests: one answered in 2.5 s, the other nine in 5.0 s, because waiters behind a failed render each rendered again. Throttling of 2 calls was absorbed by retries (200 in 0.38 s); 5 calls gave one degraded page, then normal pages. After `mode=ok` hits took 1 to 2 ms.
- Result: confirmed (bounded, recovers). Finding: the 5 s waiters.
- Fix: waiters now share the failed render's result (the stale page, or the degraded `no-store` page) instead of rendering again: TestWaitersShareTheLeadersOutageResponse, TestWaitersShareTheStalePageWhenTheLeaderFails in `blog/src/pagecache/pagecache_test.go`, both failing on the code that ran this drill. Not re-run as a drill.

### (e) CPU starvation (container with `--cpus=0.1`)
- Hypothesis: slower, no errors, `/healthz` keeps answering.
- Observation: 20 connections: 190 req/s, p50 99 ms, p99 384 ms, all 200. 100 connections: 234 req/s, p99 1.5 s, max 2.0 s, all 200. `/healthz` under load 70 to 82 ms. RSS 45 to 51 MB. No restart.
- Result: confirmed. Throughput about 30 times lower, no errors.
- Accepted risk.

### (f) Memory limit (container with `--memory=48m`)
- Hypothesis: the server fits in 48 MiB, or it is killed and restarted.
- Observation: idle RSS 30 MB. Under 50 connections RSS reached the limit, the container was killed for memory (exit 137) and restarted 7 times; most requests in that run failed. It recovered by itself afterwards.
- Result: refuted for 48 MiB; restart confirmed.
- Fix or accepted risk: 48 MiB is too small. The GCP container keeps its 512 MB limit and sets `GOMEMLIMIT=400MiB` with the deploy PR, so the Go runtime collects harder before the kernel kills it. The Studio containers have no limit (proposal P9). The cause of the 54 MB peak at 50 connections was not isolated.

### (g) Network delay and loss (`tc netem` inside the drill container)
- Hypothesis: cold pages slower but complete.
- Injection: 150 ms delay and 25% loss on the container's interface.
- Observation: cold article pages 1.2 to 3.3 s, all 200; upstream calls all succeeded (TCP retransmits fit inside the 1 s attempt limit); no warnings.
- Result: confirmed. Heavier loss would behave like (d).
- Accepted risk.

### (h) Clock jump: not run
Changing the clock of a shared machine is not allowed here. Cache ages are
differences of `time.Now` values, which Go measures with the monotonic clock;
expiry and staleness are tested with an injected clock in
`blog/src/pagecache`.

### (i) Disk full: not applicable to this branch
The server writes no files except certmagic certificate storage in HTTPS
mode. A full disk there stops certificate renewal, not request handling
(layer 5 row "Disk full on a host"). Not tested.
