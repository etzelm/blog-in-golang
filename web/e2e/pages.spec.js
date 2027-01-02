import { test, expect, ARTICLES } from "./fixtures.js";

// The pages other than home: what they load, their pictures, links and print.
const READING = { posts: "/posts", category: "/category/Distributed Systems", contact: "/contact", "not found": "/no-such-page", ...Object.fromEntries(ARTICLES.map((a) => [`article ${a.id}`, `/article/${a.id}`])) };

test.describe("reading pages", () => {
  for (const [name, path] of Object.entries(READING)) {
    test(`${name} loads none of the scene's code`, async ({ page, allowFailure }) => {
      allowFailure("/no-such-page");
      const scripts = [];
      page.on("request", (r) => {
        if (r.resourceType() === "script") scripts.push(new URL(r.url()).pathname);
      });
      await page.goto(path, { waitUntil: "load" });
      await page.evaluate(() => new Promise((r) => requestIdleCallback(r, { timeout: 2000 })));
      expect(scripts.length, "the page's own scripts ran").toBeGreaterThan(0);
      expect(scripts.filter((s) => /\/js\/(terrain\/|main\.js)|three/.test(s))).toEqual([]);
      expect(await page.locator('script[type="importmap"]').count()).toBe(0);
    });
  }

  test("post covers say their size, so the grid does not wait for the files", async ({ page }) => {
    for (const path of ["/posts", "/category/Distributed Systems"]) {
      await page.goto(path);
      const covers = page.locator(".post-thumb img");
      expect(await covers.count(), path).toBeGreaterThanOrEqual(4);
      for (const img of await covers.all()) {
        await expect(img, path).toHaveAttribute("width", "800");
        await expect(img, path).toHaveAttribute("height", "800");
      }
    }
  });

  test("article links say where they go", async ({ page }) => {
    for (const a of ARTICLES) {
      await page.goto(`/article/${a.id}`);
      const names = await page.locator("#article-body a").evaluateAll((as) => as.map((x) => x.textContent.trim().toLowerCase()));
      expect(names.filter((n) => ["here", "click here", "link", "this", "more", "read more"].includes(n)), `article ${a.id}`).toEqual([]);
    }
  });

  test("printed code wraps instead of being cut off @desktop-only", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 1000 });
    await page.goto("/article/5");
    await page.emulateMedia({ media: "print" });
    const pres = page.locator("#article-body pre");
    expect(await pres.count()).toBeGreaterThan(0);
    const cut = await pres.evaluateAll((ps) => ps.filter((p) => p.scrollWidth > p.clientWidth + 1).length);
    expect(cut).toBe(0);
  });
});
