# Evidence kit for the redesign on blog-dev

Not part of the site and never merged. It measures; it changes nothing on the site.

- `run-mac.sh <blog-dev address>`: Lighthouse (five runs a page type, phone and desktop), network logs, traces, frame times, memory and processor use in Chrome. About 30 minutes. Leave the Mac plugged in and the Chrome window in front.
- `probe.js`: paste into Safari's Web Inspector console on the Mac, the iPhone or the iPad. 75 seconds.
- `pack.mjs`: cuts Safari recordings to processor and memory records, then makes `~/blog-dev-evidence.zip`. `run-mac.sh` runs it at the end; run it again after the Safari steps.
- `rollback-drill.sh`: on the Studio, from a checkout of develop. Rolls the dev site back one image and forward again, with times. Never touches production.

The files land in `~/blog-dev-evidence`, zipped as `~/blog-dev-evidence.zip`. The network logs keep paths, sizes and times only: no headers, cookies or page contents. The browser profile used for the sign-in is deleted at the end.
