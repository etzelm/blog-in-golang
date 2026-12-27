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
    # Roll back: see "Rollback" below.

## Rollback

Every runbook's rollback step points here.

Today: the hosts keep only the image that is running (`:latest`, `:develop`
and `blog:latest` on GCP are overwritten by each deploy), so there is no
one-command rollback. Revert the bad commit (on develop, then master for
production) and let CI build and deploy it, or run the workflow by hand
(`workflow_dispatch`, input "force") on the branch after the revert. Expect a
full build and deploy. If the bad build reached the CDN, invalidate `/*` once
the origin is good.

After the deploy PR lands **(deploy PR)**: every deploy also keeps the image
it replaced as `:previous` and a `sha-<12>` tag per build, and
`.github/scripts/rollback.sh studio-prod` (or `studio-dev`, or `gcp` on the
VM) puts the previous image back in one command; see
`.github/docker-compose/ROLLBACK.md` in that pull request. Revert the bad
commit afterwards, otherwise the next deploy ships it again.
