// The sky from the atmosphere model (terrain/sky.js): on by day and in
// twilight, off at night, a smaller table on the lowest tier. Offline: the
// weather request is cut and the clock pinned.
import { test, expect } from "./fixtures.js";

const open = async (page, time, quality) => {
  await page.route("**/api/weather*", (r) => r.abort());
  await page.addInitScript(([t, q]) => {
    localStorage.setItem("terrain-freeze", JSON.stringify({ time: t }));
    if (q) localStorage.setItem("terrain-quality", q);
  }, [time, quality]);
  await page.goto("/");
};

test.describe("physical sky @no-wk", () => {
  test.use({ reducedMotion: "no-preference" });

  for (const [name, time, quality, table] of [
    ["midday", "2026-12-21T20:03:00Z", "high", "32x48"],
    ["sunset on the lowest tier", "2026-12-22T00:35:00Z", "low", "16x24"],
    ["night", "2026-12-22T06:00:00Z", "high", "off"],
  ]) {
    test(name, async ({ page }) => {
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await open(page, time, quality);
      await expect(page.locator("html")).toHaveAttribute("data-world-atm", table, { timeout: 30_000 });
      expect(errors).toEqual([]);
    });
  }
});
