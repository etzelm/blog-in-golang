#!/usr/bin/env bash
# Merge a pull request, but only the commit whose checks passed.
#
#   PR_URL=... HEAD_SHA=... REPO=owner/name GITHUB_ACTOR=... merge-pr.sh
#
# Called by the last job of studio-workflow.yml, after studio-build passed for
# HEAD_SHA. It refuses (exit 1) when the code scan of that commit found
# something, or gives no answer in time, and leaves the pull request alone
# (exit 0) when a newer commit was pushed meanwhile: that commit's own run
# decides. GitHub checks the commit once more at the merge itself
# (--match-head-commit). Tests: .github/scripts/test/merge-pr.test.sh
set -euo pipefail

: "${PR_URL:?}" "${HEAD_SHA:?}" "${REPO:?}"
SCAN_WAIT_S="${SCAN_WAIT_S:-900}"
STEP_S="${STEP_S:-15}"
SLEEP="${SLEEP:-sleep}"

pr() { gh pr view "$PR_URL" --json state,headRefOid -q "$1"; }

# The verdict of the code scan on HEAD_SHA: ok, bad or wait. The scan is one
# check named CodeQL plus one "Analyze (...)" job a language. CodeQL can be
# "neutral" while jobs are still running, so it counts only once they are done.
# A Dependabot bump gets no Analyze jobs, only a neutral CodeQL ("configurations
# not found"); for anyone else that means the commit was not analysed: wait.
# A commit can carry an analysis twice (develop's tip, in the weekly sync): the
# newest one of each name counts. A GitHub error is no verdict: ask again.
scan() {
  gh api "repos/$REPO/commits/$HEAD_SHA/check-runs?per_page=100" | jq -r --arg actor "${GITHUB_ACTOR:-}" '
    [.check_runs[] | select(.name == "CodeQL")] as $c
    | ([.check_runs[] | select(.name | startswith("Analyze ("))] | group_by(.name) | map(max_by(.id))) as $a
    | ($c + $a) as $r
    | if any($r[]; .conclusion != null and (.conclusion | IN("success", "neutral", "skipped") | not)) then "bad"
      elif ($c | length) == 0 or any($r[]; .status != "completed") then "wait"
      elif ($a | length) == 0 and $actor != "dependabot[bot]" then "wait"
      else "ok" end'
}

waited=0
while :; do
  verdict=$(scan) || verdict=wait
  case "$verdict" in
    ok) echo "Code scan of ${HEAD_SHA:0:12}: passed."; break ;;
    bad) echo "::error::The code scan of ${HEAD_SHA:0:12} did not pass. Not merging."; exit 1 ;;
  esac
  if [ "$waited" -ge "$SCAN_WAIT_S" ]; then
    echo "::error::No result from the code scan of ${HEAD_SHA:0:12} after ${waited}s. Not merging."
    exit 1
  fi
  $SLEEP "$STEP_S"
  waited=$((waited + STEP_S))
done

ADMIN=()
if [ "${GITHUB_ACTOR:-}" = "etzelm" ]; then ADMIN=(--admin); fi
for attempt in 1 2 3 4 5; do
  if ! state=$(pr .state) || ! head=$(pr .headRefOid); then
    echo "GitHub did not answer (attempt $attempt); asking again in $((attempt * 15))s..."
    $SLEEP $((attempt * 15))
    continue
  fi
  if [ "$state" != "OPEN" ]; then
    echo "PR is $state; nothing to merge."
    exit 0
  fi
  if [ "$head" != "$HEAD_SHA" ]; then
    echo "::notice::The pull request moved on to ${head:0:12}; this run tested ${HEAD_SHA:0:12}. Its own run decides."
    exit 0
  fi
  if gh pr merge ${ADMIN[@]+"${ADMIN[@]}"} --merge --match-head-commit "$HEAD_SHA" "$PR_URL"; then
    exit 0
  fi
  echo "Merge attempt $attempt failed; retrying in $((attempt * 15))s..."
  $SLEEP $((attempt * 15))
done
echo "::error::Could not merge $PR_URL after 5 attempts."
exit 1
