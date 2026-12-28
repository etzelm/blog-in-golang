# Evidence kit for the redesign

Not part of the site and never merged. It measures; it changes nothing on the site.

## One command on the Mac

```
bash mac.sh
```

It takes the newest `develop`, builds the site with recorded data, starts it on 127.0.0.1 without AWS credentials, runs every check below, stops and removes everything it started, and prints one table of at most 40 lines. About 40 minutes; nobody has to do anything. Chrome and Safari come to the front while they are measured.

| Option | Meaning |
| --- | --- |
| `--ref NAME` | another branch or a commit |
| `--part LIST` | only these parts, with commas: `lh` `use` `phone` `memory` `visits` `redraw` `safari` `iphone` `ipad` |
| `--types LIST` | for `lh` and `use`: only these pages: `home` `posts` `category` `article` `contact` |
| `--runs N` | Lighthouse runs (5; with fewer, a good result reads "unmeasured") |

| Part | What it does |
| --- | --- |
| `lh`, `use` | `measure.mjs`: Lighthouse, network logs, traces, frame times, memory, processor use in Chrome |
| `phone` | home on an emulated phone: weight in 30 s, heap |
| `memory` | ten visits home and away, with Chrome's back-button cache on and off, heap after a forced clean-up |
| `visits` | Lighthouse on home with a new profile, repeated, after a browser restart, and with Chrome's graphics cache emptied, three rounds |
| `redraw` | redraws a second in Chrome from the start of the page, and graphics memory |
| `safari` | `probe.js` in Safari on the Mac, a cold and a warm load, and the same redraw recording |
| `iphone`, `ipad` | the same in two simulators the kit makes and deletes. They draw with the Mac's graphics card, so they say nothing about real devices |

Every run gets its own folder in `~/blog-dev-evidence`; `results.json` there holds the table, the misses and their causes. `node report.mjs FOLDER` prints a table again. The limits are in `limits.md`, an unchanged copy; a number that is missing reads "unmeasured", never "pass". Exit code 0: it ran to the end, misses or not. 1: it could not. 130: it was stopped.

How it stays out of the way: no sudo, no settings changed, nothing installed but Lighthouse and puppeteer-core in this folder, nothing uploaded. The server listens on every network in the site's own code; the build swaps that one line for this test (`go build -overlay`), without touching the clone. Each Safari run uses a new port, so the first load is cold without clearing Safari's cache. A run that was killed outright is tidied up by the next start.

Never run on a real Mac by its author: everything that calls `open`, `lsappinfo`, `osascript`, `ioreg`, `simctl`, `pmset` or `caffeinate`. `test/fakebin` has the stand-ins used on Linux.

## Older pieces

- `run-mac.sh ADDRESS`: the Chrome measurements alone, against any address, with a sign-in by hand.
- `probe.js`: paste into Safari's Web Inspector console on a real iPhone or iPad. 75 seconds.
- `pack.mjs`: cuts Safari recordings to processor and memory records and makes a zip.
- `rollback-drill.sh`: on the Studio, from a checkout of develop. Rolls the dev site back one image and forward again. Never touches production.

The network logs keep paths, sizes and times only: no headers, cookies or page contents.
