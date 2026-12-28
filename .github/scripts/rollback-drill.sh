#!/usr/bin/env bash
# Practise a rollback of the DEV site and time it. Run by the "Rollback drill
# (dev)" workflow on the Studio's runner, or by hand on the Studio:
#   AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... METRICS_TOKEN=... \
#     bash .github/scripts/rollback-drill.sh
# It rolls the dev container back to the image before the running one with
# rollback.sh, checks it, and always returns to the image it started from.
# Only the dev container is touched. Exit 0 only if both ways worked in time.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
C=blog-in-golang-develop
ADDR="${STUDIO_ADDR:-localhost}"
LIMIT_S="${LIMIT_S:-120}"
img() { docker inspect -f '{{.Image}}' "$C"; }
healthy() { docker inspect -f '{{.State.Health.Status}}' "$C"; }
# The front page answers and is whole; prints the version of its scripts.
page() { curl -fsS -m 10 --retry 5 --retry-delay 1 --retry-all-errors "http://$ADDR:85/" | tee /tmp/drill-page | grep -oE 'site[a-z.-]*\.(js|css)\?v=[0-9a-f]+' | head -1; grep -q '</html>' /tmp/drill-page; }

ref=$(docker inspect -f '{{.Config.Image}}' "$C"); repo=${ref%:*}
start=$(img); newest=""; older=""
# docker images lists the newest first
while read -r tag; do
  id=$(docker image inspect -f '{{.Id}}' "$repo:$tag")
  if [ "$id" = "$start" ]; then newest=${newest:-$tag}
  elif [ -n "$newest" ]; then older=$tag; break; fi
done < <(docker images "$repo" --format '{{.Tag}}' | grep '^dev-' || true)
echo "Running: ${newest:-no dev- tag} $(healthy) $(page)"
if [ -z "$newest" ] || [ -z "$older" ]; then
  echo "::error::No older dev image next to the running one. Nothing was changed."
  docker images "$repo" --format '{{.Tag}} {{.CreatedSince}}'
  exit 1
fi

ok=true
# go TAG IMAGE LABEL: one switch, timed until the page answers from that image
go() {
  local t0=$SECONDS s
  bash "$here/rollback.sh" studio-dev "$1" || ok=false
  local v; if v=$(page); then v="answers ${v:-(no version found)}"; else v="did NOT answer"; ok=false; fi
  s=$((SECONDS - t0))
  echo "RESULT $3: ${s}s, image $1, $(healthy), page $v"
  [ "$(img)" = "$2" ] && [ "$(healthy)" = healthy ] && [ "$s" -le "$LIMIT_S" ] || ok=false
}
# Whatever happens in between, dev ends on the image it started from.
back() { trap - EXIT; go "$newest" "$start" "back to the newest"; $ok || { echo "::error::The drill failed."; exit 1; }; echo "The drill passed."; }
trap back EXIT
go "$older" "$(docker image inspect -f '{{.Id}}' "$repo:$older")" "rolled back"
