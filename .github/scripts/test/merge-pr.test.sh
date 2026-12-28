#!/usr/bin/env bash
# Tests for merge-pr.sh with a stand-in for `gh`: no network, no pull request.
# checks-pr1094.json is GitHub's own answer from
# 2026-12-28, when that pull request was merged although its scan was red.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); script="$here/../merge-pr.sh"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"
cat > "$tmp/bin/gh" <<'G'
#!/usr/bin/env bash
echo "$*" >> "$T/calls"
e=$(cat "$T/errors" 2>/dev/null || echo 0)
if [ "$e" -gt 0 ]; then echo $((e - 1)) > "$T/errors"; echo "HTTP 502" >&2; exit 1; fi
case "$1 $2" in
  "api "*) n=$(cat "$T/n" 2>/dev/null || echo 0); echo $((n + 1)) > "$T/n"; f="$T/checks.$n"; [ -f "$f" ] || f=$(ls "$T"/checks.* | sort -V | tail -1); cat "$f" ;;
  "pr view") case "$*" in *headRefOid) cat "$T/head" ;; *) cat "$T/state" ;; esac ;;
  "pr merge") m=$(cat "$T/fail" 2>/dev/null || echo 0); if [ "$m" -gt 0 ]; then echo $((m - 1)) > "$T/fail"; exit 1; fi ;;
esac
G
chmod +x "$tmp/bin/gh"
fails=0
# run NAME WANT_EXIT WANT_MERGES [checks files...]
run() {
  local name=$1 want=$2 merges=$3; shift 3
  local i=0; for f in "$@"; do cp "$f" "$T/checks.$i"; i=$((i + 1)); done
  T=$T PATH="$tmp/bin:$PATH" SLEEP=true SCAN_WAIT_S=60 PR_URL=https://x/pull/1 REPO=o/r HEAD_SHA=$SHA GITHUB_ACTOR=${ACTOR:-etzelm} bash "$script" > "$T/out" 2>&1; local got=$?
  local n; n=$(grep -c '^pr merge' "$T/calls" 2>/dev/null || true)
  if [ "$got" = "$want" ] && [ "${n:-0}" = "$merges" ]; then echo "ok   $name"; else echo "FAIL $name: exit $got (want $want), merges ${n:-0} (want $merges)"; cat "$T/out"; fails=$((fails + 1)); fi
}
fresh() { T=$(mktemp -d "$tmp/t.XXXX"); export T; echo OPEN > "$T/state"; echo "$SHA" > "$T/head"; }
SHA=1111111111111111111111111111111111111111
row() { printf '{"name":"%s","status":"%s","conclusion":%s,"id":%s}' "$1" "$2" "$3" "${4:-1}"; }
checks() { local f; f=$(mktemp "$tmp/c.XXXX"); local IFS=,; echo "{\"check_runs\":[$*]}" > "$f"; echo "$f"; }
green=$(checks "$(row CodeQL completed '"success"')" "$(row 'Analyze (go)' completed '"success"')")
early=$(checks "$(row CodeQL completed '"neutral"')" "$(row 'Analyze (go)' in_progress null)")
none=$(checks "$(row studio-build completed '"success"')")
bump=$(checks "$(row CodeQL completed '"neutral"')")
again=$(checks "$(row CodeQL completed '"success"')" "$(row 'Analyze (go)' completed '"failure"' 5)" "$(row 'Analyze (go)' completed '"success"' 9)")
worse=$(checks "$(row CodeQL completed '"success"')" "$(row 'Analyze (go)' completed '"failure"' 9)" "$(row 'Analyze (go)' completed '"success"' 5)")
broken=$(checks "$(row CodeQL completed '"neutral"')" "$(row 'Analyze (go)' completed '"failure"')")

fresh; run "green: merged once, at the tested commit" 0 1 "$green"
grep -q -- "--match-head-commit $SHA" "$T/calls" || { echo "FAIL the merge does not name the commit"; fails=$((fails + 1)); }
grep -q -- "--admin" "$T/calls" || { echo "FAIL the owner's merge lost --admin"; fails=$((fails + 1)); }
fresh; ACTOR='dependabot[bot]' run "Dependabot with nothing to scan: merged" 0 1 "$bump"
grep -q -- "--admin" "$T/calls" && { echo "FAIL Dependabot must not merge with --admin"; fails=$((fails + 1)); }
fresh; run "scan still running: waits, then merges" 0 1 "$early" "$early" "$green"
fresh; run "scan running, then red: not merged" 1 0 "$early" "$here/checks-pr1094.json"
fresh; run "the owner's commit was never analysed: not merged" 1 0 "$bump"
fresh; run "an analysis failed, then passed: merged" 0 1 "$again"
fresh; run "an analysis passed, then failed: not merged" 1 0 "$worse"
fresh; echo 3 > "$T/errors"; run "GitHub errors while asking: tried again" 0 1 "$green"
fresh; echo 99 > "$T/errors"; run "GitHub never answers: not merged" 1 0 "$green"
fresh; run "PR 1094 as it was (scan red): not merged" 1 0 "$here/checks-pr1094.json"
fresh; run "an analysis that failed: not merged" 1 0 "$broken"
fresh; run "no scan at all: gives up after the wait, not merged" 1 0 "$none"
fresh; echo a82164a242534f35d815c0bf686520127868774e > "$T/head"; run "PR 1095 as it was (a newer commit, red): left alone" 0 0 "$green"
fresh; echo MERGED > "$T/state"; run "already merged: nothing to do" 0 0 "$green"
fresh; echo 2 > "$T/fail"; run "two merges racing: tried again" 0 3 "$green"
fresh; echo 9 > "$T/fail"; run "never mergeable (a draft, for one): gives up red" 1 5 "$green"
[ "$fails" = 0 ] && echo "all merge tests passed" || { echo "$fails failed"; exit 1; }
