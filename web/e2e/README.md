# Browser e2e suite

Playwright suite for the blog and the realtor demo. CI runs it in the
`studio-build` job (`bash web/e2e/run.sh`), so it gates Dependabot auto-merges.

## How it runs
- `web/e2e/Dockerfile` (build context: repo root) builds the blog binary, the
  article fixture from `daemon/articles`, and the realtor app, then copies them
  into `mcr.microsoft.com/playwright:v<version>-noble`.
- `run.sh` reads `@playwright/test` from `web/package.json` and uses it as the
  image tag, so the library and its browsers always match. A Dependabot bump of
  `@playwright/test` moves both.
- The container runs with `--network none`. The server uses
  `ARTICLES_FIXTURE` and `LISTINGS_FIXTURE_DIR` (no AWS). Requests to other
  hosts (`files.mitchelletzel.com` images, `accounts.google.com` sign-in) are
  fulfilled with stubs in `fixtures.js`, never sent.
- Nothing is bind-mounted, because the CI runner is itself a container on the
  host docker socket.

## Projects
| Project | Device | Set |
|---|---|---|
| chromium-desktop | Desktop Chrome | full (minus @mobile-only) |
| mobile-chromium | Pixel 7 | full (minus @desktop-only) |
| mobile-webkit | iPhone 15 | full (minus @desktop-only and @no-wk, the heavy world checks) |
| firefox-desktop | Desktop Firefox | @smoke |
| webkit-desktop | Desktop Safari | @smoke |
| tablet-chromium, tablet-chromium-landscape | Galaxy Tab S9 | @smoke |
| tablet-webkit, tablet-webkit-landscape | iPad (gen 11) | @smoke |

The run uses 3 workers. `warm-cache.js` requests every cached page once before
they start, because parallel first hits on one uncached URL corrupt the server's
page cache.

Every page visited must log no console errors and no CSP violations; axe runs
on `/`, `/posts` and `/article/4` in both themes and fails on serious or
critical violations.

## Commands
```bash
bash web/e2e/run.sh                 # full matrix, exit code = result
bash web/e2e/run.sh /tmp/e2e-out    # also copy test-results and the HTML report out
SHOTS=1 bash web/e2e/run.sh /tmp/x  # opt-in Firefox and iPhone screenshots
E2E_ARGS="--project=chromium-desktop" bash web/e2e/run.sh
E2E_BUILD=only bash web/e2e/run.sh  # build the image, then stop
E2E_BUILD=skip bash web/e2e/run.sh  # run on that image; runs may overlap
```

In CI the suite runs with 6 workers when the machine has the memory (6 GiB free), and the
`pages` part of the limits gate runs beside it on six CPUs of its own
(`--cpuset-cpus`); `seen` and `live` run after it, alone. The Build step of
`.github/workflows/studio-workflow.yml` prints its plan and the memory left
every 15 seconds.

## Rules
No fixed sleeps. In CI a failed test gets one retry: passing on it shows the
test as flaky with a warning on the pull request; failing twice fails the run. Emulated mobile WebKit is not a real
iPhone: touch, Safari UI chrome and real-device performance are not covered.

## The limits gate

`LIMITS=1 bash web/e2e/run.sh` runs `limits.mjs` in the same image instead of
the suite and checks every number against `limits.json`. A miss fails the build,
so it blocks the merge. `LIMITS_PARTS=pages,seen,live` picks some of its parts:

| Part | What it measures |
|---|---|
| pages | Lighthouse on every page type, phone and desktop (the middle of three runs), script weight, page weight, memory and processor use at rest. Home shows its still picture here: there is no graphics card |
| seen | When the largest paint and the main text really show, on a line as slow as Lighthouse's. Lighthouse works its times out, so it misses text that a script holds back with a timer |
| live | Home with the scene live: weight, memory, processor use at rest, memory after ten scrolls and after ten visits, layout shift over a visit, and how long scripts make a press wait |

For `live`, `limits-live.mjs` replaces the calls that draw with nothing, says
that the graphics card is a real one, and hands the scene its frame time, so that
the quality doesn't depend on the machine. Everything else runs as it does for a
visitor. A scene that isn't live fails the check, so it can't go back to measuring
the still picture unnoticed. The weight is taken after dark in Bend, when the
scene loads most: both themes, High pressed on a slower card, and a slow line.

After a miss, `seen` and `live` measure that visit twice more and the middle
counts. When all is well they take about three minutes.

What it can't see: frame times, graphics memory, what painting adds to a press,
real phones, and the weight of pictures on `files.mitchelletzel.com` (no
network). `../test/limits.test.js` holds the tests of the verdicts.
