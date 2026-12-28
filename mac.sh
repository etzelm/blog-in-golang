#!/bin/bash
# One command for the Mac:   bash mac.sh   [--ref develop] [--part LIST] [--types LIST] [--runs 5]
# Builds the chosen commit, measures it in Chrome, Safari and two simulators,
# compares the numbers with limits.md and prints one table. Written for macOS's
# own bash 3.2. It asks nothing, needs no sudo and changes no settings.
# Everything it starts lives under one temporary folder with a random name, and
# whatever still runs from that folder is stopped on every way out.
set -u
kit=$(cd "$(dirname "$0")" && pwd -P) || exit 1
home_out="$HOME/blog-dev-evidence"
lock="$home_out/.running"
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/local/go/bin"; export PATH

case " $* " in *" --help "*|*" -h "*)
  sed -n '2,7p' "$kit/mac.sh"
  echo "parts: lh use phone cases pictures memory visits redraw safari iphone ipad (default: all of them)"
  exit 0;;
esac

fail() { echo "NOT RUN: $1"; exit 1; }
command -v git  >/dev/null 2>&1 || fail "git is missing"
command -v go   >/dev/null 2>&1 || fail "Go is missing"
command -v node >/dev/null 2>&1 || fail "Node is missing"
node -e 'process.exit(+process.versions.node.split(".")[0] * 100 + +process.versions.node.split(".")[1] >= 2219 ? 0 : 1)' || fail "Node 22.19 or newer is needed"

# limited SECONDS command...: runs it quietly and gives up on it after that long
limited() {
  lim=$1; shift
  "$@" >/dev/null 2>&1 &
  lim_pid=$!; lim_n=0
  while kill -0 "$lim_pid" 2>/dev/null; do
    if [ "$lim_n" -ge "$lim" ]; then kill -KILL "$lim_pid" 2>/dev/null; break; fi
    sleep 1; lim_n=$((lim_n + 1))
  done
  wait "$lim_pid" 2>/dev/null
}

# stops what runs from a kit folder, deletes the simulators the kit made
# (sims.txt only ever holds those), removes the folder
sweep() {
  sweep_dir=$1
  case "$sweep_dir" in */blogkit.[A-Za-z0-9]*) ;; *) return 0;; esac
  case "$sweep_dir" in *..*) return 0;; esac
  [ -d "$sweep_dir" ] || return 0
  for sig in TERM TERM KILL KILL KILL; do
    found=$(ps -axww -o pid= -o command= | grep -F -- "$sweep_dir/" | grep -v -F 'grep -F' | awk '{print $1}')
    [ -n "$found" ] || break
    for p in $found; do [ "$p" = "$$" ] || kill -"$sig" "$p" 2>/dev/null; done
    sleep 2
  done
  # a stop in the very moment a simulator is made: find it by its name
  if [ -f "$sweep_dir/sims-wanted" ]; then
    limited 60 sh -c 'xcrun simctl list devices > "$1/simlist.txt"' _ "$sweep_dir"
    named=$(grep -F -- "$(basename "$sweep_dir")-" "$sweep_dir/simlist.txt" 2>/dev/null | sed -n 's/.*(\([0-9A-Fa-f-]\{36\}\)).*/\1/p')
    for udid in $named; do echo "$udid" >> "$sweep_dir/sims.txt"; done
  fi
  if [ -f "$sweep_dir/sims.txt" ]; then
    while read -r udid; do
      case "$udid" in ''|*[!A-Fa-f0-9-]*) ;; *) limited 60 xcrun simctl shutdown "$udid"; limited 60 xcrun simctl delete "$udid";; esac
    done < "$sweep_dir/sims.txt"
  fi
  rm -rf -- "$sweep_dir" 2>/dev/null || { sleep 2; rm -rf -- "$sweep_dir"; }
}

mkdir -p "$home_out" || fail "cannot write to $home_out"
if [ -f "$lock" ]; then
  old_pid=$(sed -n 1p "$lock"); old_work=$(sed -n 2p "$lock")
  case "$old_pid" in ''|*[!0-9]*) old_pid=0;; esac
  if [ "$old_pid" -gt 1 ] && ps -p "$old_pid" -ww -o command= 2>/dev/null | grep -q 'mac\.sh'; then
    fail "another run is still going (process $old_pid)"
  fi
  sweep "$old_work"   # a run that was killed outright: tidy up after it
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/blogkit.XXXXXX") || fail "no temporary folder"
work=$(cd "$work" && pwd -P)
printf '%s\n%s\n' "$$" "$work" > "$lock"

child=""; stopped=""
finish() {
  code=$?
  trap '' INT TERM HUP; trap - EXIT
  sweep "$work"
  [ "$(sed -n 1p "$lock" 2>/dev/null)" = "$$" ] && rm -f "$lock"
  exit "$code"
}
trap finish EXIT
trap 'stopped=1; [ -n "$child" ] && kill -TERM "$child" 2>/dev/null' INT TERM HUP

# keeps the display on for as long as this script runs, then ends by itself
command -v caffeinate >/dev/null 2>&1 && { caffeinate -dims -w $$ >/dev/null 2>&1 & }

# only Lighthouse and puppeteer-core, pinned, in the kit's own folder
(cd "$kit" && exec npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/) >"$work/npm.log" 2>&1 &
child=$!; n=0
while kill -0 "$child" 2>/dev/null; do
  if [ "$n" -ge 180 ]; then kill -TERM "$child" 2>/dev/null; break; fi
  sleep 1; n=$((n + 1))
done
wait "$child"; npm_code=$?
[ -z "$stopped" ] || { echo "NOT RUN: stopped"; exit 130; }
[ "$npm_code" -eq 0 ] || echo "npm could not fetch Lighthouse, see npm.log" > "$work/npm-failed.txt"

node "$kit/all.mjs" --work "$work/" "$@" &
child=$!
[ -z "$stopped" ] || kill -TERM "$child" 2>/dev/null
wait "$child"; code=$?
# a signal ends the first wait early: give the program time to write its table
n=0
while kill -0 "$child" 2>/dev/null && [ "$n" -lt 45 ]; do sleep 1; n=$((n + 1)); done
[ -z "$stopped" ] || code=130
exit "$code"
