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
```

## Rules
One worker, no retries, no fixed sleeps. Emulated mobile WebKit is not a real
iPhone: touch, Safari UI chrome and real-device performance are not covered.
