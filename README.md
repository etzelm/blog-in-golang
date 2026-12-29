# Evidence kit for the redesign

Not part of the site and never merged. It measures; it changes nothing on the site.

## One command on the Mac

```
bash mac.sh
```

It takes the newest `develop`, builds the site with recorded data, starts it on 127.0.0.1 without AWS credentials, runs every check below, stops and removes everything it started, and prints one table of at most 40 lines. About 50 minutes; nobody has to do anything. New Chrome windows open again and again, sometimes four at once. For the timed parts Chrome and Safari are brought to the front, but only after the keyboard and mouse have been still for 5 seconds, and only a few times. Frame times, processor use at rest and redraws count only from a window that was in front or not covered: a covered sample is thrown away and taken again (three tries, two for redraws and Safari), then the row reads "unmeasured" with the reason. `results.json` says for each what the window was.

| Option | Meaning |
| --- | --- |
| `--ref NAME` | another branch or a commit |
| `--part LIST` | only these parts, with commas: `lh` `use` `phone` `cases` `pictures` `memory` `visits` `redraw` `safari` `iphone` `ipad` |
| `--types LIST` | for `lh` and `use`: only these pages: `home` `posts` `category` `article` `contact` |
| `--runs N` | Lighthouse runs (5; with fewer, a good result reads "unmeasured") |

| Part | What it does |
| --- | --- |
| `lh`, `use` | `measure.mjs`: Lighthouse, network logs, traces, frame times, memory, processor use in Chrome; response time over five new visits as a desktop and five as a phone, with the menu, the theme, the search, the scene's buttons and a link |
| (after a miss) | when home misses its load time (L5) or response time (U1), `lh` and `use` run once more for home with still pictures in place of the live scene, about 6 more minutes. It has its own line under the table and its own `homeStills` part in `results.json`, and never counts as a pass or a miss |
| `phone` | home on an emulated phone: weight in 30 s, heap; and on three fresh loads the heap at the start, after ten rounds to the foot and back, after 30 s of rest, after 20 and after 40 rounds, with what grew by kind |
| `cases` | home's weight in both themes, by day and after dark in Bend, and with High pressed on a medium card; layout shift when somebody opens the work history on a slow line and reads on. Four windows at a time; the quality is given, not probed |
| `pictures` | the real width and height of every picture in the articles, and layout shift when they arrive late, while the reader is in the text below the first one |
| `memory` | ten visits home and away, three times over, heap after a forced clean-up: with Chrome's back-button cache on, cleaned only at the start and the end (as `limits.md` words it) and after every visit (the reviewer's way), and with that cache off |
| `visits` | Lighthouse on home with a new profile, repeated, after a browser restart, and with Chrome's graphics cache emptied, three rounds; two more first visits; one with the profiler on, to name the functions |
| `redraw` | redraws a second in Chrome from the start of the page, and graphics memory |
| `safari` | `probe.js` in Safari on the Mac, a cold and a warm load, and the same redraw recording |
| `iphone`, `ipad` | the same in two simulators the kit makes and deletes. They draw with the Mac's graphics card, so they say nothing about real devices |

Every run gets its own folder in `~/blog-dev-evidence`; `results.json` there is the one file to pass on (under 100 KB): the table, the misses, and what the fixes need to know (old browser features and contrast by place, the ten heaviest files a page, long tasks by function, heap after every visit, Safari's redraws in blocks of five seconds). `samples.json` beside it holds the raw samples behind the response time, layout shift, frame time, processor, memory, weight and Safari rows, with a line on how each row follows from them. Neither names a folder, a person, a window or another program. `node report.mjs FOLDER` prints a table again. The limits are in `limits.md`, an unchanged copy; a number that is missing reads "unmeasured", never "pass". Exit code 0: it ran to the end and no must-pass limit was missed. 3: it ran to the end with misses. 1: it could not run. 130: it was stopped.

How it stays out of the way: no sudo, no settings changed, nothing installed but Lighthouse and puppeteer-core in this folder, nothing uploaded. The server listens on every network in the site's own code; the build swaps that one line for this test (`go build -overlay`), without touching the clone. Each Safari run uses a new port, so the first load is cold without clearing Safari's cache. A run that was killed outright is tidied up by the next start.

Never run on a real Mac by its author: everything that calls `open`, `lsappinfo`, `osascript`, `ioreg`, `simctl`, `pmset` or `caffeinate`, until Dec 28, 2026, when a full run went through in 33 minutes; the window list that tells "covered" from "not in front", and the parts `cases` and `pictures`, are newer than that run. `test/fakebin` has the stand-ins used on Linux.

## Older pieces

- `run-mac.sh ADDRESS`: the Chrome measurements alone, against any address, with a sign-in by hand.
- `probe.js`: paste into Safari's Web Inspector console on a real iPhone or iPad. 75 seconds.
- `pack.mjs`: cuts Safari recordings to processor and memory records and makes a zip.
- `rollback-drill.sh`: on the Studio, from a checkout of develop. Rolls the dev site back one image and forward again. Never touches production.

The network logs keep paths, sizes and times only: no headers, cookies or page contents.
