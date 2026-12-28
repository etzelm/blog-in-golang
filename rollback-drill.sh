#!/usr/bin/env bash
# Practice a rollback of the DEV site on the Studio and time it. Touches only the
# container blog-in-golang-develop. Run on the Studio, from a checkout of develop:
#   bash rollback-drill.sh
# It goes back to the previous dev image with .github/scripts/rollback.sh, checks it,
# then returns to the newest one. The secrets the script needs are taken from the
# running dev container on this machine and are never printed or written.
set -euo pipefail
C=blog-in-golang-develop; PORT=${PORT:-85}; HOST=${HOST:-localhost}
root=$(git rev-parse --show-toplevel); rb="$root/.github/scripts/rollback.sh"; out=${OUT:-$HOME/blog-dev-evidence}; mkdir -p "$out"; log="$out/rollback.txt"
exec > >(tee "$log") 2>&1
now() { python3 -c 'import time; print(f"{time.time():.1f}")'; }
img() { docker inspect -f '{{.Image}}' "$C"; }
healthy() { docker inspect -f '{{.State.Health.Status}}' "$C"; }
page() { curl -fsS -m 10 "http://$HOST:$PORT/" | grep -oE 'site-min\.css\?v=[0-9a-f]+' | head -1; }
for v in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY METRICS_TOKEN; do export "$v=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$C" | sed -n "s/^$v=//p")"; [ -n "${!v}" ] || { echo "$v is empty in the dev container; stopping"; exit 2; }; done
repo=$(docker inspect -f '{{.Config.Image}}' "$C"); repo=${repo%:*}
start=$(img); echo "drill $(date -u +%FT%TZ)"; echo "running now: $start $(healthy) $(page)"
newest=""; older=""
for t in $(docker images "$repo" --format '{{.Tag}}' | grep '^dev-'); do id=$(docker image inspect -f '{{.Id}}' "$repo:$t"); if [ "$id" = "$start" ]; then newest=${newest:-$t}; elif [ -n "$newest" ]; then older=$t; break; fi; done
[ -n "$newest" ] && [ -n "$older" ] || { echo "no older dev image found next to the running one; nothing was changed"; docker images "$repo"; exit 3; }
want_old=$(docker image inspect -f '{{.Id}}' "$repo:$older")
back() { echo "returning to $newest"; t=$(now); bash "$rb" studio-dev "$newest"; echo "back after $(python3 -c "print(round($(now)-$t,1))") s: $(img) $(healthy) $(page)"; [ "$(img)" = "$start" ] && echo "RESULT dev is on its newest image again" || echo "RESULT dev is NOT on its newest image"; }
trap back EXIT
echo "rolling back to $older"; t0=$(now); bash "$rb" studio-dev "$older"; t1=$(now)
echo "rolled back after $(python3 -c "print(round($t1-$t0,1))") s: $(img) $(healthy) $(page)"
[ "$(img)" = "$want_old" ] && [ "$(healthy)" = healthy ] && page >/dev/null && echo "RESULT rollback works" || echo "RESULT rollback FAILED"
