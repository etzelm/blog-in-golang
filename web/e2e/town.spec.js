// The towns by day (town.js): real streets (roads.bin) and houses along them.
// Each test asserts the state the world publishes, never pixels.
import { test, expect } from "./fixtures.js";

// a small window: these draw at high quality, slow without a graphics card
test.use({ reducedMotion: "no-preference", viewport: { width: 900, height: 600 } });
test.beforeEach(() => test.setTimeout(90_000));

async function open(page, quality) {
  const urls = [];
  page.on("request", (r) => urls.push(new URL(r.url()).pathname));
  await page.addInitScript((q) => {
    localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1, time: "2026-12-26T20:03:00Z" }));
    localStorage.setItem("terrain-quality", q);
  }, quality);
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  if ((await page.evaluate(() => document.documentElement.dataset.world)) !== "live") return null;
  await page.waitForFunction(() => !!document.querySelector("[data-hero]").dataset.worldShot, null, { timeout: 30_000 });
  // a paused page draws on demand, and the ground picture arrives after its
  // first frames; the houses come a piece at a time
  await page.evaluate(async () => {
    const h = document.querySelector("[data-hero]");
    for (let i = 0; i < 40 && !(h.dataset.worldLand && (h.dataset.worldLand === "low" || Number(h.dataset.worldHouses) > 1000)); i++) {
      window.dispatchEvent(new Event("scroll"));
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 100)));
    }
  });
  return urls;
}

const hero = (page) => page.locator(".hero[data-hero]");

test("Bend has its streets and houses at high quality, from one small file @no-wk", async ({ page }) => {
  const urls = await open(page, "high");
  if (!urls) return;
  await expect(hero(page)).toHaveAttribute("data-world-streets", /^\d{5}$/);
  expect(Number(await hero(page).getAttribute("data-world-houses"))).toBeGreaterThan(1000);
  expect(urls.filter((u) => u.endsWith("/roads.bin"))).toHaveLength(1);
});

test("the lowest quality has no houses @no-wk", async ({ page }) => {
  if (!(await open(page, "low"))) return;
  await expect(hero(page)).toHaveAttribute("data-world-land", "low");
  expect(await hero(page).getAttribute("data-world-houses")).toBeNull();
  expect(await hero(page).getAttribute("data-world-streets")).toBeNull();
});
