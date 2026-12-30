// Specs for the redesigned home page (hero, count-up, timeline, skills), the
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
const figureOf = (v) => v.split(" ")[0];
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
// Text a screen reader gets from an element: aria-hidden subtrees are skipped.
function textForAT(el) {
  const walk = (n) => {
    if (n.nodeType === Node.TEXT_NODE) return n.textContent;
    if (n.nodeType !== Node.ELEMENT_NODE || n.getAttribute("aria-hidden") === "true") return "";
    return Array.from(n.childNodes).map(walk).join("");
  };
  return walk(el).replace(/\s+/g, " ").trim();
}

test.describe("count-up", () => {
  test.use({ reducedMotion: "no-preference" });

  test("the figure ends on the source text and is read once @smoke", async ({ page }) => {
    await page.goto("/");
    const stats = page.locator(".stat-value");
    await expect(stats).toHaveCount(costStats.length);
    for (let i = 0; i < costStats.length; i++) {
      const stat = stats.nth(i);
      const figure = stat.locator(".stat-figure[data-countup]");
      await expect(figure.locator(".countup-src")).toHaveText(figureOf(costStats[i]));
      await stat.scrollIntoViewIfNeeded();
      await expect(figure.locator(".countup-live")).toHaveText(figureOf(costStats[i]), { timeout: 10_000 });
      await expect(figure.locator(".countup-src")).toHaveText(figureOf(costStats[i]));
      await expect(figure.locator(".countup-live")).toHaveAttribute("aria-hidden", "true");
      // Assistive tech gets the whole source string once: the animated copy is hidden from it.
      const at = await stat.evaluate(textForAT);
      expect(at).toBe(costStats[i]);
      const tree = await stat.ariaSnapshot();
      expect(tree.split(figureOf(costStats[i])).length - 1, tree).toBe(1);
    }
  });
});

// ---------- c. the skills grid ----------
test.describe("skills", () => {
  test("the grid lists equal resume.json, split outside parentheses @smoke", async ({ page }) => {
    await page.goto("/");
    const cards = page.locator(".skills-grid .skill-card");
    await expect(cards).toHaveCount(resume.skills.length);
    for (let i = 0; i < resume.skills.length; i++) {
      const card = cards.nth(i);
      await expect(card.locator("h3.label")).toHaveText(resume.skills[i].category);
      await expect(card.locator("ul.chips > li.chip")).toHaveText(splitSkills(resume.skills[i].items));
    }
    await expect(page.locator(".skills-grid .chip").filter({ hasText: /^Kubernetes \(AKS, GKE\)$/ })).toHaveCount(1);
  });

  test("every skill is exposed once to assistive tech @smoke", async ({ page }) => {
    await page.goto("/");
    const grid = page.locator(".skills-grid");
    for (const s of resume.skills) {
      const card = grid.locator(".skill-card").filter({ has: page.getByRole("heading", { name: s.category, exact: true }) });
      await expect(card).toHaveCount(1);
      await expect(card.getByRole("listitem")).toHaveText(splitSkills(s.items));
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
  test("the footer links only to Résumé, Posts and Contact inside the site and has no wordmark", async ({ page }) => {
    await page.goto("/");
    const hrefs = await page.locator("footer.site-footer a[href^='/']").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    // The terrain data credit links to the committed notice (content hashed).
    const notice = hrefs.filter((h) => h.startsWith("/public/terrain/NOTICE.md?v="));
    expect(notice).toHaveLength(1);
    expect([...new Set(hrefs.filter((h) => !notice.includes(h)))].sort()).toEqual(["/", "/#experience", "/contact", "/posts"]);
    await expect(page.locator(".footer-wordmark")).toHaveCount(0);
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
test("posts show as equal cards and the first one opens its article @smoke", async ({ page }) => {
  await page.goto("/posts");
  await expect(page.locator(".post-card--featured")).toHaveCount(0);
  const cards = page.locator(".post-grid > .post-card");
  const n = await cards.count();
  expect(n).toBeGreaterThan(1);
  const widths = [];
  for (let i = 0; i < n; i++) widths.push(Math.round((await cards.nth(i).boundingBox()).width));
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);
  const link = cards.first().locator(".post-title a");
  const title = (await link.innerText()).trim();
  await link.click();
  await expect(page).toHaveURL(/\/article\/\d+$/);
  await expect(page.locator("h1.article-title")).toBeVisible();
  await expect(page.locator("h1.article-title")).toHaveText(title);
});

// ---------- j. the black and white frame ----------
test("home sections follow the production page order @smoke", async ({ page }) => {
  await page.goto("/");
  const sels = ["#hero-name", "#featured", "#education", "#about", "#experience", "#experience .stats", "#skills", "#writing"];
  const tops = await page.evaluate((list) => list.map((q) => document.querySelector(q).getBoundingClientRect().top + window.scrollY), sels);
  for (let i = 1; i < tops.length; i++) {
    expect(tops[i], `${sels[i]} must sit below ${sels[i - 1]}`).toBeGreaterThan(tops[i - 1]);
  }
  await expect(page.locator(".section-index")).toHaveText(["01", "02", "03", "04", "05"]);
  await expect(page.locator("main h2")).toHaveText([resume.featured.title, /My Education/, /About/, /Relevant Work History/, /Skills/, /Writing/]);
  // the highlights strip is the lead-in of the work history section
  await expect(page.locator("#experience .stats")).toHaveCount(1);
});

test.describe("the hero name stays on one line", () => {
  for (const width of [1440, 390, 360]) {
    test(`at ${width} px wide @smoke`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      const h1 = page.locator("h1#hero-name");
      await expect(h1).toBeVisible();
      const m = await h1.evaluate((el) => {
        const cs = getComputedStyle(el);
        const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
        return { height: el.getBoundingClientRect().height, lh, sw: el.scrollWidth, cw: el.clientWidth };
      });
      expect(m.height, JSON.stringify(m)).toBeLessThan(m.lh * 1.5);
      expect(m.sw, JSON.stringify(m)).toBeLessThanOrEqual(m.cw);
    });
  }
});

test("no gradient text and no glow on headings or figures @smoke", async ({ page }) => {
  await page.goto("/");
  const found = await page.evaluate(() => {
    const bad = [];
    for (const el of document.querySelectorAll("h1, h2, .stat-figure")) {
      const cs = getComputedStyle(el);
      const clip = cs.backgroundClip || cs.webkitBackgroundClip;
      if (clip === "text") bad.push(`${el.tagName}.${el.className} background-clip:${clip}`);
      if (cs.backgroundImage !== "none") bad.push(`${el.tagName}.${el.className} background-image`);
      if (cs.textShadow !== "none") bad.push(`${el.tagName}.${el.className} text-shadow`);
    }
    return bad;
  });
  expect(found).toEqual([]);
});

test("the four hero buttons have the same height @smoke", async ({ page }) => {
  await page.goto("/");
  const btns = page.locator(".hero .cta-row .btn");
  await expect(btns).toHaveCount(4);
  const heights = await btns.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height * 10) / 10));
  expect(new Set(heights).size, heights.join(",")).toBe(1);
});
