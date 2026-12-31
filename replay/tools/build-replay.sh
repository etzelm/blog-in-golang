#!/bin/bash
# build-replay.sh WORKTREE OUT : the site's server with replayed inputs and clock (go build -overlay; the repo is untouched)
set -e
w=$1/blog; o=$(mktemp -d); cp /mnt/project-files/website-glance/tools/replay.go.txt $o/replay.go
sed 's/now:       time.Now,/now:       ReplayNow,/' $w/src/upstream/upstream.go > $o/upstream.go
sed 's/now: time.Now, Mode/now: upstream.ReplayNow, Mode/' $w/src/weather/service.go > $o/service.go
grep -q ReplayNow $o/upstream.go && grep -q ReplayNow $o/service.go
cat > $o/overlay.json <<J
{"Replace":{"$w/src/upstream/chaos_stub.go":"$o/replay.go","$w/src/upstream/upstream.go":"$o/upstream.go","$w/src/weather/service.go":"$o/service.go"}}
J
cd $w && CGO_ENABLED=0 go build -overlay $o/overlay.json -o $2 .
