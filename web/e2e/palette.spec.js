import { test, expect } from "./fixtures.js";

const dialog = (page) => page.locator("#palette");
const input = (page) => page.locator("#palette .palette-input");
const opener = (page) => page.locator("button[data-palette-open]:visible").first();

test.describe("command palette", () => {
  test("opens with the keyboard shortcut and focuses the input @smoke", async ({ page }) => {
    await page.goto("/");
    await expect(dialog(page)).toBeHidden();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(dialog(page)).toBeVisible();
    await expect(input(page)).toBeFocused();
  });

  test("opens from its visible button", async ({ page }) => {
    await page.goto("/");
    await expect(opener(page)).toBeVisible();
    await opener(page).click();
    await expect(dialog(page)).toBeVisible();
    await expect(input(page)).toBeFocused();
    await expect(page.locator("#palette .palette-item").first()).toBeVisible();
  });

  test("filtering graph puts the Graph Store post first, Enter opens it", async ({ page }) => {
    await page.goto("/");
    await opener(page).click();
    await input(page).fill("graph");
    const items = page.locator("#palette .palette-item");
    await expect(items.first()).toContainText("Graph Store");
    // the one other post that writes about graphs comes after it
    await expect(items).toHaveCount(2);
    await expect(page.locator("#palette .palette-group")).toHaveText(["Posts", "In the text"]);
    await input(page).press("Enter");
    await expect(page).toHaveURL(/\/article\/0$/);
    await expect(page.locator("h1.article-title")).toContainText("Graph Store");
  });

  test("a word in the text finds the jobs, the skills and the posts that have it", async ({ page }) => {
    await page.goto("/posts");
    await opener(page).click();
    await input(page).fill("terraform");
    const items = page.locator("#palette .palette-item");
    for (const title of ["CloudOps Engineering Manager, LINQ", "Skills", "A look at Infrastructure as Code in the AWS Cloud"]) {
      await expect(items.filter({ hasText: title })).toHaveCount(1);
    }
    await items.filter({ hasText: "LINQ" }).click();
    await expect(page).toHaveURL(/\/#job-0$/);
    await expect(page.locator("#job-0 h3")).toBeInViewport();
  });

  test("has no realtor entry", async ({ page }) => {
    await page.goto("/");
    await opener(page).click();
    await expect(page.locator("#palette .palette-item").first()).toBeVisible();
    await expect(page.locator("#palette .palette-item", { hasText: /realtor/i })).toHaveCount(0);
    await input(page).fill("realtor");
    await expect(page.locator("#palette .palette-item", { hasText: /realtor/i })).toHaveCount(0);
  });

  test("Escape closes it", async ({ page }) => {
    await page.goto("/");
    await opener(page).click();
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
  });

  test("a query with no match says so", async ({ page }) => {
    await page.goto("/");
    await opener(page).click();
    await input(page).fill("zzzzqq");
    await expect(page.locator("#palette .palette-empty")).toBeVisible();
    await expect(page.locator("#palette .palette-item")).toHaveCount(0);
  });
});
