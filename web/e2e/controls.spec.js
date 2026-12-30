// The live scene's controls and readouts (.world-ui): on every screen they stay
// whole, off the résumé's text, the hero card and the footer. Sizes sit on both sides of
// each place where the layout changes. Live WebGL2 path only; a project on the
// static path has no controls and stops.
import { test, expect } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });
// every new size is a full redraw, slow without a graphics card
test.describe.configure({ timeout: 90_000 });

// a full weather readout, the tallest the page shows
async function live(page, baseURL, theme) {
  await page.route("**/api/weather*", (r) => r.continue({ url: `${baseURL}/api/weather?state=smoke-heavy` }));
  await page.addInitScript((t) => {
    localStorage.setItem("theme", t);
    localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1, time: "2026-12-22T06:00:00Z" }));
  }, theme);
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
const faults = (page) =>
  page.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { l: r.left, t: r.top + scrollY, r: r.right, b: r.bottom + scrollY };
    };
    const shown = (el) => el.checkVisibility() && el.getBoundingClientRect().width > 1;
    const over = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5;
    const ui = [...document.querySelectorAll(".world-ui .btn, .world-hud, .world-time, .world-wx")].filter(shown).map((el) => ({ name: el.className.split(" ").pop(), ...box(el) }));
    const fixed = getComputedStyle(document.querySelector(".world-ui")).position === "fixed";
    const card = box(document.querySelector(".hero-text"));
    const panel = box(document.querySelector("#experience"));
    const place = document.querySelector(".terrain-readout");
    const out = ui.length < 4 ? [`only ${ui.length} controls shown`] : [];
    ui.forEach((a, i) => {
      if (a.l < 0 || a.r > innerWidth) out.push(`${a.name} runs off the screen: ${Math.round(a.l)} to ${Math.round(a.r)} of ${innerWidth}`);
      if (over(a, card)) out.push(`${a.name} lies over the hero card by ${Math.round(card.b - a.t)}px`);
      if (shown(place) && over(a, box(place))) out.push(`${a.name} lies over the place line`);
      // a fixed row passes every line of the panel as the page scrolls
      if (fixed ? a.l < panel.r : over(a, panel)) out.push(`${a.name} lies over the panel by ${Math.round(panel.r - a.l)}px`);
      ui.slice(i + 1).forEach((b) => over(a, b) && out.push(`${a.name} lies over ${b.name}`));
    });
    // at the end of the page nothing more can scroll out from under a fixed row
    if (fixed) {
      const y = scrollY;
      scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
      const foot = [...document.querySelectorAll(".site-footer a, .site-footer p, .site-footer span:not(.profile)")].filter(shown).map((el) => ({ text: el.textContent.trim().slice(0, 30), ...box(el) }));
      ui.forEach((a) => foot.forEach((f) => over({ ...a, t: a.t - y + scrollY, b: a.b - y + scrollY }, f) && out.push(`${a.name} lies over the footer's "${f.text}"`)));
      scrollTo({ top: y, behavior: "instant" });
    }
    return out;
  });

// sizes with the shortest label on the time button, then one size with the
// longest ("Golden hour", two steps on), where the row needs the most room
async function check(page, sizes, last) {
  for (const [w, h] of sizes) {
    await resize(page, w, h);
    expect(await faults(page), `${w}x${h}`).toEqual([]);
  }
  const btn = page.locator("[data-world-time-mode]");
  await btn.dispatchEvent("click");
  await btn.dispatchEvent("click");
  await expect(btn).toHaveText("Golden hour");
  await resize(page, ...last);
  expect(await faults(page), `${last.join("x")}, Golden hour`).toEqual([]);
}

for (const theme of ["dark", "light"]) {
  test(`wide screens: the controls stay beside the résumé panel, ${theme} @desktop-only`, async ({ page, baseURL }) => {
    if (!(await live(page, baseURL, theme))) return;
    await check(page, [[1101, 800], [1180, 820], [1280, 720], [1440, 900]], [1200, 861]);
  });

  test(`tablets: no control runs off the screen, ${theme} @desktop-only`, async ({ page, baseURL }) => {
    if (!(await live(page, baseURL, theme))) return;
    await check(page, [[761, 1000], [768, 1024], [1024, 600]], [820, 1180]);
  });

  test(`phones: the readout stays off the hero card, ${theme} @mobile-only @no-wk`, async ({ page, baseURL }) => {
    if (!(await live(page, baseURL, theme))) return;
    await check(page, [[360, 640], [393, 659], [844, 390], [659, 393]], [390, 844]);
  });
}
