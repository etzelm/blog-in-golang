// The Milky Way: the map (ESO/S. Brunier, built once) is asked for once, by its
// hashed address, under a dark sky only; the page says whether the band is
// drawn (data-world-milkyway). Nothing is asked of any other host. A failing
// asset leaves a live scene without it. Clocks are pinned, weather is off.
import { test, expect } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });

// 7 PM on 27 December 2026 in Bend: the Sun far down, the Moon not yet up
const DARK = "2026-12-28T03:00:00Z";
const DAY = "2026-12-21T20:03:00Z";

async function open(page, time) {
  await page.addInitScript((f) => { if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", f); }, JSON.stringify({ y: 1, time }));
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  return page.evaluate(() => document.documentElement.dataset.world);
}
const watch = (page) => {
  const asked = [];
  page.on("request", (r) => { if (/milkyway\.bin/.test(r.url())) asked.push(r.url()); });
  return asked;
};
const notLive = async (page) => expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();

test("the footer credits the photograph", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".footer-credit a", { hasText: "ESO/S. Brunier" })).toHaveAttribute("href", "https://www.eso.org/public/images/eso0932a/");
});

test("@desktop-only a dark sky loads the map once and draws the band", async ({ page }) => {
  const asked = watch(page);
  if ((await open(page, DARK)) !== "live") return notLive(page);
  const tier = await page.evaluate(() => document.documentElement.dataset.worldTier);
  if (tier === "1") return expect(asked).toHaveLength(0);
  await expect(page.locator("html")).toHaveAttribute("data-world-milkyway", "1", { timeout: 30_000 });
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatch(/\/public\/terrain\/milkyway\.bin\?v=[0-9a-f]{10}$/);
  expect(new URL(asked[0]).origin).toBe(new URL(page.url()).origin);
});

test("@desktop-only by day nothing is asked for and no band is reported", async ({ page }) => {
  const asked = watch(page);
  if ((await open(page, DAY)) !== "live") return notLive(page);
  await expect(page.locator("html")).toHaveAttribute("data-world-milkyway", "0");
  expect(asked).toHaveLength(0);
});

test("@desktop-only a Milky Way map answering 404 leaves the scene live without it", async ({ page, allowFailure }) => {
  allowFailure("/public/terrain/milkyway.bin");
  await page.route("**/public/terrain/milkyway.bin*", (r) => r.fulfill({ status: 404, body: "no" }));
  if ((await open(page, DARK)) !== "live") return notLive(page);
  await expect(page.locator("html")).toHaveAttribute("data-world-milkyway", "0");
  await expect(page.locator("html")).toHaveAttribute("data-world", "live");
});
