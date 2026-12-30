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

  test("Résumé opens the work history, from another page and from the home page @desktop-only", async ({ page }) => {
    for (const from of ["/posts", "/"]) {
      await page.goto(from);
      await primary(page).getByRole("link", { name: "Résumé" }).click();
      await expect(page).toHaveURL(/\/#experience$/);
      await expect(page.locator("#experience-title")).toBeInViewport();
    }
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

  test("Résumé in the menu opens the work history and closes the menu @mobile-only", async ({ page }) => {
    await page.goto("/");
    await menu(page).locator("summary").tap();
    await menuLinks(page).getByRole("link", { name: "Résumé", exact: true }).tap();
    await expect(page).toHaveURL(/\/#experience$/);
    await expect(page.locator("#experience-title")).toBeInViewport();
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

// Safari's engine runs the page's script before the stylesheet is in, and the
// web font arrives after the script everywhere: the highlight is measured again
// then. Each file is held back, so the late arrival happens on every load.
test.describe("highlight behind the current link", () => {
  for (const [what, file] of [["stylesheet", "**/site-min.css*"], ["web font", "**/*.woff2*"]]) {
    test(`sits on the link when the ${what} comes late @smoke`, async ({ page }) => {
      await page.route(file, async (route) => { await new Promise((r) => setTimeout(r, 400)); await route.continue(); });
      await page.goto("/posts");
      await page.evaluate(() => document.fonts.ready);
      const off = () => page.evaluate(() => [...document.querySelectorAll("[data-slide-group].has-indicator")].filter((g) => g.offsetWidth).flatMap((g) => {
        const [i, a] = [".nav-indicator, .chip-indicator", '[aria-current="page"]'].map((s) => g.querySelector(s).getBoundingClientRect());
        return ["left", "top", "width", "height"].map((k) => Math.abs(i[k] - a[k]));
      }));
      await expect.poll(async () => { const d = await off(); return d.length > 0 && Math.max(...d) <= 1; }).toBe(true);
    });
  }
});
