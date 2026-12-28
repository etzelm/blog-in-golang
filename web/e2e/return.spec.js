// Coming back to the home page: the browser may show the page it kept (the
// back/forward cache) instead of loading it again, and the scene then starts a
// second time in a document that already carries the first one's state.
import { test, expect } from "./fixtures.js";

test.describe.configure({ timeout: 90_000 });

const world = (page) => page.evaluate(() => document.documentElement.dataset.world);
const settled = (page) => page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world) && !("worldResting" in document.documentElement.dataset), null, { timeout: 40_000 });

async function open(page) {
  await page.addInitScript(() => {
    const P = window.WebGL2RenderingContext?.prototype, get = P?.getParameter;
    if (P) P.getParameter = function (k) { return k === 0x9246 ? "Apple GPU" : get.call(this, k); };
    localStorage.setItem("terrain-quality", "low");
    localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1 }));
    addEventListener("pageshow", (e) => { window.__kept = e.persisted; });
  });
  await page.goto("/");
  await settled(page);
}

// what a visitor would miss: the text of every part of the page and its buttons
const whole = (page) =>
  page.evaluate(() => ({
    parts: [...document.querySelectorAll("header, main > section, footer")].map((el) => el.textContent.replace(/\s+/g, " ").trim().length > 20),
    name: document.querySelector("h1")?.textContent,
    buttons: [...document.querySelectorAll(".world-buttons .btn")].map((b) => b.textContent.trim()),
    explore: document.documentElement.dataset.explore || "0",
  }));

// presses beside the text, on the text and on the name, with what the device has
async function press(page, touch) {
  const { width, height } = page.viewportSize();
  for (const [x, y] of [[width - 4, height / 2], [width / 2, height / 2], [width / 2, 90]]) {
    // on a link the press would leave the page
    const link = await page.evaluate(([a, b]) => !!document.elementFromPoint(a, b)?.closest("a, button"), [x, y]);
    if (link) continue;
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  }
}

// Playwright switches the cache off, so this test starts a browser of its own:
// the full Chromium keeps the page. Playwright loses hold of a page that its
// Firefox keeps, and its WebKit keeps none: those two load it again, which must
// work as well, and then get the two events of a kept page by hand. The scene
// is live at the lowest quality; Firefox without a screen has no WebGL and shows
// the stills.
test("back to the home page: a press anywhere leaves it whole @smoke", async ({ playwright, browserName, baseURL }, testInfo) => {
  const use = testInfo.project.use;
  const browser = await playwright[browserName].launch(browserName === "chromium" ? { channel: "chromium", ignoreDefaultArgs: ["--disable-back-forward-cache"] } : {});
  try {
    const context = await browser.newContext({ baseURL, reducedMotion: "no-preference", viewport: use.viewport, deviceScaleFactor: 1, userAgent: use.userAgent, hasTouch: use.hasTouch, ...(browserName !== "firefox" && { isMobile: use.isMobile }) });
    const page = await context.newPage();
    await open(page);
    const before = await whole(page), first = await world(page);
    if (browserName !== "firefox") expect(first).toBe("live");
    expect(before.parts.length).toBeGreaterThan(4);
    const check = async () => {
      await settled(page);
      await press(page, use.hasTouch);
      expect(await whole(page)).toEqual(before);
      expect(await world(page)).toBe(first);
    };
    for (const path of ["/posts", "/contact"]) {
      await page.goto(path);
      // not goBack(): it waits for a load, and a kept page has none
      await page.evaluate(() => { setTimeout(() => history.back()); });
      await page.waitForURL("**:*/", { waitUntil: "commit" });
      await check();
      const kept = await page.evaluate(() => window.__kept);
      if (browserName === "chromium") expect(kept, "the browser kept the page").toBe(true);
      if (kept) continue;
      await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
      await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      await check();
    }
    if (first !== "live") return;
    // the controls still answer, once per press
    const html = page.locator("html"), explore = page.locator("button[data-explore]"), pause = page.locator("button[data-world-pause]");
    for (const on of ["1", "0"]) {
      await explore.dispatchEvent("click");
      await expect(html).toHaveAttribute("data-explore", on);
    }
    await pause.dispatchEvent("click");
    await expect(pause).toHaveAttribute("aria-pressed", "true");
  } finally {
    await browser.close();
  }
});
