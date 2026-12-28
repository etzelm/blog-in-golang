// Active fires on the terrain. The server runs with WEATHER=fixtures, so
// /api/weather?state=fires serves the recorded NASA FIRMS detections of
// 2024-09-10 and nothing reaches FIRMS. Each test asserts the state the
// world publishes and the readout, never pixels.
import { test, expect } from "./fixtures.js";

test.describe.configure({ mode: "parallel" });
test.use({ reducedMotion: "no-preference" });

async function open(page, baseURL, state, time) {
  const urls = [];
  page.on("request", (r) => urls.push(r.url()));
  await page.route("**/api/weather*", (r) => r.continue({ url: `${baseURL}/api/weather?state=${state}` }));
  await page.addInitScript((f) => {
    if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", f);
  }, JSON.stringify({ y: 1, time }));
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  if ((await page.evaluate(() => document.documentElement.dataset.world)) !== "live") return null;
  await page.waitForFunction(() => !!document.querySelector("[data-hero]").dataset.worldFires, null, { timeout: 30_000 });
  return urls;
}

const hero = (page) => page.locator(".hero[data-hero]");
const readout = (page) => page.locator("[data-world-wx-text]");
const noFireHosts = (urls) => expect(urls.filter((u) => /nasa\.gov|modaps|eosdis/i.test(u))).toEqual([]);

for (const [when, time] of [["night", "2026-12-22T06:00:00Z"], ["day", "2026-12-21T20:03:00Z"]]) {
  test(`fires, ${when}: the recorded detections glow and are named @no-wk`, async ({ page, baseURL }) => {
    const urls = await open(page, baseURL, "fires", time);
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-fires", "active");
    expect(Number(await hero(page).getAttribute("data-world-fire-count"))).toBeGreaterThan(500);
    // textContent: a narrow screen may hide the source lines with CSS
    expect(await readout(page).textContent()).toMatch(/fires: \d+ satellite detections in 24 h, newest .* before the end of Sep 10, 2024 \(recorded\) \(NASA FIRMS VIIRS 375 m and MODIS 1 km\)/);
    noFireHosts(urls);
  });
}

for (const [state, says] of [["fires-none", "none"], ["clear", "missing"]]) {
  test(`${state}: nothing drawn or said about fire @no-wk`, async ({ page, baseURL }) => {
    const urls = await open(page, baseURL, state, "2026-12-22T06:00:00Z");
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-fires", says);
    expect(await readout(page).textContent()).not.toContain("fires:");
    noFireHosts(urls);
  });
}
