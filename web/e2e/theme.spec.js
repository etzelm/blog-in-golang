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
  // The app animates a theme change with a View Transition unless the user
  // asks for reduced motion. A reload during that animation makes the browser
  // reject the transition promises, so these tests take the non-animated path.
  test.use({ reducedMotion: "reduce" });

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

  test.describe("JavaScript disabled", () => {
    test.use({ javaScriptEnabled: false, colorScheme: "light" });
    test("the server renders the dark theme by default", async ({ page }) => {
      await page.goto("/");
      await expect(html(page)).toHaveAttribute("data-theme", "dark");
    });
  });

  test.describe("prefers dark, nothing stored", () => {
    test.use({ colorScheme: "dark" });
    test("dark @smoke", async ({ page }) => {
      await recordThemeAtDcl(page);
      await page.goto("/");
      expect(await page.evaluate(() => window.__themeAtDcl)).toBe("dark");
      await expect(html(page)).toHaveAttribute("data-theme", "dark");
    });
  });
});
