#!/bin/bash
# serve.sh APPDIR PORT : the unchanged server for the pages (weather answers come from front.mjs)
cd $1 && ARTICLES_FIXTURE=$PWD/articles.json LISTINGS_FIXTURE_DIR=$PWD/realtor-test-data WEATHER=off PR_COUNT=off PORT=$2 exec ./blog-in-golang
