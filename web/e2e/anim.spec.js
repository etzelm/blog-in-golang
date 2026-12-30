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

test("@desktop-only the time machine's slider goes through today by keyboard, and back to now", async ({ page }) => {
  if ((await open(page, { y: 1, time: "2026-12-26T22:14:00Z" })) !== "live") return staticOnly(page);
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-world-clock", "now");
  await page.getByRole("button", { name: "Time machine" }).focus();
  await page.keyboard.press("Enter");
  const slider = page.getByRole("slider", { name: "Time in Bend" });
  await expect(slider).toBeFocused();
  // opening it changes nothing in the picture
  await expect(html).toHaveAttribute("data-world-clock", "now");
  await page.keyboard.press("End");
  await expect(html).toHaveAttribute("data-world-clock", "moment");
  await expect(html).toHaveAttribute("data-world-sky", "night");
  await expect(slider).toHaveAttribute("aria-valuetext", /^Today, 11:[45]\d PM$/);
  await page.keyboard.press("Escape");
  const btn = page.getByRole("button", { name: "Time machine" });
  await expect(btn).toBeFocused();
  await expect(html).toHaveAttribute("data-world-clock", "now");
  await expect(html).toHaveAttribute("data-world-sky", "day");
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

// The star sky: with the pinned night clock the scene reports how many catalogue stars are above
// the horizon and bright enough (data-world-stars); by day it reports 0 and never asks for the
// catalogue. The expected number is recomputed in the page with the shipped modules (the unit tests
// check the maths against the US Naval Observatory), and one literal guards the pinned night.
const NIGHT = "2026-12-22T06:00:00Z";
const STARS_AT_NIGHT = 1170;

test("@desktop-only the pinned night shows the real star count, loaded after first paint", async ({ page }) => {
  const asked = [];
  page.on("request", (r) => { if (/\/public\/terrain\/stars\.bin/.test(r.url())) asked.push(r.url()); });
  if ((await open(page, { y: 1, time: NIGHT })) !== "live") return staticOnly(page);
  await expect(page.locator("html")).toHaveAttribute("data-world-sky", "night");
  await expect(page.locator("html")).not.toHaveAttribute("data-world-stars", "0");
  const shown = Number(await page.locator("html").getAttribute("data-world-stars"));
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatch(/stars\.bin\?v=[0-9a-f]{10}$/);
  const want = await page.evaluate(async (iso) => {
    const hero = document.querySelector("[data-hero]");
    const base = new URL(hero.dataset.terrainSrc, location.href);
    const [st, as] = await Promise.all([import(new URL("stars.js", base)), import(new URL("astro.js", base))]);
    const cat = st.decodeStars(await (await fetch(hero.dataset.starsSrc)).arrayBuffer());
    const ms = Date.parse(iso);
    return st.visibleCount(cat, st.starFrame(ms), st.skyLimits(as.skyState(ms)).lim);
  }, NIGHT);
  expect(shown).toBe(want);
  expect(shown).toBe(STARS_AT_NIGHT);
});

test("@desktop-only the pinned day shows no stars and never asks for the catalogue", async ({ page }) => {
  const asked = [];
  page.on("request", (r) => { if (/stars\.bin/.test(r.url())) asked.push(r.url()); });
  if ((await open(page, { y: 1, time: "2026-12-21T20:03:00Z" })) !== "live") return staticOnly(page);
  await expect(page.locator("html")).toHaveAttribute("data-world-sky", "day");
  await expect(page.locator("html")).toHaveAttribute("data-world-stars", "0");
  expect(asked).toHaveLength(0);
});
