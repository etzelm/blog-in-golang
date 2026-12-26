// The world's animation layer: light from the real sun and moon over Bend,
// the time control, pause and the frame budget. Assertions read the state the
// page publishes (data-world-sky, data-world-anim, data-world-clock), never
// pixels. terrain-freeze {"time": ISO} pins the wall clock and freezes the
// animation; a project on the static path asserts that and stops.
import { test, expect } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });

async function open(page, freeze) {
  // set only when absent, so a test can move the pin and reload
  if (freeze) await page.addInitScript((f) => { if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", f); }, JSON.stringify(freeze));
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  return page.evaluate(() => document.documentElement.dataset.world);
}
const state = (page) => page.evaluate(() => ({ ...document.documentElement.dataset }));
const staticOnly = async (page) => expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();

test("@desktop-only the scene follows the pinned Bend clock: day at noon, night at 10 PM, with a computed readout", async ({ page }) => {
  if ((await open(page, { y: 1, time: "2026-12-21T20:03:00Z" })) !== "live") return staticOnly(page);
  await expect(page.locator("html")).toHaveAttribute("data-world-sky", "day");
  await expect(page.locator("p[data-world-time]")).toHaveText(/^Bend 12:03 PM, sun 2[23]° above the horizon$/);
  expect((await state(page)).worldAnim).toBe("stop");
  await page.evaluate(() => localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1, time: "2026-12-22T06:00:00Z" })));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-world-sky", "night");
  await expect(page.locator("p[data-world-time]")).toHaveText(/^Bend 10:00 PM, sun \d+° below the horizon/);
});

test("@desktop-only the time control steps through the day by pointer and by keyboard", async ({ page }) => {
  if ((await open(page, { y: 1, time: "2026-12-26T22:14:00Z" })) !== "live") return staticOnly(page);
  const btn = page.getByRole("button", { name: /^Scene time:/ });
  await expect(btn).toHaveAccessibleName("Scene time: Now");
  await btn.click();
  await expect(btn).toHaveAccessibleName("Scene time: Midday");
  await expect(page.locator("html")).toHaveAttribute("data-world-clock", "day");
  await btn.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-world-clock", "golden");
  await expect(page.locator("html")).toHaveAttribute("data-world-sky", "golden");
  await page.keyboard.press("Space");
  await expect(page.locator("html")).toHaveAttribute("data-world-sky", "night");
  const box = await btn.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
});

test("@desktop-only pause stops the loop, is remembered, and a hidden tab stops it too", async ({ page }) => {
  if ((await open(page, { y: 1, animate: true })) !== "live") return staticOnly(page);
  // past the intro, with input: the loop runs on its budget
  await page.waitForFunction(() => ["run", "slow"].includes(document.documentElement.dataset.worldAnim), null, { timeout: 30_000 });
  const pause = page.getByRole("button", { name: "Pause animation" });
  await pause.click();
  await expect(page.getByRole("button", { name: "Play animation" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("data-world-anim", "stop");
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.world === "live", null, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Play animation" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Play animation" }).click();
  await page.waitForFunction(() => ["run", "slow"].includes(document.documentElement.dataset.worldAnim), null, { timeout: 30_000 });
  // hidden tab
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("html")).toHaveAttribute("data-world-anim", "stop");
  const draws = await page.evaluate(() => document.querySelector("[data-hero]").__world.draws);
  await page.waitForTimeout(3500);
  expect(await page.evaluate(() => document.querySelector("[data-hero]").__world.draws)).toBe(draws);
});
