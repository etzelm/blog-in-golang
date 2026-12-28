#!/bin/bash
# Tests the window check on Linux: each case in a folder of its own, at the same time.
cd "$(dirname "$0")" || exit 1; bad=0; pids=""
for c in a b c d e f g; do d=$(mktemp -d); KIT_FAKE_MAC=1 FAKE_STATE=$d PATH="$PWD/fakebin:$PATH" node window.mjs $c & pids="$pids $!"; done
FAKE_LOCKED=1 KIT_FAKE_MAC=1 FAKE_STATE=$(mktemp -d) PATH="$PWD/fakebin:$PATH" node -e 'import("../lib.mjs").then(async (l) => { const g = l.windowGuard({ pid: async () => 1, forward: async () => {} }); const r = await g.sample("x", async () => 1); console.log(r.window.clean === false && /locked/.test(r.window.window) ? "ok   screen locked" : "FAIL screen locked"); })' || bad=1
for p in $pids; do wait "$p" || bad=1; done; exit $bad
