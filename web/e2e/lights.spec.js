// Town lights: the asset (VIIRS radiance, built once) is asked for once, by its
// hashed address, when the scene time is dark; the page reports what it drew
// (data-world-lamps, data-world-sky-glow). Nothing is asked of another host.
import { test, expect } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });

const NIGHT = "2026-12-28T05:00:00Z";
const DAY = "2026-12-21T20:03:00Z";

async function open(page, time) {
  await page.addInitScript((t) => { if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1, time: t })); }, time);
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  return page.evaluate(() => document.documentElement.dataset.world);
}
const still = async (page) => expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();

test("@desktop-only the town lights load once at night and are drawn", async ({ page }) => {
  const asked = [];
  page.on("request", (r) => { if (/lights\.bin/.test(r.url())) asked.push(r.url()); });
  if ((await open(page, NIGHT)) !== "live") return still(page);
  await expect(page.locator("html")).toHaveAttribute("data-world-lamps", /^[1-9]\d{3,}$/, { timeout: 30_000 });
  await expect(page.locator("html")).toHaveAttribute("data-world-sky-glow", /^\d+\.\d\d$/);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatch(/\/public\/terrain\/lights\.bin\?v=[0-9a-f]{10}$/);
  expect(new URL(asked[0]).origin).toBe(new URL(page.url()).origin);
});

test("@desktop-only by day the lights are not asked for", async ({ page }) => {
  const asked = [];
  page.on("request", (r) => { if (/lights\.bin/.test(r.url())) asked.push(r.url()); });
  if ((await open(page, DAY)) !== "live") return still(page);
  // the later assets are asked for after ten probe frames; a pinned page draws on demand
  await page.evaluate(async () => {
    for (let i = 0; i < 12 && !document.documentElement.dataset.worldFrameMs; i++) {
      window.dispatchEvent(new Event("scroll"));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
  });
  await expect(page.locator("html")).toHaveAttribute("data-world-lakes", "117", { timeout: 30_000 });
  expect(asked).toHaveLength(0);
});

test("@desktop-only a lights asset answering 404 leaves the scene live without them", async ({ page, allowFailure }) => {
  allowFailure("/public/terrain/lights.bin");
  await page.route(/\/public\/terrain\/lights\.bin/, (r) => r.fulfill({ status: 404, body: "" }));
  const answered = page.waitForResponse(/\/public\/terrain\/lights\.bin/, { timeout: 30_000 });
  if ((await open(page, NIGHT)) !== "live") return still(page);
  expect((await answered).status()).toBe(404);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await expect(page.locator("html")).toHaveAttribute("data-world", "live");
  await expect(page.locator("html")).not.toHaveAttribute("data-world-lamps", /./);
});
