# Log lines dropped (BlogLogsDropped)

## Symptom

The server dropped log lines because Loki (log shipping, GCP only) is slow or
unreachable. Requests are not affected: delivery runs in the background with a
bounded queue of 1024 lines and a 2 s timeout per send.

Conventions used below: `prod` is the Studio production container
`blog-in-golang-master` (published on port 84 of the Studio), `dev` is
`blog-in-golang-develop` (port 85), `gcp` is `blog-in-golang` on the GCP VM.
Run Studio commands on the Studio, GCP commands on the VM over ssh.
`METRICS_TOKEN` is the scrape token (a GitHub secret, also in the Prometheus
scrape configuration).

## First checks

1. How many: `increase(blog_log_entries_dropped_total[1h])`.
2. Is Loki reachable from the VM? From the GCP VM:
   `curl -s -o /dev/null -w '%{http_code}\n' "$LOKI_URL/ready"` (the URL is in
   the container env).
3. The container's own stdout still has every line:
   `docker logs --since 1h blog-in-golang`.

## Mitigation

- Loki down: nothing to do on the blog; fix Loki. Lines dropped meanwhile are
  still in `docker logs` (rotated at 3 x 10 MB).
- Loki slow under load: raise its resources; the queue size is a constant in
  `blog/loghook.go`.

## Rollback

Not a rollback case.

## Escalation

Mitchell Etzel owns the site and every host it runs on. Tell him with the alert
name, the time it started, what the first checks showed and what you changed.
Anything that touches DNS, CloudFront, ACM, the AWS account or the GCP project
is his to change.
