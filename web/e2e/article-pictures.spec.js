import { test, expect, ARTICLES } from "./fixtures.js";

// The pictures in the text of the articles: each says its size and comes with
// AVIF and WebP copies ahead of the PNG (blog/src/view/pictures.go). The e2e
// server takes the copies as uploaded (PICTURES_LIVE=1 in playwright.config.js).
test.describe("article pictures", () => {
  test("each picture in the text has its size and a modern source", async ({ page }) => {
    let seen = 0;
    for (const a of ARTICLES) {
      await page.goto(`/article/${a.id}`);
      const imgs = page.locator('#article-body img[src*="files.mitchelletzel.com/posts/"]');
      for (const img of await imgs.all()) {
        const src = await img.getAttribute("src");
        expect(Number(await img.getAttribute("width")), src).toBeGreaterThan(0);
        expect(Number(await img.getAttribute("height")), src).toBeGreaterThan(0);
        await expect(img, src).toHaveAttribute("loading", "lazy");
        const sources = await img.evaluate((el) =>
          el.parentElement.tagName === "PICTURE"
            ? [...el.parentElement.querySelectorAll("source")].map((s) => [s.type, s.srcset.split(", ").length, s.sizes])
            : [],
        );
        expect(sources.map((s) => s[0]), src).toEqual(["image/avif", "image/webp"]);
        for (const [type, n, sizes] of sources) {
          expect(n, `${src} ${type} widths`).toBeGreaterThanOrEqual(2);
          expect(sizes, `${src} ${type} sizes`).not.toBe("");
        }
        await img.scrollIntoViewIfNeeded();
        await expect.poll(() => img.evaluate((el) => el.currentSrc), { message: src }).toMatch(/\.(avif|webp)$/);
        seen++;
      }
    }
    expect(seen, "pictures in the articles' text").toBe(16);
  });

  test("the picture box keeps the size and border of the bare picture @desktop-only", async ({ page }) => {
    // the Amazon EMR slides fill their frame at 2 to 1
    await page.goto("/article/4");
    const slide = await page.locator("#article-body .slider__slide picture > img").first().boundingBox();
    const frame = await page.locator("#article-body .slider__slides").first().boundingBox();
    expect(Math.abs(slide.width - (frame.width - 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(slide.height - slide.width / 2)).toBeLessThanOrEqual(1);
    // the React post's screenshots fill the column, with their border
    await page.goto("/article/3");
    const shot = page.locator("#article-body p > picture > img").first();
    const [width, column, border] = await shot.evaluate((el) => [el.getBoundingClientRect().width, el.closest("p").clientWidth, getComputedStyle(el).borderTopWidth]);
    expect(Math.abs(width - column)).toBeLessThanOrEqual(1);
    expect(border).toBe("1px");
  });
});
