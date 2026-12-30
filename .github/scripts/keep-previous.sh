#!/usr/bin/env bash
# Keep the image that a container runs now as REPO:previous, so a bad deploy can
# be undone with rollback.sh. Usage: keep-previous.sh CONTAINER REPO NEW_TAG
#
# Only a healthy container counts, and only when the image is changing: a
# re-run, or the deploy after a failed one, must not overwrite the last good
# image with a bad or identical one.
#
# A container can outlive its image: builds that pushed a new NEW_TAG without
# deploying it (December 2026) take the tag away and Docker's containerd store
# then drops the old image. The registry still has it under its digest, so it is
# fetched from there. If that fails too, the deploy goes on with a warning: a
# missing way back must not keep a good release from going out.
set -euo pipefail
name="${1:?usage: keep-previous.sh CONTAINER REPO NEW_TAG}"; repo="${2:?REPO}"; new_tag="${3:?NEW_TAG}"

prev=$(docker inspect --format '{{.Image}}' "$name" 2>/dev/null || true)
health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$name" 2>/dev/null || true)
new=$(docker image inspect --format '{{.Id}}' "$repo:$new_tag")
if [ -z "$prev" ] || [ "$health" != healthy ] || [ "$prev" = "$new" ]; then
  echo "$repo:previous stays as it is (running: ${prev:-nothing}, ${health:-no health})"
  exit 0
fi
if docker tag "$prev" "$repo:previous"; then
  echo "$repo:previous is now $prev"
elif docker pull "$repo@$prev" && docker tag "$repo@$prev" "$repo:previous"; then
  echo "$repo:previous is now $prev, fetched from the registry"
else
  echo "::warning::The image $name runs ($prev) is gone from this host and the registry. $repo:previous was not updated; roll back to a sha- tag instead."
fi
