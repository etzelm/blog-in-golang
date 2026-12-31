#!/bin/bash
# snap.sh REPLAY_BIN APPDIR INPUTS OUT : /api/weather for every hour, built by the site's own code
bin=$1 app=$2 inp=$3 out=$4; mkdir -p $out
one(){ d=$1; k=$(basename $d); p=$2; now=$(python3 -c "import json;print(json.load(open('$d/meta.json'))['now'])")
 cd $app; ARTICLES_FIXTURE=$app/articles.json LISTINGS_FIXTURE_DIR=$app/realtor-test-data PR_COUNT=off WEATHER=live WEATHER_CACHE_DIR= PORT=$p REPLAY_DIR=$d REPLAY_NOW=$now $bin > $out/$k.log 2>&1 & pid=$!
 for i in $(seq 40); do curl -sf localhost:$p/healthz >/dev/null && break; sleep .1; done
 curl -s localhost:$p/api/weather >/dev/null; sleep 2.4; curl -s localhost:$p/api/weather >/dev/null; sleep .6; curl -s localhost:$p/api/weather > $out/$k.json; kill $pid; }
export -f one; export bin app out
i=0; for d in $inp/*/; do d=${d%/}; [ -f $d/meta.json ] || continue; echo "$d $((${PB:-9200}+i%6))"; i=$((i+1)); done > $out/jobs
for s in 0 1 2 3 4 5; do awk -v s=$s 'NR%6==s' $out/jobs | while read d p; do one $d $((${PB:-9200}+s)); done & done; wait
