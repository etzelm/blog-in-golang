# Article source failing (BlogDynamoDBFailing, BlogArticleTableMissing, BlogPagesDegraded)

## Symptom

DynamoDB calls fail, time out, or the article table does not exist. Visitors
still get the résumé home page. Article pages come from the page cache when a
copy exists (fresh for an hour, stale for up to seven days); otherwise `/posts`,
article and category pages answer `503 Service Unavailable` with
`Retry-After: 60` and a "temporarily unavailable" page that links to the
résumé, all with `Cache-Control: no-store` so the CDN does not keep them. An
article that really does not exist still answers 404 once DynamoDB answers.
During the outage the availability SLO burns (503 is a 5xx), so expect
`BlogPageAvailabilityBurnFast` alongside this alert; this runbook is the one to
follow for both.

Conventions used below: `prod` is the Studio production container
`blog-in-golang-master` (published on port 84 of the Studio), `dev` is
`blog-in-golang-develop` (port 85), `gcp` is `blog-in-golang` on the GCP VM.
Run Studio commands on the Studio, GCP commands on the VM over ssh.
`METRICS_TOKEN` is the scrape token (a GitHub secret, also in the Prometheus
scrape configuration).

## First checks

1. Outcome of the calls by operation:

       sum by (env, operation, outcome) (rate(blog_dependency_requests_total{dependency="dynamodb"}[10m]))

   `timeout`: DynamoDB slow or unreachable (network, region outage).
   `error`: throttling after retries, rejected or expired credentials, or a bad
   request. `missing_table`: the `ARTICLES` table name is wrong or the table was
   deleted.

2. The error text (the visitor never sees it, the log has it):

       docker logs --since 30m blog-in-golang-master 2>&1 | grep -E 'unavailable|does not exist' | tail -10

3. Credentials: `UnrecognizedClientException`, `ExpiredToken` or
   `InvalidSignatureException` in the log means the AWS key in the container
   env is wrong or was rotated (FAILURE-MODES.md, secrets rotation).

4. Table name: `docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' blog-in-golang-master | grep ^ARTICLES=`
   must be `Live-Articles` in production.

5. AWS side: the AWS Health Dashboard for us-west-1 (Mitchell's account).

## Mitigation

- Keep pages warm: do not purge the page cache (`SIGHUP`) or restart the
  container during the outage; the stored pages are what visitors get.
- Do not invalidate the CDN during the outage: the edge copies are the best
  pages there are. The home page is the exception: the edge asks for it again
  every hour, so its best copy is the one in the running container.
- Wrong table or rotated key: fix the GitHub secret or compose env and recreate
  the container (`up -d --force-recreate`).
- Throttling: the scans are tiny; throttling means something else is using the
  table (the article daemon, a loop). Check the table's metrics in CloudWatch.

## Rollback

Not usually a rollback case. If it started with a deploy (new table name, new
code path), `.github/scripts/rollback.sh studio-prod`.

## Escalation

Mitchell Etzel owns the site and every host it runs on. Tell him with the alert
name, the time it started, what the first checks showed and what you changed.
Anything that touches DNS, CloudFront, ACM, the AWS account or the GCP project
is his to change.
