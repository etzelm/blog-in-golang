// The live scene's controls and readouts (.world-ui): on every screen they stay
// whole, off the résumé's text, the hero card and the footer. Sizes sit on both sides of
// each place where the layout changes. Live WebGL2 path only; a project on the
// static path has no controls and stops.
import { test, expect, openPast } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });
// every new size is a full redraw, slow without a graphics card
test.describe.configure({ timeout: 90_000 });

// a full weather readout, the tallest the page shows
async function live(page, baseURL, theme, quality) {
  await page.route("**/api/weather*", (r) => r.continue({ url: `${baseURL}/api/weather?state=smoke-heavy` }));
  await page.addInitScript(([t, q]) => {
    localStorage.setItem("theme", t);
    if (q) localStorage.setItem("terrain-quality", q);
    localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1, time: "2026-12-22T06:00:00Z" }));
  }, [theme, quality]);
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  if ((await page.evaluate(() => document.documentElement.dataset.world)) !== "live") return false;
  await expect(page.locator("[data-world-wx-text]")).toContainText("Bend:", { timeout: 30_000 });
  return true;
}

async function resize(page, width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
  // the scene's own resize and the observer that places the row
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 100)))));
}

// every fault as a sentence, so a failure names the control and by how much
const faults = (page, least = 4) =>
  page.evaluate((least) => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { l: r.left, t: r.top + scrollY, r: r.right, b: r.bottom + scrollY };
    };
    const shown = (el) => el.checkVisibility() && el.getBoundingClientRect().width > 1;
    const over = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5;
    const ui = [...document.querySelectorAll(".world-ui .btn, .world-hud, .world-time, .world-wx, .world-now, .world-past")].filter(shown).map((el) => ({ name: el.className.split(" ").pop(), ...box(el) }));
    const fixed = getComputedStyle(document.querySelector(".world-ui")).position === "fixed";
    const card = box(document.querySelector(".hero-text"));
    const panel = box(document.querySelector("#experience"));
    const place = document.querySelector(".terrain-readout");
    const out = ui.length < least ? [`only ${ui.length} controls shown`] : [];
    // in explore, and with the time machine open on a phone, the page steps aside
    const alone = document.documentElement.dataset.explore === "1";
    ui.forEach((a, i) => {
      if (a.l < 0 || a.r > innerWidth) out.push(`${a.name} runs off the screen: ${Math.round(a.l)} to ${Math.round(a.r)} of ${innerWidth}`);
      if (!alone && over(a, card)) out.push(`${a.name} lies over the hero card by ${Math.round(card.b - a.t)}px`);
      if (!alone && shown(place) && over(a, box(place))) out.push(`${a.name} lies over the place line`);
      // a fixed row passes every line of the panel as the page scrolls
      if (!alone && (fixed ? a.l < panel.r : over(a, panel))) out.push(`${a.name} lies over the panel by ${Math.round(panel.r - a.l)}px`);
      ui.slice(i + 1).forEach((b) => over(a, b) && out.push(`${a.name} lies over ${b.name}`));
    });
    // at the end of the page nothing more can scroll out from under a fixed row
    // (what a visitor has opened may lie there until it is closed)
    if (fixed && !alone && !document.documentElement.dataset.worldPast && !document.querySelector('.now-line [aria-expanded="true"]')) {
      const y = scrollY;
      scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
      const foot = [...document.querySelectorAll(".site-footer a, .site-footer p, .site-footer span:not(.profile)")].filter(shown).map((el) => ({ text: el.textContent.trim().slice(0, 30), ...box(el) }));
      ui.forEach((a) => foot.forEach((f) => over({ ...a, t: a.t - y + scrollY, b: a.b - y + scrollY }, f) && out.push(`${a.name} lies over the footer's "${f.text}"`)));
      scrollTo({ top: y, behavior: "instant" });
    }
    return out;
  }, least);

async function check(page, sizes) {
  for (const [w, h] of sizes) {
    await resize(page, w, h);
    expect(await faults(page), `${w}x${h}`).toEqual([]);
  }
}

// (the lowest quality has the same layout and draws faster)
for (const theme of ["dark", "light"]) {
  test(`wide screens: the controls stay beside the résumé panel, ${theme} @desktop-only`, async ({ page, baseURL }) => {
    if (!(await live(page, baseURL, theme, "low"))) return;
    await check(page, [[1101, 800], [1180, 820], [1280, 720], [1366, 657], [1440, 900], [1200, 861]]);
  });

  // twice the text size, set in the browser: the résumé's column is as wide as
  // the screen, so the controls stand under the first card and scroll away
  test(`large text: the controls stay off the résumé, ${theme} @desktop-only`, async ({ page, baseURL }) => {
    const browser = await page.context().newCDPSession(page);
    await browser.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
    if (!(await live(page, baseURL, theme, "low"))) return;
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("32px");
    await check(page, [[1440, 900], [1280, 800]]);
  });

  test(`tablets: no control runs off the screen, ${theme} @desktop-only`, async ({ page, baseURL }) => {
    if (!(await live(page, baseURL, theme, "low"))) return;
    await check(page, [[761, 1000], [768, 1024], [1024, 600], [820, 1180]]);
  });

  test(`phones: the readout stays off the hero card, ${theme} @mobile-only @no-wk`, async ({ page, baseURL }) => {
    if (!(await live(page, baseURL, theme, "low"))) return;
    await check(page, [[360, 640], [393, 659], [844, 390], [659, 393], [390, 844]]);
  });
}

// scrolling on, a row of controls that meets the menu bar fades, so no half
// buttons show there, cut off at its edge. Browsers without scroll-driven
// animations scroll the row under the bar as before
test("phones: no half row of controls shows under the menu bar @mobile-only", async ({ page, baseURL }) => {
  if (!(await live(page, baseURL, "dark", "low"))) return;
  test.skip(!(await page.evaluate(() => CSS.supports("animation-timeline: view()"))), "no scroll-driven animations");
  // the row's top this far below the bar's lower edge (less than 0: under it)
  const at = async (gap) => {
    await page.evaluate((gap) => {
      const bar = document.querySelector(".site-header").getBoundingClientRect().bottom;
      const top = document.querySelector(".world-buttons").getBoundingClientRect().top + scrollY;
      scrollTo({ top: top - bar - gap, behavior: "instant" });
    }, gap);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    return page.locator(".world-buttons").evaluate((el) => getComputedStyle(el).visibility);
  };
  expect(await at(8), "just below the bar").toBe("visible");
  expect(await at(-22), "half under the bar").toBe("hidden");
  expect(await at(8), "back below the bar").toBe("visible");
});

// what a visitor opens stays clear as well: a reading's source, the time
// machine on its fullest day, and that day's list of sources. The lowest
// quality has the same layout and draws faster
for (const [w, h, tag] of [[1200, 861, "@desktop-only"], [820, 1180, "@desktop-only"], [390, 844, "@mobile-only @no-wk"]]) {
  test(`${w}x${h}: a reading's source and the time machine open clear of the résumé ${tag}`, async ({ page, baseURL }) => {
    if (!(await live(page, baseURL, "dark", "low"))) return;
    await resize(page, w, h);
    await page.locator(".now-line button").first().click();
    await expect(page.locator("#now-detail")).toBeVisible();
    expect(await faults(page), "a reading's source").toEqual([]);
    await openPast(page);
    expect(await faults(page, 2), "time machine").toEqual([]);
    await page.locator(".past-day", { hasText: "Wildfires" }).click();
    await expect(page.locator(".past-note")).toContainText("September 9, 2024");
    await page.locator(".past-more summary").click();
    await expect(page.locator(".past-facts a").first()).toBeVisible();
    expect(await faults(page, 2), "what is real here").toEqual([]);
  });
}
