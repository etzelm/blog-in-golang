#!/usr/bin/env bash
# One command for the Mac: bash run-mac.sh https://<blog-dev address>
set -euo pipefail
cd "$(dirname "$0")"; site=${1:?usage: bash run-mac.sh https://the-blog-dev-address}; out="$HOME/blog-dev-evidence"
command -v node >/dev/null || { echo "Node 22 or newer is needed (brew install node)"; exit 1; }
npm install --no-audit --no-fund
mkdir -p "$out"; pmset -g batt > "$out/power.txt" 2>/dev/null || true
caffeinate -dims node measure.mjs "$site" --out "$out" 2>&1 | tee "$out/measure.log"
(cd "$HOME" && rm -f blog-dev-evidence.zip && zip -qr blog-dev-evidence.zip blog-dev-evidence) && ls -lh "$HOME/blog-dev-evidence.zip"
