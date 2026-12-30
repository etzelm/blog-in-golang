# Page availability burn (BlogPageAvailabilityBurnFast, BlogPageAvailabilityBurnSlow)

## Symptom

Page requests (`/`, `/posts`, `/article/:id`, `/category/:c`) answer 5xx at the
origin often enough to spend the monthly error budget early. Fast: 2% of the
month's budget in an hour. Slow: the budget will be gone before the month ends.

Conventions used below: `prod` is the Studio production container
`blog-in-golang-master` (published on port 84 of the Studio), `dev` is
`blog-in-golang-develop` (port 85), `gcp` is `blog-in-golang` on the GCP VM.
Run Studio commands on the Studio, GCP commands on the VM over ssh.
`METRICS_TOKEN` is the scrape token (a GitHub secret, also in the Prometheus
scrape configuration).

## First checks

1. Is the public site up, and with full pages?

       curl -s -o /dev/null -w '%{http_code} %{size_download} B\n' https://mitchelletzel.com/
       curl -s -o /dev/null -w '%{http_code} %{size_download} B\n' https://mitchelletzel.com/posts

2. Which routes and which origin fail (Prometheus or the dashboard row "Traffic"):

       sum by (env, route, status) (rate(blog_http_requests_total{status=~"5.."}[10m]))

3. Did a deploy just happen? Compare the version with the last commit on master:

       curl -s -H "Authorization: Bearer $METRICS_TOKEN" http://127.0.0.1:84/metrics | grep blog_build_info

4. Errors and panics in the logs:

       docker logs --since 30m blog-in-golang-master 2>&1 | grep -E '"level":"error"|panic' | tail -30

5. Is a dependency down? `blog_dependency_requests_total` by outcome, or go to
   [dynamodb.md](dynamodb.md). Note that a DynamoDB outage alone does not cause
   5xx: pages degrade (see completeness).

## Mitigation

- A 5xx from every page right after a deploy: roll back (below).
- 5xx from one origin only: the other origin keeps serving cache misses if the
  CDN fails over; restart the broken container
  (`docker restart blog-in-golang-master`) and watch the rate.
- Panics: see [panics.md](panics.md).
- The CDN keeps serving cached pages for up to a year (`s-maxage`; the
  home page through `stale-if-error`), so most
  visitors are fine while you work; avoid an invalidation (`/*`) until the
  origin is healthy, because it empties the edge cache.

## Rollback

    .github/scripts/rollback.sh studio-prod            # back to :previous
    .github/scripts/rollback.sh studio-prod sha-<12>   # or a known good commit
    # GCP, on the VM in the compose directory:
    DOCKER=<docker path> ./rollback.sh gcp

Then revert the bad commit on master, otherwise the next deploy ships it again.
If the bad build reached the CDN, invalidate `/*` once the origin is good.

## Escalation

Mitchell Etzel owns the site and every host it runs on. Tell him with the alert
name, the time it started, what the first checks showed and what you changed.
Anything that touches DNS, CloudFront, ACM, the AWS account or the GCP project
is his to change.
