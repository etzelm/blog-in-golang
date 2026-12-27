# Memory high (BlogMemoryHigh)

## Symptom

The server's resident memory has been above 400 MB for 15 minutes. The GCP
container is limited to 512 MB (with swap to 1 GB); past that the kernel kills
it and Docker restarts it.

Conventions used below: `prod` is the Studio production container
`blog-in-golang-master` (published on port 84 of the Studio), `dev` is
`blog-in-golang-develop` (port 85), `gcp` is `blog-in-golang` on the GCP VM.
Run Studio commands on the Studio, GCP commands on the VM over ssh.
`METRICS_TOKEN` is the scrape token (a GitHub secret, also in the Prometheus
scrape configuration).

## First checks

1. Trend and other resources (dashboard row "Process resources"):

       process_resident_memory_bytes{job=~"blog|blog-gcp"}
       go_goroutines{job=~"blog|blog-gcp"}
       process_open_fds{job=~"blog|blog-gcp"}

2. The page cache is bounded (128 pages or 16 MiB): `blog_page_cache_bytes`
   should stay under 16 MiB. If memory grows while the cache is flat, the leak
   is elsewhere.

3. Goroutines growing with memory: requests are piling up (a slow dependency
   or slow clients). Check the DynamoDB outcome rates and the request latency.

4. A heap profile is not exposed (no pprof endpoint in production by design).

## Mitigation

- Restart the container to recover (`docker restart blog-in-golang`); the page
  cache refills on demand.
- If it recurs, capture `go_memstats_*` over time and open a bug.

## Rollback

If it started with a deploy: see [Rollback](README.md#rollback) in the runbook index.

## Escalation

Mitchell Etzel owns the site and every host it runs on. Tell him with the alert
name, the time it started, what the first checks showed and what you changed.
Anything that touches DNS, CloudFront, ACM, the AWS account or the GCP project
is his to change.
