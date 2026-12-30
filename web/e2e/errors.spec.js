import { test, expect } from "./fixtures.js";

test.describe("error pages", () => {
  test("an unknown article id shows the error page with a 404 @smoke", async ({ page, allowFailure }) => {
    allowFailure("/article/999");
    const res = await page.goto("/article/999");
    expect(res.status()).toBe(404);
    await expect(page.locator(".status-code")).toContainText("404");
    await expect(page.locator("h1")).toHaveText("Uh oh, something went wrong!");
    await expect(page.locator(".status-detail")).toHaveText("Please provide a valid Article ID.");
    await expect(page.getByRole("link", { name: "Back to the résumé" })).toHaveAttribute("href", "/");
  });

  test("an unknown path returns 404", async ({ page, allowFailure }) => {
    allowFailure("/does-not-exist");
    const res = await page.goto("/does-not-exist");
    expect(res.status()).toBe(404);
  });

  test("blocked scanner paths are refused", async ({ request }) => {
    const res = await request.get("/wp-login.php");
    expect(res.status()).toBe(401);
  });
});
