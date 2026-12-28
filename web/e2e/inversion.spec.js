// Winter valley inversions in the home page world. The server runs with
// WEATHER=fixtures, so /api/weather?state=<name> serves recorded weather and
// nothing reaches NWS or NRCS. Each test asserts the state the world
// publishes and the readout, never pixels.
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
  await page.waitForFunction(() => !!document.querySelector("[data-hero]").dataset.worldInversionState, null, { timeout: 30_000 });
  return urls;
}

const hero = (page) => page.locator(".hero[data-hero]");
// textContent: a narrow screen may hide the source lines with CSS
const readout = (page) => page.locator("[data-world-wx-text]").textContent();
const noThirdParty = (urls) => expect(urls.filter((u) => /weather\.gov|usda\.gov|noaa|iastate/i.test(u))).toEqual([]);

for (const [state, kind, said = kind] of [
  ["inversion", "fog"],
  ["inversion-haze", "haze", "cold air"],
]) {
  test(`${state}: ${kind} in the basin, with its top and sources @no-wk`, async ({ page, baseURL }) => {
    const urls = await open(page, baseURL, state);
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-inversion-state", kind);
    expect(await readout(page)).toMatch(new RegExp(`valley inversion: ${said} below about [\\d,]+ ft \\(estimated\\), \\d+°F warmer above \\(NWS, NRCS SNOTEL\\)`));
    noThirdParty(urls);
  });
}

for (const [state, published] of [
  ["clear", "none"],
  ["overcast", "none"],
  ["unavailable", "off"],
]) {
  test(`${state}: no inversion, nothing said @no-wk`, async ({ page, baseURL }) => {
    const urls = await open(page, baseURL, state);
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-inversion-state", published);
    expect((await readout(page)) || "").not.toContain("valley inversion");
    noThirdParty(urls);
  });
}
