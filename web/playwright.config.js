import { defineConfig, devices } from "@playwright/test";

// The suite runs inside the blog-e2e image (web/e2e/run.sh): the Go server and
// its fixtures live in /app, the tests in /e2e. See web/e2e/Dockerfile.
const appDir = process.env.APP_DIR || "/app";
const PORT = 8080;
const baseURL = `http://127.0.0.1:${PORT}`;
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
  // on frame timing; a few workers share the one Go server.
  workers: 3,
  retries: 0,
  // A stalled run fails with its output instead of holding the runner: the
  // whole run gets 12 minutes (about 4 on a quiet machine) and stops after 10
  // failures. Each failure prints when it happens (failures-reporter.js).
  globalTimeout: ci ? 12 * 60_000 : 0,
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
  webServer: {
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
    },
  },
  projects: shots ? shotProjects : suiteProjects,
});
