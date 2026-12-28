// River flow and lake ice in the home page world. The server runs with
// WEATHER=fixtures, so /api/weather?state=<name> serves recorded gauges and
// temperatures and nothing reaches OWRD, USGS or NRCS. Each test asserts the
// state the world publishes and the readout, never pixels.
import { test, expect } from "./fixtures.js";

const PIN = { y: 1, time: "2026-12-26T20:03:00Z" };

test.describe.configure({ mode: "parallel" });
// a small window: these draw at high quality, slow without a graphics card
test.use({ reducedMotion: "no-preference", viewport: { width: 900, height: 600 } });
test.beforeEach(() => test.setTimeout(90_000));

// quality is pinned above the lowest tier: that one keeps plain water
async function open(page, baseURL, state, quality = "high") {
  const urls = [];
  page.on("request", (r) => urls.push(r.url()));
  await page.route("**/api/weather*", (r) => r.continue({ url: `${baseURL}/api/weather?state=${state}` }));
  await page.addInitScript(([f, q]) => {
    localStorage.setItem("terrain-freeze", f);
    localStorage.setItem("terrain-quality", q);
  }, [JSON.stringify(PIN), quality]);
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  if ((await page.evaluate(() => document.documentElement.dataset.world)) !== "live") return null;
  await page.waitForFunction(() => !!document.querySelector("[data-hero]").dataset.worldIceState, null, { timeout: 30_000 });
  // a paused page draws on demand and loads its lakes after ten frames
  await page.evaluate(async () => {
    for (let i = 0; i < 12 && !document.documentElement.dataset.worldFrameMs; i++) {
      window.dispatchEvent(new Event("scroll"));
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
    }
  });
  return urls;
}

function noWaterHosts(urls) {
  expect(urls.filter((u) => /wrd\.state|waterdata|egov\.usda/i.test(u))).toEqual([]);
}

const hero = (page) => page.locator(".hero[data-hero]");
const readout = (page) => page.locator("[data-world-wx-text]");

for (const [state, ice, flow, says] of [
  ["water-open", "frozen", "464 cfs, below normal", /lake ice: 1\d of 117 lakes frozen \(estimated/],
  ["water-frozen", "frozen", "1160 cfs, above normal", /lake ice: 117 of 117 lakes frozen \(estimated/],
]) {
  test(`${state}: gauges and an ice estimate, both named for what they are @no-wk`, async ({ page, baseURL }) => {
    const urls = await open(page, baseURL, state);
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-flow-state", "on");
    await expect(hero(page)).toHaveAttribute("data-world-ice-state", ice, { timeout: 20_000 });
    const text = await readout(page).textContent();
    expect(text).toContain(`river flow: Deschutes at Benham Falls ${flow} (OWRD and USGS, provisional)`);
    expect(text).toMatch(says);
    noWaterHosts(urls);
  });
}

test("the lowest quality keeps plain water @no-wk", async ({ page, baseURL }) => {
  const urls = await open(page, baseURL, "water-frozen", "low");
  if (!urls) return;
  await expect(hero(page)).toHaveAttribute("data-world-flow-state", "low");
  await expect(hero(page)).toHaveAttribute("data-world-ice-state", "low");
});

test("no gauges and no temperatures: plain water, nothing said @no-wk", async ({ page, baseURL }) => {
  const urls = await open(page, baseURL, "unavailable");
  if (!urls) return;
  await expect(hero(page)).toHaveAttribute("data-world-flow-state", "missing");
  await expect(hero(page)).toHaveAttribute("data-world-ice-state", "missing");
});

test("a time other than Now has plain rivers and open lakes @no-wk", async ({ page, baseURL }) => {
  const urls = await open(page, baseURL, "water-frozen");
  if (!urls) return;
  await expect(hero(page)).toHaveAttribute("data-world-ice-state", "frozen", { timeout: 20_000 });
  await page.getByRole("button", { name: /^Scene time:/ }).click();
  await expect(hero(page)).toHaveAttribute("data-world-ice-state", "moment");
  expect(await readout(page).textContent()).not.toMatch(/river flow:|lake ice:/);
});
