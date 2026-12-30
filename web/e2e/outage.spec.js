import { test, expect } from "./fixtures.js";

// Data outage (layer 4, docs/reliability/FAILURE-MODES.md): a second server
// (port 8081, see playwright.config.js) reads its articles from the fake
// DynamoDB endpoint (blog/dev/cmd/fakeaws), which these tests switch to
// failing. The fault is shared state, so this runs in one project only
// (@desktop-only) and serially.
const OUTAGE = "http://127.0.0.1:8081";
const FAKE = "http://127.0.0.1:8151";

async function setFault(request, mode) {
  const res = await request.post(`${FAKE}/_fault?mode=${mode}`);
  expect(res.ok(), `fakeaws mode ${mode}`).toBe(true);
}

test.describe("data outage @desktop-only", () => {
  test.describe.configure({ mode: "serial" });
  test.afterAll(async ({ request }) => setFault(request, "ok"));

  test("posts, articles and categories answer 503 with the unavailable page; the résumé stays up", async ({
    page,
    request,
    allowFailure,
  }) => {
    await setFault(request, "error500");
    for (const p of ["/posts", "/article/3", "/category/Disciplines"]) {
      allowFailure(p);
      const res = await page.goto(OUTAGE + p);
      expect(res.status(), p).toBe(503);
      expect(res.headers()["retry-after"], p).toBe("60");
      expect(res.headers()["cache-control"], p).toBe("no-store");
      await expect(page.locator("h1")).toHaveText("Posts are temporarily unavailable");
      await expect(page.locator(".status-code")).toContainText("503");
      await expect(page.getByRole("link", { name: "Read the résumé" })).toHaveAttribute("href", "/");
      await expect(page.getByRole("link", { name: "Try again" })).toHaveAttribute("href", p);
    }
    await page.getByRole("link", { name: "Read the résumé" }).click();
    await expect(page).toHaveURL(`${OUTAGE}/`);
    await expect(page.locator("h1.hero-title")).toBeVisible();
  });

  test("when the source is back, posts list again and a missing article is 404", async ({
    page,
    request,
    allowFailure,
  }) => {
    await setFault(request, "ok");
    const posts = await page.goto(`${OUTAGE}/posts`);
    expect(posts.status()).toBe(200);
    await expect(page.locator("article.post-card").first()).toBeVisible();
    allowFailure("/article/999");
    const missing = await page.goto(`${OUTAGE}/article/999`);
    expect(missing.status()).toBe(404);
    expect(missing.headers()["retry-after"]).toBeUndefined();
  });
});
