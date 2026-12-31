#!/bin/bash
# grids.sh HOUR : the site's own cloud grid for one replayed hour, from NOAA's archives (GOES-18 products, GFS) and that hour's airport reports
cd /home/user/g; h=$1; old=$2; o=grids/$h${old:+.oldobs}; [ -s $o.bin ] && exit 0
python3 - $h <<'P' > grids/raw/$h.txt
import json,sys
m=json.load(open(f'inputs/{sys.argv[1]}/meta.json'))
for k in('KBDN','KRDM'):
    r=(m['inputs'].get(k) or '').rstrip('=')
    if r: print('METAR',r)
P
t=$(python3 -c "import json;print(json.load(open('inputs/$h/meta.json'))['now'].replace('+00:00','Z'))")
timeout 170 ./cloudgrid -time $t $([ -z "$old" ] && echo -metar grids/raw/$h.txt) -out $o.tmp > grids/log/$h$old.log 2>&1 && mv $o.tmp $o.bin
