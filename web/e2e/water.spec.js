// Lakes and rivers: the asset (USGS NHD, built once) is asked for once, by
// its hashed address, after the scene is live; the page reports what it drew
// (data-world-lakes, data-world-rivers). Nothing is asked of any other host.
// A failing asset leaves a live scene without water.
import { test, expect } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });

// the water is asked for after the ten probe frames; a pinned page draws only
// on demand, so the test asks for those frames (one scroll event a frame)
async function open(page) {
  await page.addInitScript(() => { if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1, time: "2026-12-21T20:03:00Z" })); });
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  const world = await page.evaluate(() => document.documentElement.dataset.world);
  if (world === "live") {
    await page.evaluate(async () => {
      for (let i = 0; i < 12 && !document.documentElement.dataset.worldFrameMs; i++) {
        window.dispatchEvent(new Event("scroll"));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      }
    });
    await page.waitForFunction(() => !!document.documentElement.dataset.worldFrameMs, null, { timeout: 30_000 });
  }
  return world;
}

test("@desktop-only the lakes and rivers load once, after the scene is live, and are drawn", async ({ page }) => {
  const asked = [];
  page.on("request", (r) => { if (/water\.bin/.test(r.url())) asked.push(r.url()); });
  if ((await open(page)) !== "live") return expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
  await expect(page.locator("html")).toHaveAttribute("data-world-lakes", "117", { timeout: 30_000 });
  await expect(page.locator("html")).toHaveAttribute("data-world-rivers", "341");
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatch(/\/public\/terrain\/water\.bin\?v=[0-9a-f]{10}$/);
  expect(new URL(asked[0]).origin).toBe(new URL(page.url()).origin);
});

test("@desktop-only a water asset answering 404 leaves the scene live without water", async ({ page, allowFailure }) => {
  allowFailure("/public/terrain/water.bin");
  await page.route(/\/public\/terrain\/water\.bin/, (r) => r.fulfill({ status: 404, body: "" }));
  const answered = page.waitForResponse(/\/public\/terrain\/water\.bin/, { timeout: 30_000 });
  if ((await open(page)) !== "live") return expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
  expect((await answered).status()).toBe(404);
  // the rejection is handled within the next frames
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await expect(page.locator("html")).toHaveAttribute("data-world", "live");
  await expect(page.locator("html")).not.toHaveAttribute("data-world-lakes", /./);
});
