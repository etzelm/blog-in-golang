#!/bin/bash
# run.sh CASES BASE SNAPS OUT [shards] : a clean container, then the drawing in parallel; run again to carry on where it stopped
cd /home/user/g; docker rm -f cap >/dev/null 2>&1; mkdir -p $4; N=${5:-3}; for d in $4/*/; do [ -d "$d" ] && [ ! -f "$d/done.json" ] && rm -rf "$d"; done
docker run -d --name cap --init --ipc=host --network host -v /home/user/g:/g -v /home/user/g/tools:/tools mcr.microsoft.com/playwright:v1.66.1-noble sleep infinity >/dev/null
for s in $(seq 0 $((N-1))); do docker exec -d cap sh -c "xvfb-run -a node /tools/cap.mjs /g/$1 $2 /g/$3 /g/$4 $s/$N > /g/$4-$s.log 2>&1"; done
