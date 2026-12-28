// Standing trees in front of the camera (trees.js). They are worked out on
// the graphics card from grids the page already has, so nothing extra is
// asked for. Each test asserts the state the world publishes, never pixels.
import { test, expect } from "./fixtures.js";

// a small window: these draw at high quality, slow without a graphics card
test.use({ reducedMotion: "no-preference", viewport: { width: 900, height: 600 } });
test.beforeEach(() => test.setTimeout(90_000));

async function open(page, quality) {
  const urls = [];
  page.on("request", (r) => urls.push(new URL(r.url()).pathname));
  await page.addInitScript((q) => {
    localStorage.setItem("terrain-quality", q);
  }, quality);
  // pin the education view: it looks over the forest from close by, so its
  // trees are tall enough to draw even in a small window
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    const b = document.querySelector('[data-shot="education"]').getBoundingClientRect();
    localStorage.setItem("terrain-freeze", JSON.stringify({ y: b.top + scrollY + Math.min(b.height, innerHeight) * 0.35, time: "2026-12-26T20:03:00Z" }));
  });
  await page.reload();
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  if ((await page.evaluate(() => document.documentElement.dataset.world)) !== "live") return null;
  await page.waitForFunction(() => !!document.querySelector("[data-hero]").dataset.worldShot, null, { timeout: 30_000 });
  if (quality !== "high") return urls;
  // a paused page draws on demand, and the detailed ground the trees need
  // arrives after its first frames
  await page.evaluate(async () => {
    const h = document.querySelector("[data-hero]");
    for (let i = 0; i < 40 && !(Number(h.dataset.worldTreeCells) > 0); i++) {
      window.dispatchEvent(new Event("scroll"));
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 100)));
    }
  });
  return urls;
}

const hero = (page) => page.locator(".hero[data-hero]");

test("trees stand in a view over the forest at high quality, with no request of their own @no-wk", async ({ page }) => {
  const urls = await open(page, "high");
  if (!urls) return;
  await expect(hero(page)).toHaveAttribute("data-world-tree-cells", /^[1-9]\d{3,4}$/);
  expect(urls.filter((u) => /tree/i.test(u) && !u.endsWith("/js/terrain/trees.js"))).toEqual([]);
});

test("the lowest quality has none @no-wk", async ({ page }) => {
  if (!(await open(page, "low"))) return;
  expect(await hero(page).getAttribute("data-world-tree-cells")).toBeNull();
});
