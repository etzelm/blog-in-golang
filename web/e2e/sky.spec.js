// The sky from the atmosphere model (terrain/sky.js): on by day and in
// twilight, off at night, a smaller table on the lowest tier. The clock is
// pinned and the weather unavailable (fixtures.js).
import { test, expect } from "./fixtures.js";

const open = async (page, time, quality) => {
  await page.addInitScript(([t, q]) => {
    localStorage.setItem("terrain-freeze", JSON.stringify({ time: t }));
    if (q) localStorage.setItem("terrain-quality", q);
  }, [time, quality]);
  await page.goto("/");
};

// mean colour (0 to 255) of a strip of open sky above the mountains at the right edge
const skyColour = async (page) => {
  const { width, height } = page.viewportSize();
  const png = (await page.screenshot({ clip: { x: width - 40, y: Math.round(height * 0.55), width: 32, height: 24 } })).toString("base64");
  return page.evaluate(async (b64) => {
    const img = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], { type: "image/png" }));
    const c = new OffscreenCanvas(img.width, img.height).getContext("2d");
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, img.width, img.height).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < d.length; i++) if (i % 4 < 3) sum[i % 4] += d[i];
    return sum.map((v) => (v * 4) / d.length);
  }, png);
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
  for (const [name, time, check] of [
    ["blue and bright at noon", "2026-12-21T20:03:00Z", (c) => c[2] > c[0] + 8 && c[2] > 150],
    ["dim but not black after sunset", "2026-12-22T00:58:00Z", (c) => Math.max(...c) < 120 && Math.max(...c) > 20],
  ]) {
    test(`the drawn sky is ${name} @desktop-only`, async ({ page }) => {
      await open(page, time, "high");
      await expect(page.locator("html")).toHaveAttribute("data-world-atm", "32x48", { timeout: 30_000 });
      const colour = await skyColour(page);
      expect(check(colour), `sky colour ${colour.map(Math.round)}`).toBe(true);
    });
  }
});
