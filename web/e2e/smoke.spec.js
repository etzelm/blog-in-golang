// Smoke aloft in the home page world. The server runs with WEATHER=fixtures,
// so /api/weather?state=<name> serves recorded weather with a smoke case and
// nothing reaches NOAA HMS. Each test asserts the state the world publishes
// and the readout, never pixels.
import { test, expect } from "./fixtures.js";

const PIN = { y: 1, time: "2026-12-21T20:03:00Z" };

test.describe.configure({ mode: "parallel" });
test.use({ reducedMotion: "no-preference" });

async function open(page, baseURL, state) {
  const urls = [];
  page.on("request", (r) => urls.push(r.url()));
  await page.route("**/api/weather*", (r) => r.continue({ url: `${baseURL}/api/weather?state=${state}` }));
  await page.addInitScript((f) => {
    if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", f);
  }, JSON.stringify(PIN));
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  if ((await page.evaluate(() => document.documentElement.dataset.world)) !== "live") return null;
  await page.waitForFunction(() => !!document.querySelector("[data-hero]").dataset.worldSmoke, null, { timeout: 30_000 });
  return urls;
}

const hero = (page) => page.locator(".hero[data-hero]");
const readout = (page) => page.locator("[data-world-wx-text]");
const noHMS = (urls) => expect(urls.filter((u) => /nesdis|noaa\.gov|airnow/i.test(u))).toEqual([]);

for (const [state, density] of [
  ["smoke-light", "light"],
  ["smoke-heavy", "heavy"],
]) {
  test(`${state}: smoke aloft named with its source, never as air quality @no-wk`, async ({ page, baseURL }) => {
    const urls = await open(page, baseURL, state);
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-smoke", density);
    // textContent: a narrow screen may hide the source lines with CSS
    const text = await readout(page).textContent();
    expect(text).toMatch(new RegExp(`smoke aloft: ${density} \\(NOAA HMS, \\d+:\\d\\d (AM|PM)\\)`));
    expect(text).not.toMatch(/air quality|AQI|PM2\.5/i);
    noHMS(urls);
  });
}

for (const [state, published] of [
  ["smoke-none", "none"],
  ["smoke-missing", "missing"],
  ["clear", "missing"],
]) {
  test(`${state}: clear sky and nothing said about smoke @no-wk`, async ({ page, baseURL }) => {
    const urls = await open(page, baseURL, state);
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-smoke", published);
    // the fixture label itself names the state ("smoke-none"), so look for the readout line
    expect(await readout(page).textContent()).not.toContain("smoke aloft");
    noHMS(urls);
  });
}
