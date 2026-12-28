// The planets: with the pinned night clock the scene names the planets that
// are above the horizon and bright enough (data-world-planets); by day none.
// The expected names are recomputed in the page with the shipped modules (the
// unit tests check the maths against JPL Horizons), and one literal guards
// the pinned night. No request leaves the page for them: they are computed.
import { test, expect } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });

const NIGHT = "2026-12-22T06:00:00Z";

async function open(page, freeze) {
  await page.addInitScript((f) => { if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", f); }, JSON.stringify(freeze));
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  return page.evaluate(() => document.documentElement.dataset.world);
}

test("@desktop-only the pinned night names the planets that are up, computed in the page", async ({ page }) => {
  const asked = [];
  page.on("request", (r) => { if (/planet/i.test(r.url()) && !/planets\.js/.test(r.url())) asked.push(r.url()); });
  if ((await open(page, { y: 1, time: NIGHT })) !== "live") return expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
  await expect(page.locator("html")).toHaveAttribute("data-world-sky", "night");
  await expect(page.locator("html")).toHaveAttribute("data-world-planets", /\S/);
  const shown = await page.locator("html").getAttribute("data-world-planets");
  const want = await page.evaluate(async (iso) => {
    const base = new URL(document.querySelector("[data-hero]").dataset.terrainSrc, location.href);
    const [pl, st, as] = await Promise.all(["planets.js", "stars.js", "astro.js"].map((m) => import(new URL(m, base))));
    const ms = Date.parse(iso);
    return pl.planetsUp(pl.planetsAt(ms), st.starFrame(ms), st.skyLimits(as.skyState(ms)).lim).join(" ");
  }, NIGHT);
  expect(shown).toBe(want);
  // 10 PM in Bend on 21 December 2026: Jupiter low in the east, Saturn in the south-west
  expect(shown).toBe("Jupiter Saturn");
  expect(asked).toHaveLength(0);
});

test("@desktop-only the pinned day shows no planets", async ({ page }) => {
  if ((await open(page, { y: 1, time: "2026-12-21T20:03:00Z" })) !== "live") return expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
  await expect(page.locator("html")).toHaveAttribute("data-world-sky", "day");
  await expect(page.locator("html")).toHaveAttribute("data-world-planets", "");
});
