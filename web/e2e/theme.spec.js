import { test, expect } from "./fixtures.js";

const html = (page) => page.locator("html");
const toggle = (page) => page.locator("[data-theme-toggle]");

// Records data-theme at DOMContentLoaded, i.e. before any deferred script ran.
const recordThemeAtDcl = (page) =>
  page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      window.__themeAtDcl = document.documentElement.getAttribute("data-theme");
    });
  });

test.describe("theme", () => {
  test("toggle switches data-theme and persists across reload @smoke", async ({ page }) => {
    await page.goto("/");
    await expect(html(page)).toHaveAttribute("data-theme", "dark");
    await toggle(page).click();
    await expect(html(page)).toHaveAttribute("data-theme", "light");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("theme"))).toBe("light");
    await expect(toggle(page)).toHaveAttribute("aria-label", "Switch to dark theme");

    await recordThemeAtDcl(page);
    await page.reload();
    await expect(html(page)).toHaveAttribute("data-theme", "light");
    expect(await page.evaluate(() => window.__themeAtDcl)).toBe("light");

    await toggle(page).click();
    await expect(html(page)).toHaveAttribute("data-theme", "dark");
    await page.reload();
    await expect(html(page)).toHaveAttribute("data-theme", "dark");
  });

  test.describe("prefers light, nothing stored", () => {
    test.use({ colorScheme: "light" });
    test("first paint is light: data-theme is set at DOMContentLoaded @smoke", async ({ page }) => {
      await recordThemeAtDcl(page);
      await page.goto("/");
      expect(await page.evaluate(() => window.__themeAtDcl)).toBe("light");
      await expect(html(page)).toHaveAttribute("data-theme", "light");
      expect(await page.evaluate(() => localStorage.getItem("theme"))).toBeNull();
    });

    test("a stored choice beats the system preference", async ({ page }) => {
      await page.goto("/");
      await page.evaluate(() => localStorage.setItem("theme", "dark"));
      await recordThemeAtDcl(page);
      await page.reload();
      expect(await page.evaluate(() => window.__themeAtDcl)).toBe("dark");
      await expect(html(page)).toHaveAttribute("data-theme", "dark");
    });
  });

  test.describe("no preference, nothing stored", () => {
    test.use({ colorScheme: "no-preference" });
    test("dark by default @smoke", async ({ page }) => {
      await recordThemeAtDcl(page);
      await page.goto("/");
      expect(await page.evaluate(() => window.__themeAtDcl)).toBe("dark");
      await expect(html(page)).toHaveAttribute("data-theme", "dark");
    });
  });
});
