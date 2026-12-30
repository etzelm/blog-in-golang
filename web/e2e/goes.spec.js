// Clouds placed by the satellite. The server runs with WEATHER=fixtures
// (playwright.config.js): the goes-* states carry a satellite image, nothing
// reaches NOAA or NASA. Asserts data attributes and the readout, not pixels.
// A project without WebGL2 gets the static path and stops.
import { test, expect } from "./fixtures.js";

const PIN = { y: 1, time: "2026-12-21T20:03:00Z" };

test.use({ reducedMotion: "no-preference" });

async function open(page, baseURL, state) {
  const urls = [];
  page.on("request", (r) => urls.push(r.url()));
  await page.route("**/api/weather*", (r) => r.continue({ url: `${baseURL}/api/weather?state=${state}` }));
  await page.addInitScript((f) => localStorage.setItem("terrain-freeze", f), JSON.stringify(PIN));
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  if ((await page.evaluate(() => document.documentElement.dataset.world)) !== "live") return null;
  await page.waitForFunction(
    () => {
      const v = document.querySelector("[data-hero]").dataset.worldWx;
      return !!v && v !== "loading";
    },
    null,
    { timeout: 30_000 },
  );
  expect(urls.filter((u) => /noaa|nasa|weather\.gov/i.test(new URL(u).hostname))).toEqual([]);
  return { hero: page.locator(".hero[data-hero]"), readout: page.locator("[data-world-wx-text]") };
}

test.describe("satellite clouds", () => {
  for (const [state, sky, cloud, words] of [
    ["goes-high", "satellite", /^\d+% \d+ m$/, "height estimated from cloud temperature"],
    ["goes-patchy", "satellite", /^\d+% \d+ m$/, "GOES-18 infrared"],
    ["goes-deck", "satellite", /^\d+% 2555 m$/, "base from KBDN"],
    ["goes-blind", "KBDN", /^100% 2555 m$/, "not used: low cloud reported at KBDN"],
  ]) {
    test(`${state}: cloud from ${sky} and a readout that says so @no-wk`, async ({ page, baseURL }) => {
      const w = await open(page, baseURL, state);
      if (!w) return;
      await expect(w.hero).toHaveAttribute("data-world-wx-sky", sky);
      await expect(w.hero).toHaveAttribute("data-world-wx-cloud", cloud);
      await expect(w.readout).toContainText(words);
      await expect(w.readout).toContainText("min ago");
    });
  }
});
