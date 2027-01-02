# Weather data (BlogWeatherStale, BlogWeatherSourcesFailing)

## Symptom

- BlogWeatherStale: for 30 minutes, the newest station observation
  (`source="nws-obs"`) was more than an hour old each time a snapshot build
  looked it up. Visitors see old weather, or none once it is past two hours
  (the page hides data older than 15 minutes).
- BlogWeatherSourcesFailing: for 15 minutes, every weather source asked in the
  last half hour failed or was held back by its backoff or open breaker, at
  least three of them, and none answered. The GitHub PR count is not counted.

The page itself stays up: the résumé and the scene render, and the scene uses
its last good weather until that ages out. Both alerts are tickets.

Nothing polls upstream. A build runs only when a visitor asks for
`/api/weather`, so both alerts need lookups in their window and stay silent on
a quiet night. After more than 10 minutes without visitors, the first request
waits up to 5 s for a fresh build (`idleAge`, `idleBudget` in
`blog/src/weather/service.go`).

Conventions as in [panics.md](panics.md).

## First checks

1. Which sources fail and how:
   `sum by (source, result) (increase(blog_upstream_calls_total{env="prod",result!~"ok|not_modified"}[30m]))`.
   `error` is a failed call, `invalid` a body that did not decode,
   `backoff` and `breaker` are calls we held back, `ceiling` the hourly cap.
2. How old the data is: `blog_upstream_data_age_seconds{env="prod",source="nws-obs"}`
   (set at each lookup, so read it together with
   `increase(blog_upstream_cache_total{env="prod",source="nws-obs"}[10m])`).
3. The reasons: `upstream call failed` lines carry the source, the error and
   the retry delay.

       docker logs --since 1h blog-in-golang-master 2>&1 | grep '"msg":"upstream call failed"' | tail -20

4. Is it them or us: every source failing at once with DNS or connect errors
   points at the host's network; one host name failing points at the provider.

## Mitigation

- Provider outage or late publishing (NWS sometimes runs 60 to 90 minutes
  late): nothing to do. The backoff and the breaker keep our calls under the
  hourly ceilings, and the data comes back with the first good answer.
- Host network: fix the host; the breakers close by themselves after the
  first good answer.
- One source answers with a new format (`invalid` for that source only):
  turn that piece off with its switch (`WEATHER_SMOKE`, `WEATHER_FIRES`,
  `WEATHER_FLOW`, `WEATHER_SNOW`, `WEATHER_GOES` set to `off`) in the compose
  file and redeploy, then fix the decoder.

## Rollback

Not usually a rollback case. If it started with a deploy (a changed source,
decoder or interval), `.github/scripts/rollback.sh studio-prod`.

## Escalation

Tickets only. Weather never takes the page down; see FAILURE-MODES.md,
Layer 4b.
