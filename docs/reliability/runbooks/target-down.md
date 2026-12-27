# Origin not scraped (BlogTargetDown)

## Symptom

Prometheus could not scrape an origin's `/metrics` for 5 minutes. Either the
container or host is down, the network path is broken, or the scrape token does
not match.

Conventions used below: `prod` is the Studio production container
`blog-in-golang-master` (published on port 84 of the Studio), `dev` is
`blog-in-golang-develop` (port 85), `gcp` is `blog-in-golang` on the GCP VM.
Run Studio commands on the Studio, GCP commands on the VM over ssh.
`METRICS_TOKEN` is the scrape token (a GitHub secret, also in the Prometheus
scrape configuration).

## First checks

1. Is the container running and healthy?

       docker ps --filter name=blog-in-golang --format '{{.Names}} {{.Status}}'
       docker inspect -f '{{.State.Status}} {{.State.Health.Status}} restarts={{.RestartCount}}' blog-in-golang-master

2. Does it answer locally?

       curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:84/healthz
       curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $METRICS_TOKEN" http://127.0.0.1:84/metrics

   `/healthz` 200 and `/metrics` 401: the token in the Prometheus scrape
   configuration differs from the container's `METRICS_TOKEN` (secrets
   rotation, see FAILURE-MODES.md layer 5).

3. Why did it stop? The last lines before the exit:

       docker logs --tail 50 blog-in-golang-master 2>&1

   A configuration error at start exits with a message such as
   `DEPLOYMENT=... needs DOMAIN` or `no templates match`.

4. GCP: is the VM up and is docker running (`ssh` to the VM, then
   `docker ps`). The container restarts on its own (`restart: unless-stopped`).

## Mitigation

- Container exited: `docker compose -p blog-master -f .github/docker-compose/studio.master.yml up -d`
  (with the secrets exported), or roll back if the new image fails to start.
- Host down: start it. Visitors are served from the CDN cache meanwhile;
  uncached paths fail until an origin is back.
- Token mismatch: put the same token in both places and recreate the container.

## Rollback

See [Rollback](README.md#rollback) in the runbook index.

## Escalation

Mitchell Etzel owns the site and every host it runs on. Tell him with the alert
name, the time it started, what the first checks showed and what you changed.
Anything that touches DNS, CloudFront, ACM, the AWS account or the GCP project
is his to change.
