import { test, expect, resume } from "./fixtures.js";

const PDF = "https://files.mitchelletzel.com/Mitchell-Etzel's-Resume.pdf";
const companies = [...new Set(resume.work.map((w) => w.company).filter(Boolean))];

test.describe("home (résumé)", () => {
  test("loads and shows the name @smoke", async ({ page }) => {
    const res = await page.goto("/");
    expect(res.status()).toBe(200);
    await expect(page).toHaveTitle(/.+/);
    await expect(page.locator("h1.hero-title")).toHaveText(resume.basics.name);
  });

  test("lists every employer from resume.json", async ({ page }) => {
    await page.goto("/");
    expect(companies.length).toBeGreaterThan(0);
    const timeline = page.locator("ol.timeline");
    for (const company of companies) {
      await expect(timeline.locator(".tl-company").filter({ hasText: company }).first(), company).toBeAttached();
    }
  });

  test("has the résumé PDF link and the contact link", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("link", { name: /Download résumé \(PDF\)/ })).toHaveAttribute("href", PDF);
    await expect(page.locator(".hero .cta-row").getByRole("link", { name: "Contact me" })).toHaveAttribute(
      "href",
      "/contact",
    );
    await expect(page.locator(".hero-links").getByRole("link", { name: resume.basics.email })).toHaveAttribute(
      "href",
      `mailto:${resume.basics.email}`,
    );
  });
});
