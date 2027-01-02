# Service level objectives

This file defines what "working" means for mitchelletzel.com, how it is
measured, and what happens when it is not met. The rules that compute it are in
`monitoring/alerts/blog-slo.rules.yml` (with unit tests next to them), the
panels are in `monitoring/dashboards/blog.json` (rows "SLOs" and "Page cache and
dependencies"), and every alert links a runbook in `runbooks/`.

The site is a personal résumé and blog. Nobody is on call. The targets are set
so that a real problem is noticed within an hour and a quiet night with one
failed request does not wake anybody.

## What is measured, and where

All SLIs are measured at the origin (the Go server's `/metrics`, scraped by
Prometheus). The CDN serves most visits from its cache, so the origin sees
mostly cache misses, crawlers and the first visit after a deploy. That makes the
origin SLIs a conservative signal for the origin itself and a blind spot for the
edge: a CloudFront or DNS failure does not show up here. Closing that gap needs
an external probe (see "Gaps" below).

"Page requests" are GET and HEAD requests to the four page routes: `/`,
`/posts`, `/article/:article_id` and `/category/:category`. The realtor demo,
the contact form and static files are not part of these SLOs: they either have
no visitors who depend on them or are served by the CDN.

## SLIs and SLOs

| SLO | SLI (good events / valid events) | Target | Window | Metric |
| --- | --- | --- | --- | --- |
| Availability | page requests answered without a 5xx / page requests | 99.5% | 30 days, rolling | `blog_http_requests_total` |
| Home page availability | requests to `/` without a 5xx / requests to `/` | 99.9% | 30 days, rolling | `blog_http_requests_total{route="/"}` |
| Latency | page requests served in under 0.5 s / page requests | 99% | 30 days, rolling | `blog_http_request_duration_seconds` (bucket `le="0.5"`) |
| Completeness | page responses rendered with all their data / page responses | 99% | 30 days, rolling | `blog_page_cache_requests_total{result="degraded"}` |
| Weather freshness | 5-minute windows with a lookup where the newest observation is at most 1200 s old (`source="nws-obs"`) and the newest radar frame at most 900 s old (`source="mrms-ral"`) / 5-minute windows with a lookup | 99% | 30 days, rolling | `max_over_time(blog_upstream_data_age_seconds{source=...}[5m])` |

Why these numbers:

- 99.5% availability is a budget of about 3.6 hours of failed page requests a
  month. One origin on a home machine plus one cloud VM cannot honestly promise
  more, and the CDN covers most short outages anyway.
- The home page reads only files shipped in the image (the résumé data, the
  templates and the terrain data). It does not depend on AWS, so it is held to
  99.9%: if it fails, the process or the host is broken, not a dependency.
- 0.5 s at the origin leaves room for the CDN hop and still feels instant. A
  page cache hit takes well under 10 ms; a cache miss calls DynamoDB.
- Completeness counts pages that rendered while the article source was down
  (the server marks them degraded and sends them with `no-store`). They are not
  errors to the visitor (the résumé still shows) but they are not the full page
  either.
- Since the 503 outage page (P13), a DynamoDB outage with no stored copy of a
  page counts against Availability. Before, article and category pages answered
  404 during an outage and this SLI did not see it. That is intended: the
  visitor did not get the page. The home page does not depend on DynamoDB, so
  its SLO is unaffected.

Burn rates and alert thresholds (multi-window, multi-burn-rate, as in the
Google SRE workbook):

| Alert | Fires when | Budget spent at that rate | Severity |
| --- | --- | --- | --- |
| `BlogPageAvailabilityBurnFast` | error ratio above 14.4 x budget over 1 h and 5 m, or 6 x over 6 h and 30 m, and at least 5 errors in the last hour | 2% of the month in 1 h, or 5% in 6 h | page |
| `BlogPageAvailabilityBurnSlow` | 3 x over 1 d and 2 h, or 1 x over 3 d and 6 h | 10% in a day, or all of it in 30 days | ticket |
| `BlogPageLatencyBurnFast` / `Slow` | same windows, latency budget 1% | same | page / ticket |
| `BlogPagesDegraded` | more than 10% of page responses degraded for 15 m | not a burn alert; the completeness SLO has too little traffic for one | ticket |

The "at least 5 errors" guard exists because the origin sees little traffic:
two failed requests out of three on a quiet night is a 66% error ratio and would
otherwise page. The rule unit tests check both sides (an outage pages, two
errors do not).

Cause alerts (not SLO based, they point at the reason): `BlogTargetDown`,
`BlogDynamoDBFailing`, `BlogArticleTableMissing`, `BlogPanics`,
`BlogMemoryHigh`, `BlogLogsDropped`.

## Error budget policy

The availability and latency budgets are spent by failed or slow page requests.
While more than half of a 30 day budget is left, changes ship as usual,
including the weekly develop to master sync and Dependabot updates. When less
than half is left, Mitchell reviews the cause before the next production
deploy, and the next change to master is a fix for the cause or a rollback. When
the budget is spent, production changes stop except fixes and rollbacks, the
weekly sync is skipped, and a short written review (what happened, why the
alerts did or did not fire, what changes) goes into the repository before
feature work resumes. A budget spent by a dependency outage outside our control
(AWS, CloudFront) still counts: the response is to improve the degradation (the
page cache, stale serving, the CDN lifetime), not to argue the number away.

## How alerts reach Mitchell today

They do not. This is the largest gap in this document:

- The Prometheus on the Studio has no Alertmanager, and this repository does not
  configure Prometheus (its configuration lives in another repository). The rule
  file here is not loaded anywhere yet.
- Grafana is provisioned with the dashboard from this repository, but no alert
  rules or contact points are defined from here.
- The only notification today is GitHub's email for a failed workflow run,
  which covers build and deploy failures, not a broken site.
- The monitoring stack runs on the Studio, which is also one of the origins and
  the CI runner. If the Studio is down, nothing notices.

Proposal for Mitchell (needs changes outside this repository):

1. Load `monitoring/alerts/blog-slo.rules.yml` in the Studio Prometheus
   (`rule_files`), copied by the same CI job that provisions the dashboard, or
   import the same expressions as Grafana-managed alert rules.
2. Add one notification route: Alertmanager or a Grafana contact point that
   sends `severity=page` to a phone notification and `severity=ticket` to email.
3. Add one probe that does not run on the Studio: an external uptime check of
   the public home page and `/posts` (without `Accept-Encoding`), plus TLS
   expiry for the public name and the GCP origin name, alerting by email.

Until then, the SLOs are visible on the dashboard and the alerts can be read in
the Prometheus rules page once loaded, but nobody is told.

## Gaps

- Edge availability is not measured (no external probe): see above.
- Weather freshness alerts are in `blog-slo.rules.yml` (group
  blog-weather-alerts, runbook runbooks/weather.md): BlogWeatherStale, the
  newest observation above 3600 s for 30 minutes while builds keep looking
  it up, and BlogWeatherSourcesFailing, every weather source asked in 30
  minutes failing or held back by its breaker (at least three, none
  answering); both are tickets. The data age gauge is set only at a lookup
  and keeps its last value, so both alerts require lookups in their window
  and windows with no visitor are not counted. Accepted: the upstream
  weather service sometimes publishes 60 to 90 minutes late, which spends
  budget with nothing to fix on our side.
- Rule evaluation was validated with `promtool check rules` and
  `promtool test rules` (Prometheus 3.17.0), not against live data.
