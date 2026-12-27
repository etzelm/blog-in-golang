# Rolling back a bad deploy

Every master deploy keeps the previous image and tags the new one with the
commit that built it:

| Tag | Meaning |
| --- | --- |
| `latest` | the image the deploy just started |
| `previous` | the image that was running before the last deploy |
| `sha-<12 hex>` | the image built from that commit (the newest 5 are kept) |

Develop deploys add the `sha-` tags too. Nothing is pulled during a rollback,
so it also works while the registry is down.

## Studio prod (one command)

On the Studio host, with the compose secrets exported
(`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `METRICS_TOKEN`):

    .github/scripts/rollback.sh studio-prod            # back to :previous
    .github/scripts/rollback.sh studio-prod sha-0123456789ab

## GCP (one command, run on the GCP host)

In the directory that holds `docker-compose.yml`, with the secrets exported
(also `LOKI_URL`, `LOKI_USERNAME`, `LOKI_PASSWORD`):

    DOCKER=<path to docker> /path/to/rollback.sh gcp   # back to :previous

`rollback.sh list` shows the tags present on the host.

## After a rollback

The CDN may hold pages from the bad build. Invalidate `/*` on the main
distribution. A rollback does not change git: revert the bad commit on
`master`, or the next deploy ships it again.
