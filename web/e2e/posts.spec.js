import { test, expect, ARTICLES } from "./fixtures.js";

// Category -> number of posts, from daemon/articles.
const CATEGORIES = {
  "Cloud Services": 1,
  Disciplines: 3,
  "Distributed Systems": 4,
  "Frontend Development": 1,
  "My Projects": 2,
};

const cards = (page) => page.locator("article.post-card").filter({ has: page.locator(".post-title") });

test.describe("posts", () => {
  test("/posts lists all 5 posts @smoke", async ({ page }) => {
    await page.goto("/posts");
    await expect(page.locator("h1")).toHaveText("Posts");
    await expect(page.locator(".post-title a")).toHaveCount(ARTICLES.length);
    for (const a of ARTICLES) {
      await expect(page.locator(`.post-title a[href="/article/${a.id}"]`)).toHaveText(a.title);
    }
  });

  test("posts are listed by the date they show, newest first, everywhere", async ({ page }) => {
    for (const [url, date] of [["/posts", ".post-meta"], ["/category/Distributed Systems", ".post-meta"], ["/", ".strip-date"]]) {
      await page.goto(url);
      const days = (await page.locator(date).allTextContents()).map((t) => Date.parse(t.replace("Last modified", "").replace(/(\d)(st|nd|rd|th)\b/, "$1")));
      expect(days.length, url).toBeGreaterThanOrEqual(4);
      expect(days.every(Number.isFinite), url).toBe(true);
      expect(days, url).toEqual([...days].sort((a, b) => b - a));
    }
  });

  for (const a of ARTICLES) {
    test(`article ${a.id} opens from the list and renders`, async ({ page }) => {
      await page.goto("/posts");
      await page.locator(`.post-title a[href="/article/${a.id}"]`).click();
      await expect(page).toHaveURL(new RegExp(`/article/${a.id}$`));
      await expect(page.locator("h1.article-title")).toHaveText(a.title);
      const body = page.locator("#article-body");
      await expect.poll(async () => ((await body.innerText()) || "").trim().length).toBeGreaterThan(200);
      await expect(page.locator("article[data-article] img").first()).toBeAttached();
    });
  }

  test("one article opens @smoke", async ({ page }) => {
    await page.goto("/posts");
    await page.locator('.post-title a[href="/article/4"]').click();
    await expect(page.locator("h1.article-title")).toHaveText(ARTICLES.find((a) => a.id === 4).title);
    await expect(page.locator("#article-body")).not.toBeEmpty();
  });

  for (const [category, count] of Object.entries(CATEGORIES)) {
    test(`category chip "${category}" shows only matching posts`, async ({ page }) => {
      await page.goto("/posts");
      // Which posts carry this category, according to their own chips on /posts.
      const expected = await page.evaluate((cat) => {
        return Array.from(document.querySelectorAll("article.post-card")).filter((c) => c.querySelector(".post-title a"))
          .filter((c) => Array.from(c.querySelectorAll(".chips a")).some((a) => a.textContent.trim() === cat))
          .map((c) => c.querySelector(".post-title a").textContent.trim());
      }, category);
      expect(expected).toHaveLength(count);

      await page.locator("nav.filter-chips").getByRole("link", { name: category, exact: true }).click();
      await expect(page).toHaveURL((url) => decodeURIComponent(url.pathname) === `/category/${category}`);
      await expect(page.locator("h1")).toHaveText(category);
      await expect(page.locator(".post-title a")).toHaveCount(count);
      await expect
        .poll(async () => (await page.locator(".post-title a").allTextContents()).map((t) => t.trim()))
        .toEqual(expected);
      // Every listed post carries the chip.
      for (const card of await cards(page).all()) {
        await expect(card.locator(".chips a", { hasText: category })).toHaveCount(1);
      }
      await expect(page.locator("nav.filter-chips a[aria-current=page]")).toHaveText(category);
    });
  }

  test("a chip on a post card opens its category page", async ({ page }) => {
    await page.goto("/posts");
    const chip = page.locator('article.post-card .chips a[href^="/category/"]').first();
    const label = (await chip.textContent()).trim();
    await chip.click();
    await expect(page.locator("h1")).toHaveText(label);
    await expect(page).toHaveURL(/\/category\//);
  });
});
