// Northern lights in the home page world. The server runs with
// WEATHER=fixtures, so /api/weather?state=<name> serves the storm night of
// 2024-05-10 and nothing reaches NOAA SWPC. Each test asserts the state the
// world publishes and the readout, never pixels.
import { test, expect } from "./fixtures.js";

// 11 PM in Bend on the storm night
const PIN = { y: 1, time: "2024-05-11T06:00:00Z" };

test.describe.configure({ mode: "parallel" });
test.use({ reducedMotion: "no-preference" });

// quality is pinned above the lowest tier: the glow is off there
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
  await page.waitForFunction(() => !!document.querySelector("[data-hero]").dataset.worldAurora, null, { timeout: 30_000 });
  return urls;
}

const hero = (page) => page.locator(".hero[data-hero]");
const readout = (page) => page.locator("[data-world-wx-text]");
const noSWPC = (urls) => expect(urls.filter((u) => /swpc|noaa\.gov/i.test(u))).toEqual([]);

test("a recorded storm on a clear night: the glow and its source @no-wk", async ({ page, baseURL }) => {
  const urls = await open(page, baseURL, "aurora-storm");
  if (!urls) return;
  await expect(hero(page)).toHaveAttribute("data-world-aurora", "visible");
  // textContent: a narrow screen may hide the source lines with CSS
  expect(await readout(page).textContent()).toMatch(/northern lights possible low in the north .* Kp 8\.3, 67% \(NOAA SWPC, 11:30 PM\)/);
  noSWPC(urls);
});

for (const [state, published, quality] of [
  ["aurora-cloudy", "washed", "high"],
  ["aurora-storm", "low-tier", "low"],
  ["aurora-quiet", "none", "high"],
  ["clear", "missing", "high"],
]) {
  test(`${state} at ${quality} quality: no glow (${published}) @no-wk`, async ({ page, baseURL }) => {
    const urls = await open(page, baseURL, state, quality);
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-aurora", published);
    if (published === "none" || published === "missing") expect(await readout(page).textContent()).not.toContain("northern lights");
    noSWPC(urls);
  });
}
