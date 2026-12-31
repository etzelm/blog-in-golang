#!/bin/bash
# mkapp.sh WORKTREE OUTDIR : the app as web/e2e/Dockerfile lays it out, built on this machine
set -e
w=$1; o=$2; rm -rf $o; mkdir -p $o
(cd $w/blog && CGO_ENABLED=0 go build -o $o/blog-in-golang . && CGO_ENABLED=0 go build -o $o/fakeaws ./dev/cmd/fakeaws && go run ./dev/cmd/fixture -articles ../daemon/articles -out $o/articles.json)
cp -r $w/blog/templates $w/blog/public $w/blog/data $o/
(cd $w/blog && go run ./dev/cmd/minjs $o/public/js)
cp -r $w/realtor/test-data $o/realtor-test-data
[ -d $w/realtor/node_modules ] && (cd $w/realtor && COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack yarn build >/dev/null) && mkdir -p $o/realtor && cp -r $w/realtor/build $o/realtor/build
true
