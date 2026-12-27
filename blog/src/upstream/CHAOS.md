# Chaos injector (dev preview only)

`UPSTREAM_CHAOS` makes calls to NOAA/NWS fail on purpose, so the weather
readout and the metrics can be watched under failure. It is meant for the
dev preview. It cannot be switched on in any production build.

## Three safeguards

1. **Build tag.** The injector is in `chaos.go` with `//go:build chaos`. A
   normal build contains a stub (`chaos_stub.go`) that only logs, at Error,
   `UPSTREAM_CHAOS ignored: binary built without the chaos tag` when the
   variable is set, and does nothing else. No build line in the Dockerfile or
   the workflows passes `-tags`; a test (`TestNoGoBuildLineUsesTags`) fails
   if one ever does.
2. **ENV_NAME must be exactly `dev`.** The raw value is read. An empty value
   is refused, even though `app.go` treats an empty `ENV_NAME` as `dev` for
   logging. `prod`, `gcp`, `preview`, `DEV` and every other value are
   refused with an Error log line.
3. **Loud when active.** On start, and at every 100th injected fault, the log
   gets a Warn line `CHAOS ACTIVE: upstream faults injected, not real
   behaviour` with the configuration. `/metrics` shows
   `blog_upstream_chaos_injected_total{source,fault}`.

## Run it

```sh
cd blog
go build -tags chaos -o /tmp/x .
ENV_NAME=dev UPSTREAM_CHAOS='nws-obs:latency=3s,error=0.5;mrms-ral:corrupt=1;nws-grid:status=503;*:hang=1' /tmp/x
```

Delete `/tmp/x` afterwards. Never copy that binary into an image.

## Configuration

`<source>:<option>=<value>,<option>=<value>;<source>:...`

`<source>` is a source name (`nws-obs`, `nws-grid`, `mrms-list`, `mrms-ral`,
`mrms-pflag`) or `*` for every source without its own rule. A named rule
replaces `*` for that source; the two are not merged. A bad configuration is
refused as a whole (Error log, nothing injected).

| Option | Meaning |
| --- | --- |
| `latency=3s` | wait this long before the call (ends early if the request is cancelled) |
| `error=0.5` | probability of a refused connection, no request sent |
| `status=503` | answer every call with this status, no request sent |
| `hang=1` | probability of headers followed by a body that never ends (the call ends at its timeout) |
| `reset=1` | probability of half the real body, then a connection reset |
| `corrupt=1` | probability of the real body with flipped bytes, or cut short |

When several apply, the order is: latency, error, status, hang, then reset or
corrupt on the real answer.

The fetch layer treats injected faults like real ones: backoff, the breaker
after 5 failures, stale data up to `MaxStale`, and the same
`blog_upstream_errors_total` and log lines. Tests:
`go test -tags chaos ./src/upstream/...`.

## Replay (no network)

`UPSTREAM_CHAOS_REPLAY=<dir>` (only with the chaos build, `ENV_NAME=dev` and a
valid `UPSTREAM_CHAOS`) replaces the network with saved bodies: every call is
answered from `<dir>/<source>--<key>.body`, the layout of the weather disk
cache, so a copy of a cache directory works as is. With several keys for a
source, the key named in the URL wins (`ral` and `pflag` also match their MRMS
product names). A request without a saved body fails like a refused
connection; nothing reaches NOAA. Faults apply on top of the replayed answers.
Test: `TestChaosReplayAnswersFromSavedFilesOnly`.

## Chaos walk

`blog/dev/chaos/walk.mjs` runs a list of scenarios against a private server on
127.0.0.1 (default port 8146), each with its own copy of a weather cache, and
records what the page showed (screenshot, `data-world-wx`, readout), the
`/api/weather` status and answer time, and the `blog_upstream_*` metrics:

```
(cd blog && go build -tags chaos -o /tmp/blog-chaos .)
CHAOS_SAMPLES=<cache dir copy> CHAOS_CACHE=<cache dir copy> \
ARTICLES_FIXTURE=<articles.json> LISTINGS_FIXTURE_DIR=<realtor/test-data> \
  node blog/dev/chaos/walk.mjs /tmp/blog-chaos /tmp/chaos-out
rm /tmp/blog-chaos
```

It refuses to start without the article and listing fixtures, so it never
talks to AWS. Results: `<out>/table.md`, `<out>/results.json`, one PNG per
scenario.
