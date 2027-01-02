import AxeBuilder from "@axe-core/playwright";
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

  test("a home that is no longer listed says so and links back to the listings", async ({ page }) => {
    await page.goto("/realtor/listing?MLS=no-such-home");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("This home isn't listed any more.");
    await expect(page.getByText(/last updated/i)).toHaveCount(0);
    const back = page.getByRole("link", { name: "Back to the listings" });
    await expect(back).toHaveAttribute("href", "/realtor/search");
    await back.click();
    await expect(page).toHaveURL(/\/realtor\/search$/);
    await expect(page.locator('a[data-testid^="tile-"]')).toHaveCount(listings.length);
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

  test("the pages have headings", async ({ page }) => {
    const heads = () => page.getByRole("heading").evaluateAll((els) => els.map((e) => [e.getAttribute("aria-level") || e.tagName.slice(1), e.textContent].join(" ")));
    // leaving a page while the homes' pictures load makes WebKit report each as failed
    const pictures = (n) => expect.poll(() => page.locator('img[src*="house"]').evaluateAll((els) => els.filter((i) => i.complete).length)).toBeGreaterThanOrEqual(n);
    await page.goto("/realtor");
    await expect(page.getByRole("heading", { level: 2 })).toHaveCount(listings.length);
    expect((await heads())[0]).toBe("1 Listings");
    await pictures(listings.length);
    await page.goto("/realtor/search");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Search Listings");
    await pictures(listings.length);
    await page.goto(`/realtor/listing?MLS=${listings[0].MLS}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(listings[0].Street1);
  });

  test("large text set in the browser: the bar folds into its menu and nothing in it overlaps @desktop-only", async ({ page }) => {
    const browser = await page.context().newCDPSession(page);
    await browser.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/realtor");
    const laps = () => page.evaluate(() => {
      const els = [...document.querySelectorAll(".navbar-brand, .demo-note, .navbar-toggler, .navbar .nav-link, #loginButton")].filter((e) => e.checkVisibility());
      const at = els.map((e) => e.getBoundingClientRect()), out = [];
      at.forEach((a, i) => at.slice(i + 1).forEach((b, j) => {
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) out.push(`${els[i].textContent} / ${els[i + 1 + j].textContent}`);
      }));
      return out;
    });
    await expect(page.locator(".navbar-toggler")).toBeVisible();
    await expect(page.locator("nav a", { hasText: /^Blog$/ })).toBeHidden();
    expect(await laps()).toEqual([]);
    await page.locator(".navbar-toggler").click();
    await expect(page.locator("nav a", { hasText: /^Blog$/ })).toBeVisible();
    expect(await laps()).toEqual([]);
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

test.describe("realtor demo for screen readers", () => {
  test("signed out, the new listing page and my listings have a level-one heading", async ({ page }) => {
    await page.goto("/realtor/new");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Please sign in above to list your property.");
    await page.goto("/realtor/my-listings");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Please sign in above to see your listed properties.");
  });

  test("a tile whose photo fails says so at AA contrast", async ({ page }) => {
    // the tile says so in the console as well: expected here, and only here
    await page.addInitScript(() => {
      const error = console.error;
      console.error = (...a) => (/^Image failed to load/.test(String(a[0])) ? undefined : error(...a));
    });
    // a picture that cannot be drawn: the tile puts its stand-in there
    await page.route(/house\.jpg/, (r) => r.fulfill({ status: 200, contentType: "image/jpeg", body: "not a picture" }));
    await page.goto("/realtor");
    await expect(page.getByText("Image failed to load")).toHaveCount(listings.length);
    const { violations } = await new AxeBuilder({ page }).withRules(["color-contrast"]).include('a[data-testid^="tile-"]').analyze();
    expect(violations.flatMap((v) => v.nodes.map((n) => n.failureSummary))).toEqual([]);
  });
});
