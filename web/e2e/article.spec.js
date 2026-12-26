import { test, expect } from "./fixtures.js";

test.describe("article features", () => {
  for (const id of [2, 5]) {
    test(`table of contents on article ${id}, links update the hash @desktop-only`, async ({ page }) => {
      await page.goto(`/article/${id}`);
      const toc = page.locator("[data-toc]");
      await expect(toc).toBeVisible();
      const links = toc.locator("a");
      await expect.poll(() => links.count()).toBeGreaterThanOrEqual(3);
      const second = links.nth(1);
      const href = await second.getAttribute("href");
      expect(href).toMatch(/^#.+/);
      await second.click();
      await expect.poll(() => new URL(page.url()).hash).toBe(href);
      await expect(page.locator(href)).toBeAttached();
    });
  }

  test("copy buttons exist on code blocks and report Copied", async ({ page, context, browserName }) => {
    if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/article/3");
    const buttons = page.locator("#article-body .copy-btn");
    await expect.poll(() => buttons.count()).toBeGreaterThanOrEqual(1);
    const btn = buttons.first();
    await expect(btn).toHaveText("Copy");

    // Record every label the button shows: the label resets after 1.6 s.
    await btn.evaluate((el) => {
      window.__labels = [el.textContent];
      new MutationObserver(() => window.__labels.push(el.textContent)).observe(el, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    await btn.scrollIntoViewIfNeeded();
    await btn.click();

    if (browserName === "chromium") {
      await expect.poll(() => page.evaluate(() => window.__labels)).toContain("Copied");
      const expected = await btn.evaluate((el) =>
        el.closest(".code-block").querySelector("pre").textContent.replace(/^\n+|\n+$/g, ""),
      );
      expect(expected.length).toBeGreaterThan(0);
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    } else {
      // Other engines may refuse clipboard access in a sandbox: the button must
      // still be there and only ever show one of its two labels.
      await expect(btn).toBeVisible();
      const labels = await page.evaluate(() => window.__labels);
      for (const l of labels) expect(["Copy", "Copied"]).toContain(l);
    }
    await expect(btn).toHaveText("Copy"); // resets by itself
  });

  test("the reading progress bar moves when scrolling", async ({ page }) => {
    await page.goto("/article/5");
    const bar = page.locator("[data-progress]");
    const transform = () => bar.evaluate((el) => el.style.transform);
    await expect.poll(transform).toMatch(/^scaleX\(/);
    const before = await transform();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
    await expect.poll(transform).not.toBe(before);
    const mid = await transform();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(transform).not.toBe(mid);
    expect(await transform()).toMatch(/^scaleX\(1(\.0+)?\)$/);
  });
});
