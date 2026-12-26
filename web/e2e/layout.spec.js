import { test, expect, ARTICLES, noHorizontalOverflow } from "./fixtures.js";

const PAGES = ["/", "/posts", "/contact", "/realtor", ...ARTICLES.map((a) => `/article/${a.id}`)];

test.describe("mobile layout", () => {
  for (const url of PAGES) {
    test(`no horizontal overflow on ${url} @mobile-only`, async ({ page }) => {
      // Known app bug (realtor/src/components/TileDeck.jsx): the tile row's
      // negative gutter margin (g-4) is wider than the wrapper's 2vw padding, so the
      // page is 7px wider than the viewport. test.fail flips to an error when fixed.
      test.fail(url === "/realtor", "realtor tile deck overflows the viewport by about 7px");
      await page.goto(url);
      if (url === "/realtor") await expect(page.locator('a[data-testid^="tile-"]')).toHaveCount(5);
      await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
    });
  }
});
