import { test, expect } from "./fixtures.js";

const primary = (page) => page.getByRole("navigation", { name: "Primary" });
const menu = (page) => page.locator("details.mobile-menu");
const menuLinks = (page) => page.getByRole("navigation", { name: "Mobile" });

test.describe("desktop navigation", () => {
  test("nav links reach Posts and Contact, and the nav has no realtor link @desktop-only", async ({ page }) => {
    await page.goto("/");
    await primary(page).getByRole("link", { name: "Posts" }).click();
    await expect(page).toHaveURL(/\/posts$/);
    await expect(page.locator("h1")).toHaveText("Posts");

    await primary(page).getByRole("link", { name: "Contact" }).click();
    await expect(page).toHaveURL(/\/contact$/);
    await expect(page.locator("h1")).toHaveText("Please Get In Touch.");

  });

  test("the primary nav lists exactly Résumé, Posts and Contact, with no realtor link @desktop-only", async ({ page }) => {
    await page.goto("/");
    await expect(primary(page).getByRole("link")).toHaveText(["Résumé", "Posts", "Contact"]);
    await expect(primary(page).locator('a[href^="/realtor"]')).toHaveCount(0);
    await expect(page.locator('footer a[href^="/realtor"]')).toHaveCount(0);
  });

  test("the mobile menu button is not shown @desktop-only", async ({ page }) => {
    await page.goto("/");
    await expect(menu(page).locator("summary")).toBeHidden();
  });
});

test.describe("mobile navigation", () => {
  test("menu opens by tap, links are visible, a tap navigates and closes it @mobile-only", async ({ page }) => {
    await page.goto("/");
    await expect(menu(page)).not.toHaveAttribute("open", "");
    await menu(page).locator("summary").tap();
    await expect(menu(page)).toHaveAttribute("open", "");
    for (const name of ["Résumé", "Posts", "Contact"]) {
      await expect(menuLinks(page).getByRole("link", { name, exact: true })).toBeVisible();
    }
    await expect(menuLinks(page).locator('a[href^="/"]')).toHaveCount(3); // the fourth link is the external GitHub one
    await expect(menuLinks(page).locator('a[href^="/realtor"]')).toHaveCount(0);
    await expect(page.locator('footer a[href^="/realtor"]')).toHaveCount(0);
    await menuLinks(page).getByRole("link", { name: "Posts", exact: true }).tap();
    await expect(page).toHaveURL(/\/posts$/);
    await expect(page.locator("h1")).toHaveText("Posts");
    await expect(menu(page)).not.toHaveAttribute("open", "");
  });

  test("the menu reaches Contact @mobile-only", async ({ page }) => {
    await page.goto("/");
    await menu(page).locator("summary").tap();
    await menuLinks(page).getByRole("link", { name: "Contact", exact: true }).tap();
    await expect(page).toHaveURL(/\/contact$/);
  });

  test("Escape closes the menu @mobile-only", async ({ page }) => {
    await page.goto("/");
    await menu(page).locator("summary").tap();
    await expect(menu(page)).toHaveAttribute("open", "");
    await page.keyboard.press("Escape");
    await expect(menu(page)).not.toHaveAttribute("open", "");
  });
});
