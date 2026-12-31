#!/bin/bash
# live.sh WORKTREE APPDIR PORT : refresh a test copy of the app with the worktree's scripts, styles and templates
set -e
w=$1; a=$2; fuser -k $3/tcp >/dev/null 2>&1 || true
rm -rf /tmp/js.$3; cp -r $w/blog/public/js /tmp/js.$3; (cd $w/blog && go run ./dev/cmd/minjs /tmp/js.$3 >/dev/null); cp -r /tmp/js.$3/. $a/public/js/; cp $w/blog/public/css/* $a/public/css/; cp -r $w/blog/templates/. $a/templates/
cp -r $a $a.e2e.new; rm -rf $a.e2e; mv $a.e2e.new $a.e2e
python3 /home/user/g/tools/patch-heights.py $a
cd /home/user/g; setsid bash tools/serve.sh $a $3 > serve-$3.log 2>&1 &
sleep 1.5
