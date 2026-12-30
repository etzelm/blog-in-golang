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

  test("the Blog nav link points to the reactRealtor article", async ({ page }) => {
    await page.goto("/realtor");
    const blog = page.locator("nav a", { hasText: /^Blog$/ });
    await expect(blog).toHaveCount(1);
    await expect(blog).toHaveAttribute("href", "/article/3");
  });

  test("the Blog nav link reaches the reactRealtor article @desktop-only", async ({ page }) => {
    await page.goto("/realtor");
    await page.locator("nav a", { hasText: /^Blog$/ }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/article/3");
    await expect(page.locator("h1.article-title")).toHaveText("Go & React: A 1, 2 Punch Combo");
  });

  test("it says it is a demo without opening the menu, in one bar", async ({ page }) => {
    await page.goto("/realtor");
    await expect(page.locator("nav .demo-note")).toBeInViewport();
    await expect(page).toHaveTitle("Realtor demo · Mitchell Etzel");
    // the note wraps beside the name; it does not push the menu to a second line
    const bar = await page.locator("nav.navbar").boundingBox();
    expect(bar.height).toBeLessThanOrEqual(72);
    // nor does it grow over the page on the smallest phones
    await page.setViewportSize({ width: 320, height: 640 });
    expect((await page.locator("nav.navbar").boundingBox()).height).toBeLessThanOrEqual(72);
  });

  test("the bar leads back to the home page", async ({ page, isMobile }) => {
    await page.goto("/realtor");
    if (isMobile) await page.locator(".navbar-toggler").tap();
    await page.getByRole("link", { name: "Mitchell Etzel's site" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/");
    await expect(page.locator("#hero-name")).toBeVisible();
  });

  test("a listing opens from its tile", async ({ page }) => {
    await page.goto("/realtor");
    const l = listings[0];
    await page.getByTestId(`tile-${l.MLS}`).click();
    await expect(page).toHaveURL(new RegExp(`/realtor/listing\\?MLS=${l.MLS}`));
    await expect(page.locator("body")).toContainText(l.Street1);
  });

  for (const theme of ["light", "dark"]) {
    test(`the menu icon can be seen in the ${theme} theme @mobile-only`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto("/realtor");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const shot = await page.locator(".navbar-toggler-icon").screenshot();
      // contrast between the lightest and the darkest pixel of the icon as drawn
      const contrast = await page.evaluate(async (bytes) => {
        const img = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
        const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d");
        c.drawImage(img, 0, 0);
        const px = c.getImageData(0, 0, img.width, img.height).data, lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), lum = [];
        for (let i = 0; i < px.length; i += 4) lum.push(0.2126 * lin(px[i]) + 0.7152 * lin(px[i + 1]) + 0.0722 * lin(px[i + 2]));
        return (Math.max(...lum) + 0.05) / (Math.min(...lum) + 0.05);
      }, [...shot]);
      expect(contrast).toBeGreaterThanOrEqual(3);
    });
  }
});
