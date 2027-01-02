// Keyboard only: where the scene takes the whole screen (explore, and the time
// machine on a phone), every stop of the Tab key is a control that can be seen.
// Live WebGL2 path only; a project on the static path has no scene and stops.
import { test, expect, openPast } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });
test.describe.configure({ timeout: 90_000 });

async function live(page) {
  await page.addInitScript(() => localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1, time: "2026-12-22T06:00:00Z" })));
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  return (await page.evaluate(() => document.documentElement.dataset.world)) === "live";
}

// Tab from where the focus is until it comes back round; every stop must be
// shown, on the screen and not under anything else (the scene lies over the
// page). Each fault as a sentence.
async function walk(page, stops = 40) {
  const out = [];
  const y0 = await page.evaluate(() => scrollY);
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press("Tab");
    const f = await page.evaluate(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      const seen = e.dataset.walked === "1";
      e.dataset.walked = "1";
      const r = e.getBoundingClientRect();
      const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
      const hit = document.elementFromPoint(x, y);
      const name = (e.getAttribute("aria-label") || e.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
      return { seen, name, shown: e.checkVisibility({ visibilityProperty: true }), onScreen: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth, under: hit && !(e.contains(hit) || hit.contains(e)) ? (hit.className || hit.tagName).toString().split(" ")[0] : "" };
    });
    if (!f || f.seen) break;
    if (!f.shown) out.push(`"${f.name}" takes the focus but is hidden`);
    else if (!f.onScreen) out.push(`"${f.name}" takes the focus off the screen`);
    else if (f.under) out.push(`"${f.name}" takes the focus under ${f.under}`);
  }
  // a stop under the scene would also scroll the page away from where it was
  const y1 = await page.evaluate(() => scrollY);
  if (y1 !== y0) out.push(`the page scrolled from ${y0} to ${y1}`);
  return out;
}

test("explore: every stop of the Tab key can be seen @desktop-only @no-wk", async ({ page }) => {
  test.skip(!(await live(page)), "static path: no scene");
  const btn = page.getByRole("button", { name: "Explore the terrain" });
  await btn.click();
  await expect(page.locator("html")).toHaveAttribute("data-explore", "1");
  // the page steps aside over 300 ms
  await expect(page.locator(".hero-text")).toBeHidden();
  await page.getByRole("button", { name: "Back to the résumé" }).focus();
  expect(await walk(page)).toEqual([]);
  await expect(page.locator(".site-footer")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Explore the terrain" })).toBeFocused();
  await expect(page.locator(".site-footer")).toBeVisible();
});

test("phones: with the time machine open the Tab key stays on what can be seen @mobile-only @no-wk", async ({ page }) => {
  test.skip(!(await live(page)), "static path: no scene");
  await openPast(page);
  await expect(page.locator("html")).toHaveAttribute("data-world-past", "alone");
  await expect(page.locator(".hero-text")).toBeHidden();
  expect(await walk(page)).toEqual([]);
  await expect(page.locator(".site-footer")).toBeHidden();
});
