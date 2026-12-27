# Page latency burn (BlogPageLatencyBurnFast, BlogPageLatencyBurnSlow)

## Symptom

More page requests than the 1% budget take longer than 0.5 s at the origin.

Conventions used below: `prod` is the Studio production container
`blog-in-golang-master` (published on port 84 of the Studio), `dev` is
`blog-in-golang-develop` (port 85), `gcp` is `blog-in-golang` on the GCP VM.
Run Studio commands on the Studio, GCP commands on the VM over ssh.
`METRICS_TOKEN` is the scrape token (a GitHub secret, also in the Prometheus
scrape configuration).

## First checks

1. Where the time goes, per route (dashboard "p95 latency by route"):

       histogram_quantile(0.95, sum by (le, route) (rate(blog_http_request_duration_seconds_bucket{env="prod"}[10m])))

2. Is the page cache working? A low hit ratio means every request renders and
   calls DynamoDB:

       sum by (result) (rate(blog_page_cache_requests_total{env="prod"}[10m]))

   Many `miss` with few `hit`: the cache was purged or the process restarted
   often (check `docker inspect -f '{{.RestartCount}}' blog-in-golang-master`).

3. Is DynamoDB slow? Each call is capped at 2.5 s with retries:

       histogram_quantile(0.95, sum by (le, operation) (rate(blog_dependency_request_duration_seconds_bucket{env="prod"}[10m])))

4. Is the host starved? `uptime` and `docker stats --no-stream blog-in-golang-master`.
   The Studio is shared with other workloads.

## Mitigation

- DynamoDB slow: pages are served from the page cache for an hour, and stale for
  up to seven days when a re-render fails, so warm pages stay fast. Nothing to
  change in the server; see [dynamodb.md](dynamodb.md) for the dependency.
- Host starved: stop the competing workload, or let the CDN carry the traffic
  (it already serves most visits).
- Slow after a deploy: roll back (below) and compare.

## Rollback

See [Rollback](README.md#rollback) in the runbook index.

## Escalation

Mitchell Etzel owns the site and every host it runs on. Tell him with the alert
name, the time it started, what the first checks showed and what you changed.
Anything that touches DNS, CloudFront, ACM, the AWS account or the GCP project
is his to change.
