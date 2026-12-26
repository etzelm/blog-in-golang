// Specs for the redesigned home page (hero, count-up, timeline, marquee), the
// shared chrome and the pages' resilience (no JS, reduced motion, 360 px wide).
import { test, expect, resume, ARTICLES, noHorizontalOverflow } from "./fixtures.js";

// The same split as ResumeSkill.List in blog/src/models/resume.models.go:
// commas separate items only outside parentheses.
function splitSkills(items) {
  const out = [];
  let depth = 0;
  let start = 0;
  const add = (s) => {
    const t = s.trim();
    if (t) out.push(t);
  };
  [...items].forEach((ch, i) => {
    if (ch === "(") depth++;
    else if (ch === ")") {
      if (depth > 0) depth--;
    } else if (ch === "," && depth === 0) {
      add(items.slice(start, i));
      start = i + 1;
    }
  });
  add(items.slice(start));
  return out;
}

const allSkills = resume.skills.flatMap((s) => splitSkills(s.items));
const costStats = resume.work.flatMap((w) => w.meta || []).filter((m) => m.label === "Operating Costs Reduced").map((m) => m.value);
const jobTitles = resume.work.map((w) => w.title);
const exact = (s) => new RegExp(`^\\s*${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);

test("the stat sources in resume.json are the ones this suite expects @smoke", () => {
  expect(costStats).toEqual(["~40-50% a month in cloud spend", ">$300,000 a month saved"]);
  expect(allSkills).toContain("Kubernetes (AKS, GKE)");
});

// ---------- a. hero without JavaScript and with reduced motion ----------
async function expectHeroText(page) {
  const hero = page.locator(".hero[data-hero]");
  await expect(hero.locator("h1#hero-name")).toHaveText(resume.basics.name);
  await expect(hero.locator("h1#hero-name")).toBeVisible();
  await expect(hero.locator(".hero-role")).toHaveText(resume.basics.label);
  await expect(hero.locator(".hero-role")).toBeVisible();
  await expect(hero.locator(".hero-summary")).toHaveText(resume.summary);
  await expect(hero.locator(".hero-summary")).toBeVisible();
  await expect(page.getByRole("link", { name: /Download résumé \(PDF\)/ })).toBeVisible();
  await expect(hero.getByRole("link", { name: "Contact me" })).toBeVisible();
  const values = page.locator(".stat-value");
  await expect(values).toHaveCount(costStats.length);
  for (let i = 0; i < costStats.length; i++) {
    await expect(values.nth(i)).toHaveText(costStats[i]);
    await expect(values.nth(i)).toBeVisible();
  }
  const titles = page.locator(".tl-title");
  await expect(titles).toHaveText(jobTitles);
  for (let i = 0; i < jobTitles.length; i++) await expect(titles.nth(i)).toBeVisible();
}

test.describe("hero text is there without help", () => {
  test.describe("JavaScript disabled", () => {
    test.use({ javaScriptEnabled: false });
    test("every résumé headline string is visible @smoke", async ({ page }) => {
      await page.goto("/");
      await expectHeroText(page);
    });
  });

  test.describe("reduced motion", () => {
    test.use({ reducedMotion: "reduce" });
    test("every résumé headline string is visible @smoke", async ({ page }) => {
      await page.goto("/");
      await expectHeroText(page);
      await expect(page.locator(".countup-live")).toHaveCount(0);
    });
  });
});

// ---------- b. count-up ends on the exact source text ----------
test.describe("count-up", () => {
  test.use({ reducedMotion: "no-preference" });

  test("ends on the exact source strings and is read once @smoke", async ({ page }) => {
    await page.goto("/");
    const stats = page.locator(".stat-value[data-countup]");
    await expect(stats).toHaveCount(costStats.length);
    for (let i = 0; i < costStats.length; i++) {
      const stat = stats.nth(i);
      await expect(stat.locator(".countup-src")).toHaveText(costStats[i]);
      await stat.scrollIntoViewIfNeeded();
      await expect(stat.locator(".countup-live")).toHaveText(costStats[i], { timeout: 10_000 });
      await expect(stat.locator(".countup-src")).toHaveText(costStats[i]);
      await expect(stat.locator(".countup-live")).toHaveAttribute("aria-hidden", "true");
      // Assistive tech gets the text once: the animated copy is hidden from it.
      const tree = await stat.ariaSnapshot();
      expect(tree.split(costStats[i]).length - 1, tree).toBe(1);
    }
  });
});

// ---------- c. marquee and the plain skills list ----------
test.describe("skills", () => {
  test("the marquee repeats resume.json and is hidden from assistive tech @smoke", async ({ page }) => {
    await page.goto("/");
    const marquee = page.locator(".marquee[data-marquee]");
    await expect(marquee).toHaveAttribute("aria-hidden", "true");
    const rows = marquee.locator(".marquee-row");
    await expect(rows).toHaveCount(2);
    for (let r = 0; r < 2; r++) {
      const lists = rows.nth(r).locator(":scope > ul");
      await expect(lists).toHaveCount(2);
      await expect(lists.nth(1)).toHaveClass(/marquee-dup/);
      const first = (await lists.nth(0).locator(".marquee-item").allTextContents()).map((t) => t.trim());
      expect(first).toEqual(allSkills);
      const dup = (await lists.nth(1).locator(".marquee-item").allTextContents()).map((t) => t.trim());
      expect(dup).toEqual(allSkills);
    }
  });

  test("the grouped list is exposed once, the marquee not at all @smoke", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".marquee").getByRole("listitem")).toHaveCount(0);
    const grid = page.locator(".skills-grid");
    for (const s of resume.skills) {
      const card = grid.locator(".skill-card").filter({ has: page.getByRole("heading", { name: s.category, exact: true }) });
      await expect(card).toHaveCount(1);
      const items = splitSkills(s.items);
      await expect(card.getByRole("listitem")).toHaveText(items);
    }
    const counts = new Map();
    for (const item of allSkills) counts.set(item, (counts.get(item) || 0) + 1);
    for (const [item, n] of counts) {
      await expect(page.getByRole("listitem").filter({ hasText: exact(item) }), item).toHaveCount(n);
      await expect(grid.getByRole("listitem").filter({ hasText: exact(item) }), item).toHaveCount(n);
    }
  });
});

// ---------- d. navigation and footer ----------
test.describe("chrome", () => {
  test("the footer links only to Résumé, Posts and Contact inside the site, and its wordmark is hidden", async ({ page }) => {
    await page.goto("/");
    const hrefs = await page.locator("footer.site-footer a[href^='/']").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    expect([...new Set(hrefs)].sort()).toEqual(["/", "/contact", "/posts"]);
    await expect(page.locator(".footer-wordmark")).toHaveAttribute("aria-hidden", "true");
  });
});

// ---------- e. theme toggle with the circular reveal ----------
test.describe("theme with motion allowed", () => {
  test.use({ reducedMotion: "no-preference" });

  test("the toggle still persists across a reload", async ({ page }) => {
    await page.goto("/");
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-theme", "dark");
    await page.locator("[data-theme-toggle]").click();
    await expect(html).toHaveAttribute("data-theme", "light");
    // Let the view transition end before reloading, an interrupted one is rejected.
    await expect
      .poll(() => page.evaluate(() => document.getAnimations().filter((a) => String(a.effect?.pseudoElement || "").includes("view-transition")).length), { timeout: 10_000 })
      .toBe(0);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("theme"))).toBe("light");
    await page.reload();
    await expect(html).toHaveAttribute("data-theme", "light");
  });
});

// ---------- f. nothing sideways at 360 px ----------
test.describe("360 px wide", () => {
  for (const url of ["/", "/posts", "/article/3", "/contact", "/article/999"]) {
    test(`no horizontal overflow on ${url} @smoke`, async ({ page, allowFailure }) => {
      allowFailure("/article/999");
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto(url);
      await expect(page.locator("h1").first()).toBeVisible();
      await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
    });
  }
});

// ---------- g. no console errors, no CSP violations ----------
// The page fixture fails a test on any console error, page error, CSP
// violation or failed same-origin response, so visiting is the assertion.
const GUARD_PAGES = ["/", "/posts", "/contact", "/auth", ...ARTICLES.map((a) => `/article/${a.id}`), "/article/999"];
for (const motion of ["reduce", "no-preference"]) {
  test.describe(`clean console, motion ${motion}`, () => {
    test.use({ reducedMotion: motion });
    for (const url of GUARD_PAGES) {
      test(`${url} logs no errors ${motion === "reduce" ? "@smoke" : ""}`, async ({ page, allowFailure }) => {
        allowFailure("/article/999");
        await page.goto(url);
        await expect(page.locator("h1").first()).toBeVisible();
        // Scroll to the end so the lazy effects (reveal, timeline, count-up) run.
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.waitForLoadState("load");
        await expect(page.locator("footer.site-footer")).toBeVisible();
      });
    }
  });
}

// ---------- h. timeline ----------
test.describe("timeline", () => {
  test.describe("motion allowed", () => {
    test.use({ reducedMotion: "no-preference" });
    test("lights the last item and fills the line at the end of #experience @smoke", async ({ page }) => {
      await page.goto("/");
      const wrap = page.locator("[data-timeline]");
      await expect(page.locator("html")).toHaveClass(/(^|\s)fx(\s|$)/);
      await wrap.scrollIntoViewIfNeeded();
      await page.evaluate(() => {
        const r = document.querySelector("[data-timeline]").getBoundingClientRect();
        window.scrollBy(0, r.bottom - window.innerHeight * 0.5);
      });
      await expect(page.locator(".tl-item").last()).toHaveClass(/is-lit/);
      await expect
        .poll(() => wrap.evaluate((el) => parseFloat(el.style.getPropertyValue("--tl-p"))))
        .toBeGreaterThan(0.95);
    });
  });

  test.describe("reduced motion", () => {
    test.use({ reducedMotion: "reduce" });
    test("sets no fx class and shows every item @smoke", async ({ page }) => {
      await page.goto("/");
      await expect(page.locator("html")).not.toHaveClass(/(^|\s)fx(\s|$)/);
      const items = page.locator(".tl-item");
      await expect(items).toHaveCount(resume.work.length);
      for (let i = 0; i < resume.work.length; i++) {
        await expect(items.nth(i).locator(".tl-card")).toBeVisible();
        await expect(items.nth(i).locator(".tl-title")).toHaveText(resume.work[i].title);
      }
    });
  });
});

// ---------- i. post card to article ----------
test("the featured post card opens its article @smoke", async ({ page }) => {
  await page.goto("/posts");
  const card = page.locator(".post-card--featured");
  await expect(card).toHaveCount(1);
  const link = card.locator(".post-title a");
  const title = (await link.innerText()).trim();
  await link.click();
  await expect(page).toHaveURL(/\/article\/\d+$/);
  await expect(page.locator("h1.article-title")).toBeVisible();
  await expect(page.locator("h1.article-title")).toHaveText(title);
});
