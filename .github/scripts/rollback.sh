#!/usr/bin/env bash
# One-command rollback to a previously deployed blog image.
#
#   rollback.sh list                      show local blog image tags
#   rollback.sh studio-prod [TAG]         Studio prod container (default TAG: previous)
#   rollback.sh studio-dev  [TAG]         Studio dev container
#   rollback.sh gcp [TAG]                 run ON the GCP host, in the compose dir
#
# TAG is "previous" (prod only: the last healthy image replaced by a deploy),
# "sha-<12 hex>" (prod, the commit that built it) or "dev-<12 hex>" (dev).
# The image must already exist on the host; the script never pulls, so it
# works while the registry is down.
#
# The compose files interpolate secrets, so export them first:
#   AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY METRICS_TOKEN
# (gcp also: LOKI_URL LOKI_USERNAME LOKI_PASSWORD). An empty METRICS_TOKEN
# would leave /metrics open, so the script refuses to run without it.
set -euo pipefail

DOCKER="${DOCKER:-docker}"
MODE="${1:?usage: rollback.sh list|studio-prod|studio-dev|gcp [TAG]}"
TAG="${2:-previous}"
HERE="$(cd "$(dirname "$0")" && pwd)"
COMPOSE_DIR="$HERE/../docker-compose"

if [ "$MODE" = list ]; then
  "$DOCKER" images --format '{{.Repository}}:{{.Tag}}  {{.CreatedSince}}' | grep '/blog:\|^blog:' || true
  exit 0
fi

for v in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY METRICS_TOKEN; do
  if [ -z "${!v:-}" ]; then echo "$v is not set; refusing to roll back" >&2; exit 2; fi
done

case "$MODE" in
  studio-prod) PROJECT=blog-master;  FILE="${COMPOSE_FILE:-$COMPOSE_DIR/studio.master.yml}" ;;
  studio-dev)  PROJECT=blog-develop; FILE="${COMPOSE_FILE:-$COMPOSE_DIR/studio.develop.yml}" ;;
  gcp)         PROJECT=blog-master;  FILE="${COMPOSE_FILE:-docker-compose.yml}" ;;
  *) echo "unknown mode: $MODE" >&2; exit 2 ;;
esac

echo "Rolling back $MODE to tag $TAG using $FILE"
BLOG_TAG="$TAG" "$DOCKER" compose -p "$PROJECT" -f "$FILE" up -d --force-recreate --pull never --wait --wait-timeout 120
echo "Done. Verify with: $DOCKER ps --filter name=blog-in-golang"
