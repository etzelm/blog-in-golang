// Snow on the ground in the home page world. The server runs with
// WEATHER=fixtures, so /api/weather?state=<name> serves a recorded snapshot
// with recorded snow (the SNODAS depth of 2026-12-26 and the SNOTEL answer of
// that day) and nothing reaches NSIDC or NRCS. Each test asserts the state
// the world publishes and the readout, never pixels.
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
  await page.waitForFunction(() => !!document.querySelector("[data-hero]").dataset.worldSnowCover, null, { timeout: 30_000 });
  return urls;
}

function noSnowHosts(urls) {
  expect(urls.filter((u) => /nsidc|egov\.usda|nrcs/i.test(u))).toEqual([]);
}

const hero = (page) => page.locator(".hero[data-hero]");
const readout = (page) => page.locator("[data-world-wx-text]");

for (const [state, cover, says] of [
  ["clear", "snodas", "snow: NOAA SNODAS model, Dec 26"],
  ["snow-deep", "snodas", "snow: NOAA SNODAS model, Dec 26"],
  ["snow-thin", "snodas", "snow: NOAA SNODAS model, Dec 26"],
  ["snow-none", "snodas", "snow: NOAA SNODAS model, Dec 26"],
  ["snow-snotel", "snotel", "snow: 9 NRCS SNOTEL stations (provisional), fitted to elevation"],
]) {
  test(`${state}: snow from ${cover}, named in the readout @no-wk`, async ({ page, baseURL }) => {
    const urls = await open(page, baseURL, state);
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-snow-cover", cover);
    // textContent: a narrow screen may hide the source lines with CSS
    expect(await readout(page).textContent()).toContain(says);
    noSnowHosts(urls);
  });
}

test("snow-missing: the fixed snow line and nothing said about snow @no-wk", async ({ page, baseURL }) => {
  const urls = await open(page, baseURL, "snow-missing");
  if (!urls) return;
  await expect(hero(page)).toHaveAttribute("data-world-snow-cover", "line");
  expect(await readout(page).textContent()).not.toContain("snow:");
  noSnowHosts(urls);
});

test("unavailable: the fixed snow line, readout hidden @no-wk", async ({ page, baseURL }) => {
  const urls = await open(page, baseURL, "unavailable");
  if (!urls) return;
  await expect(hero(page)).toHaveAttribute("data-world-snow-cover", "line");
  await expect(readout(page)).toBeHidden();
});

test("a time other than Now keeps the fixed snow line @no-wk", async ({ page, baseURL }) => {
  const urls = await open(page, baseURL, "clear");
  if (!urls) return;
  await expect(hero(page)).toHaveAttribute("data-world-snow-cover", "snodas");
  const btn = page.getByRole("button", { name: /^Scene time:/ });
  await btn.click();
  await expect(hero(page)).toHaveAttribute("data-world-snow-cover", "moment");
  expect(await readout(page).textContent()).not.toContain("snow:");
});
