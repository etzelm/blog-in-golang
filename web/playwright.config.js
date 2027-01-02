import { availableParallelism } from "node:os";
import { defineConfig, devices } from "@playwright/test";
import { PULL_COUNT } from "./e2e/pull-count.js";

// The suite runs inside the blog-e2e image (web/e2e/run.sh): the Go server and
// its fixtures live in /app, the tests in /e2e. See web/e2e/Dockerfile.
const appDir = process.env.APP_DIR || "/app";
const PORT = 8080;
const baseURL = `http://127.0.0.1:${PORT}`;
// outage.spec.js: fake DynamoDB endpoint and the server that reads from it.
const FAKE_DDB_PORT = 8151;
const OUTAGE_PORT = 8081;
const OUTAGE_URL = `http://127.0.0.1:${OUTAGE_PORT}`;
const shots = process.env.SHOTS === "1";
// The image sets CI=1, so these hold for every containerised run.
const ci = !!process.env.CI;

const smoke = { grep: /@smoke/, grepInvert: /@mobile-only/ };
// @faults (faults.spec.js, layer 1 fault injection) runs once, on chromium-desktop
const full = { grepInvert: /@desktop-only|@faults/ };
const desktopFull = { grepInvert: /@mobile-only/ };
// mobile-webkit runs the suite except the heavy world checks tagged @no-wk
// (the Chromium projects run those; see world.spec.js).
const webkitCore = { grepInvert: /@desktop-only|@no-wk|@faults/ };

const suiteProjects = [
  { name: "chromium-desktop", use: { ...devices["Desktop Chrome"] }, ...desktopFull },
  { name: "mobile-chromium", use: { ...devices["Pixel 7"] }, ...full },
  // softwareGL: WebKit draws WebGL on Mesa's software rasteriser in the container
  // but reports "Apple GPU"; fixtures.js names it so world.js takes the stills,
  // the path its visitors get. The live world runs on the Chromium projects.
  { name: "mobile-webkit", use: { ...devices["iPhone 15"] }, metadata: { softwareGL: "llvmpipe (WebKit, masked)" }, ...webkitCore },
  { name: "firefox-desktop", use: { ...devices["Desktop Firefox"] }, ...smoke },
  { name: "webkit-desktop", use: { ...devices["Desktop Safari"] }, metadata: { softwareGL: "llvmpipe (WebKit, masked)" }, ...smoke },
  // Tablets, both ways up: the smoke set, which holds the layout, overflow,
  // menu, theme and first-view checks at every page type.
  { name: "tablet-chromium", use: { ...devices["Galaxy Tab S9"] }, ...smoke },
  { name: "tablet-chromium-landscape", use: { ...devices["Galaxy Tab S9 landscape"] }, ...smoke },
  { name: "tablet-webkit", use: { ...devices["iPad (gen 11)"] }, metadata: { softwareGL: "llvmpipe (WebKit, masked)" }, ...smoke },
  { name: "tablet-webkit-landscape", use: { ...devices["iPad (gen 11) landscape"] }, metadata: { softwareGL: "llvmpipe (WebKit, masked)" }, ...smoke },
].map((p) => ({ ...p, testIgnore: /shots\.spec\.js/ }));

// Opt-in screenshots for review (SHOTS=1): only shots.spec.js runs.
const shotProjects = [
  {
    name: "shots-firefox-desktop",
    use: { ...devices["Desktop Firefox"], viewport: { width: 1440, height: 900 } },
    testMatch: /shots\.spec\.js/,
  },
  {
    name: "shots-mobile-webkit",
    use: { ...devices["iPhone 15"], viewport: { width: 390, height: 844 } },
    testMatch: /shots\.spec\.js/,
  },
];

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/warm-cache.js",
  testMatch: /.*\.spec\.js/,
  fullyParallel: false,
  // The world tests freeze the camera (terrain-freeze), so they do not depend
  // on frame timing; a few workers share the one Go server. A fourth where the
  // machine has cores to spare: with 1,000 tests three came to 12 minutes on a
  // busy day, all the time the run has.
  workers: availableParallelism() >= 8 ? 4 : 3,
  // One more try in CI, where a busy machine can hold a frame past a wait. A
  // test passes only when its retry passes from the start; it is then shown as
  // flaky, and failures-reporter.js puts a warning on the pull request. A real
  // failure fails both tries.
  retries: ci ? 1 : 0,
  // A stalled run fails with its output instead of holding the runner: the
  // whole run gets 12 minutes (about 8 on a quiet machine) and stops after 10
  // failures. Each failure prints when it happens (failures-reporter.js).
  globalTimeout: ci ? 20 * 60_000 : 0, // 12 min ran out on a loaded runner (PR #1193, run 53233769811); retries need room
  maxFailures: ci ? 10 : 0,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: [["list"], ["./e2e/failures-reporter.js"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  outputDir: "test-results",
  use: {
    baseURL,
    colorScheme: "dark",
    // The CSS opts into cross-document view transitions and the theme toggle uses
    // startViewTransition, both only when motion is allowed. Headless browsers
    // abort them with uncaught "Transition was aborted" / "Skipped ViewTransition"
    // errors on navigation, so the suite runs with reduced motion (deterministic).
    reducedMotion: "reduce",
    trace: "off",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: `${appDir}/blog-in-golang`,
      cwd: appDir,
      url: `${baseURL}/healthz`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        PORT: String(PORT),
        ARTICLES_FIXTURE: process.env.ARTICLES_FIXTURE || `${appDir}/articles.json`,
        LISTINGS_FIXTURE_DIR: process.env.LISTINGS_FIXTURE_DIR || `${appDir}/realtor-test-data`,
        // recorded weather states served by ?state= (CI has no network)
        WEATHER: "fixtures",
        PR_COUNT: String(PULL_COUNT),
        // article picture copies taken as uploaded: the server cannot ask the
        // files host, and the pages stub it (article-pictures.spec.js)
        PICTURES_LIVE: "1",
      },
    },
    // Data outage (outage.spec.js): a fake DynamoDB endpoint with switchable
    // faults, and a second server that reads its articles from it. Loopback
    // only; no AWS, no network.
    {
      command: `${appDir}/fakeaws -addr 127.0.0.1:${FAKE_DDB_PORT} -articles ${appDir}/articles.json`,
      cwd: appDir,
      port: FAKE_DDB_PORT,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `${appDir}/blog-in-golang`,
      cwd: appDir,
      url: `${OUTAGE_URL}/healthz`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        PORT: String(OUTAGE_PORT),
        ARTICLES_FIXTURE: "",
        ARTICLES: "Test-Articles",
        AWS_ENDPOINT_URL_DYNAMODB: `http://127.0.0.1:${FAKE_DDB_PORT}`,
        AWS_ACCESS_KEY_ID: "fake-e2e",
        AWS_SECRET_ACCESS_KEY: "fake-e2e",
        AWS_REGION: "us-west-2",
        AWS_EC2_METADATA_DISABLED: "true",
        WEATHER: "fixtures",
        PR_COUNT: "off",
        LISTINGS_FIXTURE_DIR: process.env.LISTINGS_FIXTURE_DIR || `${appDir}/realtor-test-data`,
      },
    },
  ],
  projects: shots ? shotProjects : suiteProjects,
});
