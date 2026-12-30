#!/usr/bin/env bash
# Tests for keep-previous.sh with a stand-in for `docker`: no daemon, no registry.
# The "image gone" cases are the production deploy of 2026-12-30, which stopped at
# "No such image" although the new image was fine.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); script="$here/../keep-previous.sh"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"
cat > "$tmp/bin/docker" <<'D'
#!/usr/bin/env bash
echo "$*" >> "$T/calls"
case "$1" in
  inspect) [ -n "$RUNS" ] || exit 1; case "$3" in *Health*) echo "$HEALTH" ;; *) echo "$RUNS" ;; esac ;;
  image) [ -n "$NEW" ] || { echo "Error: No such image: $5" >&2; exit 1; }; echo "$NEW" ;;
  pull) [ "$REGISTRY_HAS" = "${2#*@}" ] || { echo "not found" >&2; exit 1; }; touch "$T/pulled" ;;
  tag) case "$2" in
      *@*) [ -e "$T/pulled" ] ;;
      *) [ "$HOST_HAS" = "$2" ] ;;
    esac || { echo "Error response from daemon: No such image: $2" >&2; exit 1; }
    echo "$3=$2" >> "$T/tags" ;;
esac
D
chmod +x "$tmp/bin/docker"
fails=0
# run NAME WANT_EXIT WANT_TAGS WANT_TEXT
run() {
  local name=$1 want=$2 tags=$3 text=$4; T=$(mktemp -d "$tmp/t.XXXX")
  T=$T RUNS=$RUNS HEALTH=$HEALTH NEW=$NEW HOST_HAS=$HOST_HAS REGISTRY_HAS=$REGISTRY_HAS PATH="$tmp/bin:$PATH" \
    bash "$script" blog-prod reg/blog latest > "$T/out" 2>&1; local got=$?
  local did; did=$(cat "$T/tags" 2>/dev/null || true)
  if [ "$got" = "$want" ] && [ "$did" = "$tags" ] && grep -q "$text" "$T/out"; then echo "ok   $name"
  else echo "FAIL $name: exit $got (want $want), tags '$did' (want '$tags')"; cat "$T/out"; fails=$((fails + 1)); fi
}
old=sha256:aaaa; fresh=sha256:bbbb
RUNS=$old HEALTH=healthy NEW=$fresh HOST_HAS=$old REGISTRY_HAS=
run "the running image becomes :previous" 0 "reg/blog:previous=$old" "is now $old"
HOST_HAS= REGISTRY_HAS=$old
run "image gone from the host: fetched from the registry by digest" 0 "reg/blog:previous=reg/blog@$old" "fetched from the registry"
HOST_HAS= REGISTRY_HAS=
run "image gone everywhere: a warning, and the deploy goes on" 0 "" "::warning::"
HOST_HAS=$old HEALTH=unhealthy
run "an unhealthy container is not kept" 0 "" "stays as it is"
HEALTH=healthy NEW=$old
run "a re-run with the same image keeps :previous" 0 "" "stays as it is"
RUNS= NEW=$fresh
run "nothing runs yet" 0 "" "stays as it is"
RUNS=$old NEW=
run "the new image is missing: the deploy stops" 1 "" "No such image"
[ "$fails" -eq 0 ] || { echo "$fails failed"; exit 1; }
