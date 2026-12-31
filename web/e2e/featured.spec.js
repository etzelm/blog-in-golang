// The header mark, the featured lead section and the hero under different
// role and summary lengths. Résumé text comes from blog/data/resume.json.
import { test, expect, resume, noHorizontalOverflow } from "./fixtures.js";

const LIVE = { reducedMotion: "no-preference" };

test("the header brand is the ME mark with an accessible name and a 44 px target @smoke", async ({ page }) => {
  await page.goto("/");
  const brand = page.getByRole("link", { name: "Mitchell Etzel, home" });
  await expect(brand).toHaveCount(1);
  await expect(brand).toHaveAttribute("href", "/");
  await expect(brand.locator(".brand-mark")).toHaveText("ME");
  // the name is hidden text next to the decorative mark (no aria-label)
  await expect(brand.locator(".visually-hidden")).toHaveText("Mitchell Etzel, home");
  const box = await brand.boundingBox();
  expect(box.width, JSON.stringify(box)).toBeGreaterThanOrEqual(44);
  expect(box.height, JSON.stringify(box)).toBeGreaterThanOrEqual(44);
  // the footer brand keeps its text
  await expect(page.locator(".site-footer .brand-name")).toHaveText("Mitchell Etzel");
});

test("featured links match resume.json, open in a new tab and are easy to tap @smoke", async ({ page, context }) => {
  await page.goto("/");
  const section = page.locator("section#featured");
  await expect(section).toHaveAttribute("data-shot", "featured");
  await expect(section).toHaveClass(/featured/);
  await expect(section.locator("h2")).toHaveText(resume.featured.title);
  const links = section.locator(".featured-list > .featured-item > a.featured-link");
  await expect(links).toHaveCount(resume.featured.items.length);
  for (const [i, item] of resume.featured.items.entries()) {
    const link = links.nth(i);
    await link.scrollIntoViewIfNeeded();
    await expect(link).toHaveAttribute("href", item.link);
    await expect(link).toHaveAttribute("target", "_blank");
    expect(((await link.getAttribute("rel")) || "").split(/\s+/)).toEqual(expect.arrayContaining(["noopener", "noreferrer"]));
    await expect(link).toContainText(item.title);
    const box = await link.boundingBox();
    expect(box.height, `${item.title} ${JSON.stringify(box)}`).toBeGreaterThanOrEqual(44);
    expect(box.width, `${item.title} ${JSON.stringify(box)}`).toBeGreaterThanOrEqual(44);
  }
  // a click navigates a new tab to the link and leaves this one on the home page
  // (the suite stubs external hosts, so a stubbed answer may close the tab again:
  // watch the request, not the tab)
  const first = resume.featured.items[0].link;
  const nav = context.waitForEvent("request", (r) => r.url() === first && r.isNavigationRequest());
  await links.first().click();
  const request = await nav;
  // a request from a tab with no opener has no frame to ask for
  const frame = (() => {
    try {
      return request.frame();
    } catch {
      return null;
    }
  })();
  expect(frame && frame.page() === page, "the link opens in another tab").toBeFalsy();
  expect(page.url()).toMatch(/\/$/);
});

test("the merged pull request count is the server's, everywhere the page states it @smoke", async ({ page }) => {
  await page.goto("/");
  const count = "1,184 merged pull requests since September 2026";
  await expect(page.locator(".hero-summary")).toContainText(`with ${count}.`);
  await expect(page.locator("#featured .featured-detail").first()).toContainText(count);
  for (const meta of ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) {
    await expect(page.locator(meta)).toHaveAttribute("content", resume.summary);
  }
  expect(resume.summary).toContain(count);
  expect(await page.content()).not.toMatch(/over \d+ merged/i);
});

// ---------- hero robustness ----------
const LABELS = {
  "20 characters": "Engineering Director",
  "the current label": null,
  "60 characters with / and &": "AI Engineering Leader / Cloud Security & Platform Maintainer",
};
const SUMMARIES = {
  "1 sentence": "Builds AI agent systems and the cloud platforms that run them.",
  "2 sentences": "Builds AI agent systems and the cloud platforms that run them. Maintainer of an open-source AI agent with many merged pull requests.",
  "4 sentences":
    "Builds AI agent systems and the cloud platforms that run them. Maintainer of an open-source AI agent with many merged pull requests. Eight years building, securing and operating SaaS platforms across AWS, Azure and GCP. Writing Go since 2018 and leading teams that ship it.",
};

for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  test.describe(`hero text fits at ${width}x${height}`, () => {
    test.use({ ...LIVE, viewport: { width, height } });

    test("any role and summary length: no overflow, one-line name, no peak label under the text", async ({ page }, testInfo) => {
      // the lowest quality has the same layout and draws faster
      await page.addInitScript(() => { localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1 })); localStorage.setItem("terrain-quality", "low"); });
      await page.goto("/");
      await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
      const live = (await page.evaluate(() => document.documentElement.dataset.world)) === "live";
      await page.evaluate(() => document.fonts.ready);
      if (live) await expect.poll(() => page.locator(".world .peak.is-on").count(), { message: "hero shot labels" }).toBeGreaterThanOrEqual(1);
      const current = await page.locator(".hero-role").textContent();
      expect(current).toBe(resume.basics.label);
      for (const [labelName, label] of Object.entries(LABELS)) {
        for (const [summaryName, summary] of Object.entries(SUMMARIES)) {
          const what = `${testInfo.project.name} ${width}px, label ${labelName}, summary ${summaryName}`;
          await page.evaluate(
            ([role, text]) => {
              document.querySelector(".hero-role").textContent = role;
              document.querySelector(".hero-summary").textContent = text;
            },
            [label ?? current, summary],
          );
          // two frames: layout settles and the world places its labels again;
          // then the labels' easing (220 ms) and fades (250 ms) finish
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          await page.waitForFunction(() => document.getAnimations().filter((a) => a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest(".world")).every((a) => a.playState !== "running"));
          expect.soft(await noHorizontalOverflow(page), `${what}: no sideways scroll`).toBe(true);
          const m = await page.evaluate(() => {
            const h1 = document.querySelector("h1#hero-name");
            const cs = getComputedStyle(h1);
            const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
            const box = (el) => {
              const r = el.getBoundingClientRect();
              return { l: r.left, t: r.top, r: r.right, b: r.bottom };
            };
            const text = box(document.querySelector(".hero-text"));
            const hits = [...document.querySelectorAll(".world .peak.is-on .peak-label")]
              .filter((el) => {
                const cs2 = getComputedStyle(el);
                const r = el.getBoundingClientRect();
                return cs2.visibility !== "hidden" && cs2.display !== "none" && r.width > 0 && r.height > 0;
              })
              .map((el) => ({ name: el.textContent.trim(), ...box(el) }))
              .filter((p) => p.l < text.r && p.r > text.l && p.t < text.b && p.b > text.t);
            return { h: h1.getBoundingClientRect().height, lh, sw: h1.scrollWidth, cw: h1.clientWidth, text, hits };
          });
          expect.soft(m.h, `${what}: the name stays on one line ${JSON.stringify(m)}`).toBeLessThan(m.lh * 1.5);
          expect.soft(m.sw, `${what}: the name fits its box`).toBeLessThanOrEqual(m.cw);
          expect.soft(m.hits, `${what}: the text panel ${JSON.stringify(m.text)} must not cover a peak label`).toEqual([]);
        }
      }
    });
  });
}
