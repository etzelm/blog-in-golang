#!/usr/bin/env bash
# Build the offline e2e image and run the Playwright suite in it.
# Usage (from anywhere): bash web/e2e/run.sh [output-dir]
#   output-dir (or $E2E_OUT): where to copy test-results, playwright-report
#   and shots after the run. Exit code is the suite result.
# Env: E2E_TAG (image tag, default "local"), SHOTS=1 (run the screenshot spec
# instead of the suite), LIMITS=1 (run the limits gate, limits.mjs, instead of
# the suite), E2E_ARGS (extra args for `playwright test`),
# E2E_DEADLINE (hard limit for the run inside the container, default 15m, 25m
# for the limits gate, which measures again after a miss),
# E2E_DOCKER_ARGS (extra docker run flags), E2E_NAME (container name).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"

pw_version="$(sed -n 's/.*"@playwright\/test": *"\([^"]*\)".*/\1/p' web/package.json | head -n1 | sed 's/^[^0-9]*//')"
if [ -z "$pw_version" ]; then
  echo "run.sh: cannot read @playwright/test version from web/package.json" >&2
  exit 2
fi

tag="${E2E_TAG:-local}"
image="blog-e2e:${tag}"
out="${1:-${E2E_OUT:-}}"

echo "run.sh: building ${image} (playwright ${pw_version})"
# The build pulls images and packages, so retry it on transient network
# errors. The test run itself is never retried: a failing test fails CI.
for attempt in 1 2 3; do
  if docker build --build-arg "PW_VERSION=${pw_version}" -t "$image" -f web/e2e/Dockerfile .; then
    break
  fi
  if [ "$attempt" -eq 3 ]; then
    echo "run.sh: docker build failed 3 times" >&2
    exit 1
  fi
  echo "run.sh: docker build failed (attempt ${attempt}), retrying in $((attempt * 15))s" >&2
  sleep $((attempt * 15))
done

# The container never outlives this script. It is named and labelled with this
# checkout; the trap removes it on exit, error or signal, and a run that was
# killed with SIGKILL (no trap runs) leaves one behind that the next run of the
# same checkout removes before it starts. Inside, `timeout` bounds the whole
# run (E2E_DEADLINE, 15m for the suite, above Playwright's 12 minute globalTimeout),
# so even a container whose client died stops by itself instead of keeping
# browsers busy on the runner.
deadline="${E2E_DEADLINE:-15m}"
if [ "${LIMITS:-}" = "1" ]; then deadline="${E2E_DEADLINE:-25m}"; fi
label="blog-e2e.checkout=$(printf '%s' "$root" | cksum | cut -d' ' -f1)"
stale="$(docker ps -aq --filter "label=${label}")"
if [ -n "$stale" ]; then
  echo "run.sh: removing e2e containers left by an earlier run of this checkout: ${stale//$'\n'/ }" >&2
  # shellcheck disable=SC2086
  docker rm -f $stale >/dev/null
fi

name="${E2E_NAME:-blog-e2e-run-$$}"
# shellcheck disable=SC2329 # called by the EXIT trap
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'echo "run.sh: interrupted, removing ${name}" >&2; exit 130' INT
trap 'echo "run.sh: terminated, removing ${name}" >&2; exit 143' TERM

args=(--name "$name" --label "$label" --init --network none --ipc=host -e "SHOTS=${SHOTS:-}")
# E2E_DOCKER_ARGS: extra `docker run` flags, e.g. "--cpus 2 --memory 6g" to
# reproduce a contended runner.
# shellcheck disable=SC2206
args+=(${E2E_DOCKER_ARGS:-})
# shellcheck disable=SC2206
cmd=(timeout -k 30s "$deadline" yarn playwright test ${E2E_ARGS:-})
if [ "${LIMITS:-}" = "1" ]; then cmd=(timeout -k 30s "$deadline" node e2e/limits.mjs); fi

status=0
# In the background so the traps run as soon as a signal arrives.
docker run "${args[@]}" "$image" "${cmd[@]}" &
wait $! || status=$?
if [ "$status" -eq 124 ]; then
  echo "run.sh: the e2e run passed its ${deadline} deadline and was stopped" >&2
fi
if [ -n "$out" ]; then
  mkdir -p "$out"
  for d in test-results playwright-report shots; do
    docker cp "$name:/e2e/$d" "$out/" >/dev/null 2>&1 || true
  done
fi
exit "$status"
