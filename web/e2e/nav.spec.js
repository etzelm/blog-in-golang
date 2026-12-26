import { test, expect } from "./fixtures.js";

const primary = (page) => page.getByRole("navigation", { name: "Primary" });
const menu = (page) => page.locator("details.mobile-menu");
const menuLinks = (page) => page.getByRole("navigation", { name: "Mobile" });

test.describe("desktop navigation", () => {
  test("nav links reach Posts, Realtor demo and Contact @desktop-only", async ({ page }) => {
    await page.goto("/");
    await primary(page).getByRole("link", { name: "Posts" }).click();
    await expect(page).toHaveURL(/\/posts$/);
    await expect(page.locator("h1")).toHaveText("Posts");

    await primary(page).getByRole("link", { name: "Contact" }).click();
    await expect(page).toHaveURL(/\/contact$/);
    await expect(page.locator("h1")).toHaveText("Please Get In Touch.");

    await primary(page).getByRole("link", { name: "Realtor demo" }).click();
    await expect(page).toHaveURL(/\/realtor\/?$/);
    await expect(page.locator("a.navbar-brand")).toHaveText("realtor webpage.");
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
    for (const name of ["Résumé", "Posts", "Realtor demo", "Contact"]) {
      await expect(menuLinks(page).getByRole("link", { name, exact: true })).toBeVisible();
    }
    await menuLinks(page).getByRole("link", { name: "Posts", exact: true }).tap();
    await expect(page).toHaveURL(/\/posts$/);
    await expect(page.locator("h1")).toHaveText("Posts");
    await expect(menu(page)).not.toHaveAttribute("open", "");
  });

  test("the menu reaches Contact and Realtor demo @mobile-only", async ({ page }) => {
    await page.goto("/");
    await menu(page).locator("summary").tap();
    await menuLinks(page).getByRole("link", { name: "Contact", exact: true }).tap();
    await expect(page).toHaveURL(/\/contact$/);

    await menu(page).locator("summary").tap();
    await menuLinks(page).getByRole("link", { name: "Realtor demo", exact: true }).tap();
    await expect(page).toHaveURL(/\/realtor\/?$/);
    await expect(page.locator("a.navbar-brand")).toHaveText("realtor webpage.");
  });

  test("Escape closes the menu @mobile-only", async ({ page }) => {
    await page.goto("/");
    await menu(page).locator("summary").tap();
    await expect(menu(page)).toHaveAttribute("open", "");
    await page.keyboard.press("Escape");
    await expect(menu(page)).not.toHaveAttribute("open", "");
  });
});
