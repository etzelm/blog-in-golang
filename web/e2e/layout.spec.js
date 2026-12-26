import { test, expect, ARTICLES, noHorizontalOverflow } from "./fixtures.js";

const PAGES = ["/", "/posts", "/contact", "/realtor", ...ARTICLES.map((a) => `/article/${a.id}`)];

test.describe("mobile layout", () => {
  for (const url of PAGES) {
    test(`no horizontal overflow on ${url} @mobile-only`, async ({ page }) => {
      await page.goto(url);
      if (url === "/realtor") await expect(page.locator('a[data-testid^="tile-"]')).toHaveCount(5);
      await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
    });
  }
});
