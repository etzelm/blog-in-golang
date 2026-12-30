# Rolling back a bad deploy

Every master deploy keeps the previous image and tags the new one with the
commit that built it:

| Tag | Meaning |
| --- | --- |
| `latest` | the image the deploy just started |
| `previous` | the image that was running before the last deploy |
| `sha-<12 hex>` | the image built from that commit (the newest 5 are kept) |

Develop deploys tag their images `dev-<12 hex>` (the newest 5 are kept) so
they never evict the prod `sha-` tags. Nothing is pulled during a rollback,
so it also works while the registry is down.

## Studio prod (one command)

On the Studio host, with the compose secrets exported
(`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `METRICS_TOKEN`):

    .github/scripts/rollback.sh studio-prod            # back to :previous
    .github/scripts/rollback.sh studio-prod sha-0123456789ab

Studio dev has no `previous`: `rollback.sh studio-dev dev-0123456789ab`.

## GCP (one command, run on the GCP host)

In the directory that holds `docker-compose.yml`, with the secrets exported
(also `LOKI_URL`, `LOKI_USERNAME`, `LOKI_PASSWORD`):

    DOCKER=<path to docker> bash ./rollback.sh gcp     # back to :previous

The deploy copies `rollback.sh` next to `docker-compose.yml` every time.

`rollback.sh list` shows the tags present on the host. `previous` is only moved
when the running container is good (Studio: healthy; GCP: running and never
restarted) and the image changes, so after a failed deploy or a re-run it
still points at the last good image. If the running image is gone from the Studio,
the deploy fetches it from the registry by its digest; if that fails too, it goes
on and warns, and `previous` stays as it was. GCP always has a `previous` before
it switches: with none yet, whatever was `latest` becomes it. GCP has no healthcheck, so there
`--wait` only waits for "running": check `docker ps` and one page by hand.

## After a rollback

The CDN may hold pages from the bad build. Invalidate `/*` on the main
distribution. A rollback does not change git: revert the bad commit on
`master`, or the next deploy ships it again.

## Practice

The "Rollback drill (dev)" workflow (Actions > Rollback drill (dev) > Run
workflow, on develop) rolls the dev site back one image and forward again on the
Studio, and prints how long each took. It fails if either takes over two
minutes, if the page does not answer, or if dev does not end on the image it
started from. Production is never touched.
