import { test, expect, listings } from "./fixtures.js";

test.describe("realtor demo", () => {
  test("lists the 5 test-data listings @smoke", async ({ page }) => {
    expect(listings).toHaveLength(5);
    await page.goto("/realtor");
    await expect(page.locator('a[data-testid^="tile-"]')).toHaveCount(listings.length);
    for (const l of listings) {
      const tile = page.getByTestId(`tile-${l.MLS}`);
      await expect(tile).toContainText(l.Street1);
      await expect(tile).toContainText(`$${l["Sales Price"]}`);
      await expect(tile).toHaveAttribute("href", `/realtor/listing?MLS=${l.MLS}`);
    }
  });

  test("the Blog nav link points back to /", async ({ page }) => {
    await page.goto("/realtor");
    const blog = page.locator("nav a", { hasText: /^Blog$/ });
    await expect(blog).toHaveCount(1);
    await expect(blog).toHaveAttribute("href", "/");
  });

  test("the Blog nav link returns to the résumé @desktop-only", async ({ page }) => {
    await page.goto("/realtor");
    await page.locator("nav a", { hasText: /^Blog$/ }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/");
    await expect(page.locator("h1.hero-title")).toBeVisible();
  });

  test("a listing opens from its tile", async ({ page }) => {
    await page.goto("/realtor");
    const l = listings[0];
    await page.getByTestId(`tile-${l.MLS}`).click();
    await expect(page).toHaveURL(new RegExp(`/realtor/listing\\?MLS=${l.MLS}`));
    await expect(page.locator("body")).toContainText(l.Street1);
  });

  test("the Blog link reaches the reactRealtor article", async ({ page }) => {
    await page.goto("/realtor");
    const blog = page.getByRole("link", { name: "Blog", exact: true });
    if (!(await blog.isVisible())) await page.locator("button.navbar-toggler").click();
    await expect(blog).toHaveAttribute("href", "/article/3");
    await blog.click();
    await expect(page).toHaveURL(/\/article\/3$/);
    await expect(page.locator("h1.article-title")).toHaveText("Go & React: A 1, 2 Punch Combo");
  });
});
