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
    const cta = page.locator(".hero .cta-row");
    await expect(cta.getByRole("link")).toHaveCount(4);
    await expect(cta.getByRole("link", { name: "GitHub" })).toHaveAttribute("href", "https://github.com/etzelm");
    await expect(cta.getByRole("link", { name: "LinkedIn" })).toHaveAttribute("href", "https://www.linkedin.com/in/etzelm/");
  });

  test("skill chips keep parenthesised groups whole", async ({ page }) => {
    await page.goto("/");
    const chips = page.locator("#skills .chip");
    await expect(chips.filter({ hasText: /^Kubernetes \(AKS, GKE\)$/ })).toHaveCount(1);
    await expect(chips.filter({ hasText: /^EMR \(YARN, HBase, Presto\)$/ })).toHaveCount(1);
    const texts = (await chips.allTextContents()).map((t) => t.trim());
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) {
      expect(t.split("(").length, `unmatched parenthesis in chip "${t}"`).toBe(t.split(")").length);
    }
    // The chips rejoined per category reproduce resume.json exactly.
    for (const s of resume.skills) {
      const card = page.locator("#skills .skill-card").filter({ has: page.locator("h3", { hasText: s.category }) });
      const got = (await card.locator(".chip").allTextContents()).map((t) => t.trim()).join(", ");
      expect(got, s.category).toBe(s.items.trim());
    }
  });

  test("the card is never empty: its words are there from the first frame", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      window.__least = 1;
      const look = () => {
        document.querySelectorAll(".hero .rise").forEach((el) => { window.__least = Math.min(window.__least, Number(getComputedStyle(el).opacity)); });
        if (performance.now() < 1200) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await page.goto("/");
    await page.waitForTimeout(1300);
    expect(await page.locator(".hero .rise").count()).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.__least)).toBe(1);
  });

  test("no scrap of a skyline stands between a still and the card below it", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-world", "static");
    for (const p of await page.locator(".section > .profile").all()) await expect(p).toBeHidden();
  });

  test("a skill keeps off the edge of its column", async ({ page }) => {
    await page.goto("/");
    for (const width of [900, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const out = await page.locator("#skills .skill-card").evaluateAll((cards) => cards.flatMap((card) => {
        const edge = card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight);
        return [...card.querySelectorAll(".chip")].filter((c) => {
          const r = document.createRange();
          r.selectNodeContents(c);
          return r.getBoundingClientRect().right > edge + 1;
        }).map((c) => c.textContent.trim());
      }));
      expect(out, `${width} px wide`).toEqual([]);
    }
  });
});
