# Runbooks

One page per alert in `monitoring/alerts/blog-slo.rules.yml`. Every page has the
same parts: symptom, first checks with exact commands, mitigation, rollback,
escalation.

| Alert | Runbook |
| --- | --- |
| BlogPageAvailabilityBurnFast, BlogPageAvailabilityBurnSlow | [page-availability.md](page-availability.md) |
| BlogPageLatencyBurnFast, BlogPageLatencyBurnSlow | [page-latency.md](page-latency.md) |
| BlogTargetDown | [target-down.md](target-down.md) |
| BlogDynamoDBFailing, BlogArticleTableMissing, BlogPagesDegraded | [dynamodb.md](dynamodb.md) |
| BlogPanics | [panics.md](panics.md) |
| BlogMemoryHigh | [resources.md](resources.md) |
| BlogLogsDropped | [logs-dropped.md](logs-dropped.md) |
| BlogDemoWritesRefused | [demo-writes.md](demo-writes.md) |
| BlogWeatherStale, BlogWeatherSourcesFailing | [weather.md](weather.md) |

Useful everywhere:

    # What the public sees (no gzip, the way a crawler asks):
    curl -s -o /dev/null -w '%{http_code} %{size_download} B %{time_total} s\n' https://mitchelletzel.com/posts
    # Which page cache path served it (hit, miss, stale, degraded):
    curl -s -D - -o /dev/null http://127.0.0.1:84/posts | grep -i -E '^(HTTP|x-page-cache|cache-control)'
    # Server metrics that matter (on the Studio):
    curl -s -H "Authorization: Bearer $METRICS_TOKEN" http://127.0.0.1:84/metrics \
      | grep -E '^blog_(page_cache|upstream|panics|log_entries|build_info)'
    # Errors in the last 30 minutes:
    docker logs --since 30m blog-in-golang-master 2>&1 | grep '"level":"error"' | tail -20
    # Purge the page cache without a restart:
    docker kill -s HUP blog-in-golang-master
    # Roll back to the image that ran before the last deploy:
    .github/scripts/rollback.sh studio-prod      # see .github/docker-compose/ROLLBACK.md
