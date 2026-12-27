# Game day plan: dev environment

Drills against the dev environment (`blog-in-golang-develop`, port 85 on the
Studio, `ENV_NAME=dev`, table `Test-Articles`). They touch a real container on
the service machine, so **none of them runs without Mitchell's go**, and each
has an abort rule and a way back. Production is never part of a game day.

The local drills in `CHAOS.md` already ran against processes and containers
started only for that purpose. This plan repeats the ones that depend on the
real deploy setup (compose, the registry, Prometheus, the health check) and
cannot be faked locally.

## Before the day

- Mitchell's go, a two-hour window, nobody relying on dev.
- The branch with this review deployed to dev (it contains the server changes,
  the rule file and the rollback script).
- The rule file loaded in Prometheus for `env="dev"` (P15), otherwise drills
  G4, G5 and G7 can only check metrics, not alerts.
- On the Studio, in the repository checkout used by the runner:
  `export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... METRICS_TOKEN=...`
  (the values the dev container uses), and
  `DEV=.github/docker-compose/studio.develop.yml`.
- Steady state for every drill: `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:85/healthz`
  answers 200, `/posts` without gzip lists articles, and
  `docker inspect -f '{{.State.Health.Status}}' blog-in-golang-develop` is `healthy`.

Global abort rule: if dev does not return to steady state within 10 minutes of
a drill's rollback step, stop the game day and redeploy dev from develop with
the normal workflow (force_deploy).

## Drills

### G1. Stop during a request (graceful shutdown)

- Hypothesis: `docker stop` lets an in-flight request finish and the container
  exits 0 well inside Docker's 10 s stop timeout.
- Injection: purge the page cache (`docker kill -s HUP blog-in-golang-develop`),
  start `curl -s -o /dev/null -w '%{http_code} %{time_total}\n' http://127.0.0.1:85/posts &`,
  then immediately `time docker stop blog-in-golang-develop`.
- Observe: the curl prints 200; `docker inspect -f '{{.State.ExitCode}}' blog-in-golang-develop`
  is 0; the log ends with "shutdown complete"; `docker stop` took under 10 s.
- Rollback: `docker compose -p blog-develop -f "$DEV" up -d --wait`.

### G2. Page cache purge in place

- Hypothesis: `SIGHUP` empties the page cache without a restart; the next
  request is a miss, the one after a hit.
- Injection: `docker kill -s HUP blog-in-golang-develop`.
- Observe: `curl -s -D - -o /dev/null http://127.0.0.1:85/posts | grep -i x-page-cache`
  shows `miss`, then `hit`; `blog_page_cache_entries` drops to 0 and refills;
  the restart count does not change.
- Rollback: none needed.

### G3. Rejected AWS credentials

- Hypothesis: with a wrong AWS key the home page still renders; warm pages are
  served from the page cache; cold `/posts`, article and category pages answer
  503 with `Retry-After: 60` and the unavailable page, `no-store`; no request takes longer than about 3 s; nothing is retried after
  the rejection.
- Injection: warm `/`, `/posts`, `/article/2`, then recreate dev with
  `AWS_SECRET_ACCESS_KEY=wrong docker compose -p blog-develop -f "$DEV" up -d --force-recreate --wait`
  (this empties the page cache: the recreate is the cold case).
- Observe: `/` is 200 with the résumé; `/posts` is 503 with `Retry-After: 60`,
  contains "Posts are temporarily unavailable", `Cache-Control: no-store`,
  `X-Page-Cache: degraded`;
  `blog_dependency_requests_total{outcome="error"}` grows by one per page, not
  three.
- Abort: any 5xx on `/`.
- Rollback: recreate with the real secret; check `/posts` is a `miss` with the
  normal Cache-Control, then a `hit`.

### G4. Misnamed article table

The smoke-check part needs the deploy PR.

- Hypothesis: a wrong `ARTICLES` name is reported as a missing table, pages
  show no articles, the deploy smoke check fails, `BlogArticleTableMissing`
  fires.
- Injection: recreate dev with `ARTICLES=Missing-Articles` (compose override
  file or edited env), then run the develop smoke step's `plain_check` by hand
  against `http://127.0.0.1:85/posts`.
- Observe: `outcome="missing_table"` in the metrics; `plain_check` fails after
  its retries; the alert (if rules are loaded).
- Rollback: recreate with `ARTICLES=Test-Articles`.

### G5. Container down

- Hypothesis: `BlogTargetDown` fires for `env="dev"` after 5 minutes and the
  notification reaches Mitchell (only once P15 exists).
- Injection: `docker stop blog-in-golang-develop`, wait 7 minutes.
- Observe: alert state in Prometheus; the notification, with the runbook link.
- Rollback: `docker compose -p blog-develop -f "$DEV" up -d --wait`.

### G6. Rollback drill

Needs the deploy PR (smoke check, `rollback.sh`, `BLOG_TAG` and `up --wait`).

- Hypothesis: `rollback.sh studio-dev` returns dev to the previous image in
  under a minute, without pulling from the registry.
- Injection: note the current image (`docker inspect -f '{{.Image}}' blog-in-golang-develop`),
  then `time .github/scripts/rollback.sh studio-dev sha-<12 hex of an older develop build>`.
- Observe: the container runs the older image, `blog_build_info` shows the
  older version, the elapsed time; repeat with the registry unreachable if
  Mitchell agrees (the script uses `--pull never`).
- Rollback: `rollback.sh studio-dev sha-<current>` or a normal develop deploy.

### G7. Bad image caught by the health wait

Needs the deploy PR (smoke check, `rollback.sh`, `BLOG_TAG` and `up --wait`).

- Hypothesis: an image that cannot start (templates missing) fails
  `compose up --wait`, so the deploy step goes red before the smoke check and
  before any CDN work.
- Injection: build `blog:r5b-broken` locally from the develop image with
  `templates/` removed (`FROM <develop image>` plus `RUN rm -rf /app/templates`),
  then `BLOG_TAG=r5b-broken docker compose -p blog-develop -f "$DEV" up -d --force-recreate --wait --wait-timeout 60`
  (requires the compose file to read the image tag from `BLOG_TAG`, as in this
  branch).
- Observe: the container exits with "no templates match"; `up --wait` returns
  non-zero; the restart loop is visible in the restart count.
- Rollback: `rollback.sh studio-dev previous` or a develop deploy; remove the
  broken image (`docker rmi blog:r5b-broken`).

## After the day

Write results into `CHAOS.md` in the same form as the local drills
(hypothesis, steady state, injection, observation, result, fix or accepted
risk), fix the runbooks that were wrong, and file anything new as a row in
`FAILURE-MODES.md`.
