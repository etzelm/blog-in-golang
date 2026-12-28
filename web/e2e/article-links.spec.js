// A link to a section of an article, pressed while the pictures above it are
// still on their way. The stored pictures have no size of their own; the style
// sheet keeps their room (2 to 1), or the section ends up a whole picture lower.
import { test, expect } from "./fixtures.js";

const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="500"><rect width="1000" height="500" fill="#678"/></svg>';

test("a section link lands on its section while the pictures load @smoke", async ({ page }) => {
  let came = 0;
  await page.route(/^https:\/\/files\.mitchelletzel\.com\/.*\.png/, async (r) => {
    await new Promise((ok) => setTimeout(ok, 300));
    await r.fulfill({ status: 200, contentType: "image/svg+xml", body: PICTURE });
    came++;
  });
  await page.goto("/article/3");
  const id = await page.evaluate(() => [...document.querySelectorAll("#article-body h2[id], #article-body h3[id]")].pop().id);
  const before = came;
  await page.evaluate((h) => { location.hash = h; }, id);
  await expect.poll(() => came, { message: "pictures on the way there" }).toBeGreaterThan(before);
  const top = () => page.evaluate((h) => Math.round(document.getElementById(h).getBoundingClientRect().top), id);
  const line = await page.evaluate((h) => Math.round(parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + (parseFloat(getComputedStyle(document.getElementById(h)).scrollMarginTop) || 0)), id);
  await expect.poll(async () => Math.abs((await top()) - line), { message: "distance from where a link should land, in px" }).toBeLessThanOrEqual(4);
  // and it stays there once every picture is in
  await page.waitForTimeout(700);
  expect(Math.abs((await top()) - line)).toBeLessThanOrEqual(4);
});
