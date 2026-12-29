// A visit that starts at a link target (/#experience, the search box offers it)
// on a slow connection and reads on. The scene comes up seconds after the first
// paint, the web fonts may come late: neither may move the text under the
// reader. Layout shift is what Chromium counts; the other engines don't report
// it, so this file has nothing to say about them.
import { test, expect } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });
test.describe.configure({ timeout: 90_000 });

const LIMIT = 0.1; // of the whole visit, see limits.json
const SLOW_4G = { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 0.75e6 / 8 };

// graphics: "card" shows the live scene at the lowest quality; "none" is what
// the machine really has, software WebGL, which the page takes the stills for
async function open(page, hash, { graphics = "card", slow = true } = {}) {
  await page.addInitScript((card) => {
    if (card) {
      const P = window.WebGL2RenderingContext.prototype, get = P.getParameter;
      P.getParameter = function (k) { return k === 0x9246 ? "Apple GPU" : get.call(this, k); };
      localStorage.setItem("terrain-quality", "low");
      localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1 }));
    }
    window.__shifts = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__shifts.push({
      value: e.value,
      at: Math.round(e.startTime),
      moved: e.sources.map((s) => { const n = s.node?.nodeType === 1 ? s.node : s.node?.parentElement; return n ? `${n.tagName}.${n.className} ${Math.round(s.previousRect.y)} to ${Math.round(s.currentRect.y)}` : "?"; }),
    }))).observe({ type: "layout-shift", buffered: true });
  }, graphics === "card");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  if (slow) await cdp.send("Network.emulateNetworkConditions", SLOW_4G);
  await page.goto("/" + hash, { waitUntil: "commit" });
  await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length);
}
const world = (page) => page.evaluate(() => document.documentElement.dataset.world || "");
const readOn = async (page, times) => {
  for (let i = 0; i < times; i++) {
    await page.mouse.wheel(0, 60);
    await page.waitForTimeout(120);
  }
};
// reads on from the first paint until well after the page has settled
async function visit(page) {
  const { width, height } = page.viewportSize();
  await page.mouse.move(width / 2, height / 2);
  const from = Date.now();
  while (!(await world(page)) && Date.now() - from < 45_000) await readOn(page, 2);
  await readOn(page, 10);
}
const expectStill = async (page) => {
  const shifts = await page.evaluate(() => window.__shifts);
  expect(shifts.reduce((n, s) => n + s.value, 0), `layout shift: ${JSON.stringify(shifts)}`).toBeLessThanOrEqual(LIMIT);
};
// what the work history holds for the scene, in px
const room = (page) => page.evaluate(() => [".route-strip", ".map-btn"].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().height)));

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium reports layout shift");
});

// all of them on a phone, where the shifts were largest; two on a desktop, whose
// scene takes long to start without a graphics card
for (const hash of ["#featured", "#education", "#about", "#experience", "#job-2", "#skills", "#writing"]) {
  const tags = ["#experience", "#writing"].includes(hash) ? "@no-wk" : "@no-wk @mobile-only";
  test(`${hash}: the text stays put when the scene comes up ${tags}`, async ({ page }) => {
    await open(page, hash);
    await visit(page);
    expect(await world(page)).toBe("live");
    expect((await room(page)).every((h) => h > 40)).toBe(true);
    await expectStill(page);
  });
}

test("the list above is every section of the page @no-wk", async ({ page }) => {
  await page.goto("/");
  expect(await page.locator("main > section[id]").evaluateAll((all) => all.map((s) => s.id))).toEqual(["featured", "education", "about", "experience", "skills", "writing"]);
});

// the browser puts the reader back on the line, before the scene is there
test("loaded again further down: the same line, and it stays put @no-wk", async ({ page }) => {
  await open(page, "", { slow: false });
  await page.waitForFunction(() => document.documentElement.dataset.world === "live");
  const top = () => page.evaluate(() => Math.round(document.querySelector("#skills").getBoundingClientRect().top));
  await page.evaluate(() => scrollTo({ top: document.querySelector("#skills").getBoundingClientRect().top + scrollY - 100, behavior: "instant" }));
  await expect.poll(top, { timeout: 30_000 }).toBe(100);
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.world === "live");
  await expectStill(page);
  expect(Math.abs((await top()) - 100)).toBeLessThanOrEqual(2);
});

test("no scene after all: nothing jumps, no gap is left behind the first visit @no-wk", async ({ page }) => {
  await open(page, "#skills", { graphics: "none", slow: false });
  await visit(page);
  expect(await world(page)).toBe("static");
  await expectStill(page);
  // the room goes once it is below the screen
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await expect.poll(() => room(page), { timeout: 30_000 }).toEqual([0, 0]);
  await expectStill(page);
  // the next visit never makes it
  await page.evaluate(() => { location.hash = "#experience"; });
  await page.reload();
  expect(await room(page)).toEqual([0, 0]);
  await expect.poll(() => world(page), { timeout: 30_000 }).toBe("static");
  await expectStill(page);
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  test("never makes room for a scene it won't show @no-wk", async ({ page }) => {
    await open(page, "#experience", { slow: false });
    expect(await room(page)).toEqual([0, 0]);
    await expect.poll(() => world(page), { timeout: 30_000 }).toBe("static");
    expect(await room(page)).toEqual([0, 0]);
    await expectStill(page);
  });
});
