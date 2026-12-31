#!/bin/bash
# e2epic.sh APPDIR NAME args: one test, its test-results pictures end up in res-NAME
cd /home/user/g; a=$1; n=$2; shift 2; mkdir -p res-$n
timeout 100 docker run --rm --name t4$n --init --network none --ipc=host -e CI=1 -e APP_DIR=/app -e ARTICLES_FIXTURE=/app/articles.json -e LISTINGS_FIXTURE_DIR=/app/realtor-test-data -e PLAYWRIGHT_HTML_OPEN=never -v $PWD/$a:/app -v /home/claude/wt-fix/web:/src:ro -v $PWD/res-$n:/res mcr.microsoft.com/playwright:v1.66.1-noble bash -c 'mkdir -p /e2e && cp -r /src/. /e2e/ && cd /e2e && node node_modules/@playwright/test/cli.js test "$@"; cp $(find test-results -name "*.png" | head -3) /res/' x "$@" 2>&1 | grep -E "teeth|✓|✘|Received|Error" | cut -c1-300
