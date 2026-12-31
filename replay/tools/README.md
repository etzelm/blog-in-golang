How to draw the page again (Linux with Docker, Go, Node):
1. `mkapp.sh WORKTREE APPDIR` builds the site as the tests run it; `live.sh WORKTREE APPDIR PORT` starts it (and refreshes scripts and styles).
2. Unpack `inputs/snaps-2a04eb0.tgz` into `snaps-dev/` and copy `inputs/grids` to `grids/`.
3. `run.sh cases-c.json http://127.0.0.1:PORT snaps-dev OUTDIR` draws the visits in the Playwright container; run it again to carry on where it stopped. For less, set QUICK (stops) and TIMES (ms) for `cap.mjs`; steps longer than 300 ms keep the live scene from starting.
4. `m.py OUT.jpg WIDTH COLUMNS visit/picture ...` puts pictures side by side, `ba.py` makes a before/after pair, `onesheet.py` the final sheet.
5. `e2e2.sh WORKTREE APPDIR NAME spec... --project=chromium-desktop` runs browser tests. One or two spec files at a time, or they time out.
`patch-heights.py` works around rounding in the software graphics driver; it is for test copies only.
