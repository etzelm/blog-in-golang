# Handler panics (BlogPanics)

## Symptom

A handler panicked. The recovery middleware answered with the 500 page, logged
the panic with its route and stack, and the server kept serving.

Conventions used below: `prod` is the Studio production container
`blog-in-golang-master` (published on port 84 of the Studio), `dev` is
`blog-in-golang-develop` (port 85), `gcp` is `blog-in-golang` on the GCP VM.
Run Studio commands on the Studio, GCP commands on the VM over ssh.
`METRICS_TOKEN` is the scrape token (a GitHub secret, also in the Prometheus
scrape configuration).

## First checks

1. The panic and its stack:

       docker logs --since 1h blog-in-golang-master 2>&1 | grep 'handler panic recovered' | tail -5

   The JSON line has `route`, `panic` and `stack`.

2. How often, and is it one route? `increase(blog_panics_total[1h])` and the
   5xx rate by route on the dashboard.

3. Did it start with a deploy? `blog_build_info` against the master history.

## Mitigation

- One route, rare: open a bug with the stack, no action on the hosts.
- Frequent and new since a deploy: roll back.
- A panic on the upload or listing routes with malformed input is a bug to fix
  in the handler (it should answer 400).

## Rollback

See [Rollback](README.md#rollback) in the runbook index.

## Escalation

Mitchell Etzel owns the site and every host it runs on. Tell him with the alert
name, the time it started, what the first checks showed and what you changed.
Anything that touches DNS, CloudFront, ACM, the AWS account or the GCP project
is his to change.
