#!/usr/bin/env bash
# Build the offline e2e image and run the Playwright suite in it.
# Usage (from anywhere): bash web/e2e/run.sh [output-dir]
#   output-dir (or $E2E_OUT): where to copy test-results, playwright-report
#   and shots after the run. Exit code is the suite result.
# Env: E2E_TAG (image tag, default "local"), SHOTS=1 (run the screenshot spec
# instead of the suite), E2E_ARGS (extra args for `playwright test`).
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

args=(--network none --ipc=host -e "SHOTS=${SHOTS:-}")
cmd=()
if [ -n "${E2E_ARGS:-}" ]; then
  # shellcheck disable=SC2206
  cmd=(yarn playwright test ${E2E_ARGS})
fi

if [ -z "$out" ]; then
  exec docker run --rm "${args[@]}" "$image" ${cmd[@]+"${cmd[@]}"}
fi

name="blog-e2e-run-$$"
cleanup() { docker rm "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
status=0
docker run --name "$name" "${args[@]}" "$image" ${cmd[@]+"${cmd[@]}"} || status=$?
mkdir -p "$out"
for d in test-results playwright-report shots; do
  docker cp "$name:/e2e/$d" "$out/" >/dev/null 2>&1 || true
done
exit "$status"
