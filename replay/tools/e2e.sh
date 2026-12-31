#!/bin/bash
# e2e.sh WORKTREE APPDIR NAME args... : the repo's own browser tests against an app made by mkapp.sh, no network
w=$1; a=$2; n=$3; shift 3
docker rm -f $n >/dev/null 2>&1
exec docker run --rm --name $n --init --network none --ipc=host -e CI=1 -e APP_DIR=/app -e ARTICLES_FIXTURE=/app/articles.json -e LISTINGS_FIXTURE_DIR=/app/realtor-test-data -e PLAYWRIGHT_HTML_OPEN=never \
 -v $a:/app -v $w/web:/src:ro mcr.microsoft.com/playwright:v1.66.1-noble bash -c 'mkdir -p /e2e && cp -r /src/. /e2e/ && cd /e2e && exec node node_modules/@playwright/test/cli.js test "$@"' x "$@"
