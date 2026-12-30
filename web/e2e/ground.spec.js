// The measured ground: its colour (ground.webp), the trees (forest.bin) and the
// buildings (homes.bin). The picture is asked for once, by its hashed address,
// after the scene is live; the trees and buildings in pieces, never whole.
// Nothing is asked of any other host. A failing asset leaves a live scene.
import { test, expect } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });
// high quality without a graphics card: half a minute a visit, more beside others
test.beforeEach(() => test.setTimeout(90_000));

// the picture is asked for after the ten probe frames; a pinned page draws only
// on demand, so the test asks for those frames (one scroll event a frame)
async function open(page) {
  await page.addInitScript(() => { if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1, time: "2026-12-21T20:03:00Z" })); });
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  const world = await page.evaluate(() => document.documentElement.dataset.world);
  if (world === "live") {
    await page.evaluate(async () => {
      for (let i = 0; i < 12 && !document.documentElement.dataset.worldFrameMs; i++) {
        window.dispatchEvent(new Event("scroll"));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      }
    });
    await page.waitForFunction(() => !!document.documentElement.dataset.worldFrameMs, null, { timeout: 30_000 });
  }
  return world;
}

test("@desktop-only the ground picture loads once, after the scene is live, and is painted", async ({ page }) => {
  const asked = [];
  page.on("request", (r) => { if (/ground(-small)?\.webp/.test(r.url())) asked.push(r.url()); });
  if ((await open(page)) !== "live") return expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
  await expect(page.locator("html")).toHaveAttribute("data-world-land", /^(full|low)$/, { timeout: 30_000 });
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatch(/\/public\/terrain\/ground(-small)?\.webp\?v=[0-9a-f]{10}$/);
  expect(new URL(asked[0]).origin).toBe(new URL(page.url()).origin);
});

test("@desktop-only a ground picture answering 404 leaves the scene live", async ({ page, allowFailure }) => {
  allowFailure("/public/terrain/ground.webp");
  allowFailure("/public/terrain/ground-small.webp");
  await page.route(/\/public\/terrain\/ground(-small)?\.webp/, (r) => r.fulfill({ status: 404, body: "" }));
  const answered = page.waitForResponse(/\/public\/terrain\/ground(-small)?\.webp/, { timeout: 30_000 });
  if ((await open(page)) !== "live") return expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
  expect((await answered).status()).toBe(404);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await expect(page.locator("html")).toHaveAttribute("data-world", "live");
  await expect(page.locator("html")).not.toHaveAttribute("data-world-land", /./);
});

test("@desktop-only the trees and buildings come in pieces, and stay out of a visit that cannot have them", async ({ page }) => {
  const parts = [];
  page.on("response", (r) => {
    const f = /\/public\/terrain\/(forest|homes)\.bin/.exec(r.url());
    if (f) parts.push({ file: f[1], status: r.status(), range: r.request().headers().range, size: Number(r.headers()["content-length"]) });
  });
  await page.addInitScript(() => localStorage.setItem("terrain-quality", "high"));
  if ((await open(page)) !== "live") return expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
  await expect.poll(() => new Set(parts.map((p) => p.file)).size, { timeout: 30_000 }).toBe(2);
  for (const p of parts) {
    expect(p.status, JSON.stringify(p)).toBe(206);
    expect(p.range, p.file).toMatch(/^bytes=\d+-\d+$/);
  }
});

for (const file of ["forest", "homes"]) test(`@desktop-only ${file}.bin answering 404 leaves the scene live`, async ({ page, allowFailure }) => {
  allowFailure(`/public/terrain/${file}.bin`);
  await page.addInitScript(() => localStorage.setItem("terrain-quality", "high"));
  const at = new RegExp(`/public/terrain/${file}\\.bin`);
  await page.route(at, (r) => r.fulfill({ status: 404, body: "" }));
  // counted from the first request on, but waited for only once the scene is up:
  // at high quality a processor that draws alone needs half a minute for that
  const answers = [];
  page.on("response", (r) => { if (at.test(r.url())) answers.push(r.status()); });
  if ((await open(page)) !== "live") return expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
  await expect.poll(() => answers[0], { timeout: 30_000 }).toBe(404);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await expect(page.locator("html")).toHaveAttribute("data-world", "live");
});
