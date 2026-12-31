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

// Real phones (iPhone 15 and its Safari window, iPhone SE): the intro card is
// compact, so the first screen shows the name, the card with its buttons, a
// band of mountains and the world controls under it. "Read more" opens the
// rest of the summary without script; wide screens keep the full card.
// three lines or fewer (WebKit reports no overflow for a clamped box, so by height)
const clamped = (page) => page.locator(".hero-summary").evaluate((el) => el.getBoundingClientRect().height < 3.5 * parseFloat(getComputedStyle(el).lineHeight));

test.describe("phones: a compact intro card", () => {
  for (const [width, height] of [[393, 852], [393, 659], [375, 667]]) {
    test(`${width}x${height}: the first screen shows the card, the mountains and the controls`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript(() => localStorage.setItem("terrain-freeze", '{"y":1}'));
      await page.goto("/");
      await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
      const at = () => page.evaluate(() => {
        const box = (e) => e.getBoundingClientRect();
        const shown = (q) => [...document.querySelectorAll(q)].filter((e) => e.offsetWidth > 0).map(box);
        const buttons = shown(".world-buttons .btn");
        const dots = shown(".peak.is-near .peak-dot").filter((r) => r.right > 0 && r.left < innerWidth);
        return {
          world: document.documentElement.dataset.world, vh: innerHeight,
          card: box(document.querySelector(".hero-text")).bottom,
          cta: Math.max(...shown(".hero .cta-row .btn").map((r) => r.bottom)),
          top: buttons.length ? Math.min(...buttons.map((r) => r.top)) : null,
          low: buttons.length ? Math.max(...buttons.map((r) => r.bottom)) : null,
          dot: dots.length ? Math.min(...dots.map((r) => r.top)) : null, n: dots.length,
        };
      });
      const m = await at();
      expect(m.cta, "the card's buttons are on the first screen").toBeLessThanOrEqual(m.card);
      expect(m.card, "the card leaves the lower third or more for the mountains").toBeLessThan(m.vh * 0.67);
      if (m.world !== "live") return;
      await expect.poll(async () => (await at()).n).toBeGreaterThan(1);
      const l = await at();
      expect(l.low, "the controls end on the first screen").toBeLessThanOrEqual(l.vh);
      expect(l.top - l.card, "a band of mountains between the card and the controls").toBeGreaterThan(100);
      expect(l.dot, "the summits stand under the card").toBeGreaterThan(l.card);
    });
  }

  test("Read more opens the whole summary and Show less folds it, by tap and by keyboard", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    const summary = page.locator(".hero-summary");
    await expect(summary).toHaveText(resume.summary);
    const toggle = page.getByRole("checkbox", { name: "Read more" });
    await expect(page.locator(".hero-more-label")).toHaveText("Read more", { useInnerText: true });
    expect(await clamped(page), "three lines at first").toBe(true);
    const short = (await summary.boundingBox()).height;
    await page.locator(".hero-more-label").click();
    await expect(toggle).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Show less" })).toBeChecked();
    await expect(page.locator(".hero-more-label")).toHaveText("Show less", { useInnerText: true });
    expect(await clamped(page), "the whole summary").toBe(false);
    expect((await summary.boundingBox()).height).toBeGreaterThan(short * 1.5);
    await page.locator("#hero-more").focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("checkbox", { name: "Read more" })).not.toBeChecked();
    expect(await clamped(page)).toBe(true);
  });

  test("wide screens keep the full card, with no Read more", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".hero-summary")).toBeVisible();
    await expect(page.locator(".hero-more-label")).toBeHidden();
    await expect(page.locator("#hero-more")).toBeHidden();
    expect(await clamped(page)).toBe(false);
    await expect(page.locator(".hero-role")).toHaveCSS("font-size", "24px");
    await expect(page.locator(".hero-summary")).toHaveCSS("font-size", "18px");
  });
});
