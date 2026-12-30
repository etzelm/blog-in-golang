// Live weather and quality tiers on the home page world. The server runs with
// WEATHER=fixtures (playwright.config.js), so /api/weather?state=<name> serves
// a recorded snapshot and nothing reaches NOAA. Each test rewrites the page's
// own /api/weather request to the state it wants, pins the clock to the
// instant the fixtures were recorded (terrain-freeze {"time"}), and asserts
// the data attributes and the readout the world publishes, never pixels.
// A project without WebGL2 gets the static path: it asserts that and stops.
import { test, expect, otherHour } from "./fixtures.js";

const PIN = { y: 1, time: "2026-12-21T20:03:00Z" };
const LIVE = { reducedMotion: "no-preference" };

test.describe.configure({ mode: "parallel" });

// Hosts the shared fixtures stub (never sent). NOAA and NWS are not among them.
const STUBBED_HOSTS = new Set(["files.mitchelletzel.com", "accounts.google.com", "fonts.googleapis.com", "fonts.gstatic.com"]);

function trackRequests(page) {
  const urls = [];
  page.on("request", (r) => urls.push(r.url()));
  return urls;
}

function expectNoExternalWeather(urls, baseURL) {
  expect(urls.some((u) => u.startsWith(baseURL + "/api/weather")), "the page asked for /api/weather").toBe(true);
  for (const u of urls) {
    if (!/^https?:/.test(u) || u.startsWith(baseURL)) continue;
    expect(STUBBED_HOSTS.has(new URL(u).hostname), `unexpected request leaving the origin: ${u}`).toBe(true);
  }
  expect(urls.filter((u) => /noaa|weather\.gov|nws|ncep|aws\.noaa/i.test(new URL(u).hostname))).toEqual([]);
}

async function openWeather(page, baseURL, state, freeze = PIN) {
  await page.route("**/api/weather*", (r) => r.continue({ url: `${baseURL}/api/weather?state=${state}` }));
  await page.addInitScript((f) => {
    if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", f);
  }, JSON.stringify(freeze));
  const urls = trackRequests(page);
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  const world = await page.evaluate(() => document.documentElement.dataset.world);
  if (world !== "live") {
    expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
    return null;
  }
  await page.waitForFunction(
    () => {
      const v = document.querySelector("[data-hero]").dataset.worldWx;
      return !!v && v !== "loading";
    },
    null,
    { timeout: 30_000 },
  );
  return urls;
}

const hero = (page) => page.locator(".hero[data-hero]");
const readout = (page) => page.locator("[data-world-wx-text]");

test.describe("live weather", () => {
  test.use(LIVE);

  test("clear: live, no precipitation @no-wk", async ({ page, baseURL }) => {
    const urls = await openWeather(page, baseURL, "clear");
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-wx", "fixture");
    await expect(hero(page)).not.toHaveAttribute("data-world-under");
    await expect(hero(page)).toHaveAttribute("data-world-wx-precip", "none");
    expectNoExternalWeather(urls, baseURL);
  });

  test("rain: radar precipitation, a 1955 m cloud deck and a readout that names the sources @no-wk", async ({ page, baseURL }) => {
    const urls = await openWeather(page, baseURL, "rain");
    if (!urls) return;
    const h = hero(page);
    await expect(h).toHaveAttribute("data-world-wx", "fixture");
    await expect(h).toHaveAttribute("data-world-wx-precip", "radar");
    expect(Number(await h.getAttribute("data-world-wx-echo"))).toBeGreaterThan(300);
    const cloud = await h.getAttribute("data-world-wx-cloud");
    expect(cloud.startsWith("100%"), cloud).toBe(true);
    expect(cloud).toContain("1955 m");
    // one line of readings in the page; the full readout with its sources shows
    // in explore
    await expect(page.locator("[data-world-now]")).toBeVisible();
    await expect(page.locator("[data-world-now]")).toContainText(/^Test data\d+°F, light rain/i);
    await expect(readout(page)).toBeHidden();
    // textContent: a narrow screen may hide the source line with CSS
    const text = await readout(page).textContent();
    for (const part of ['Fixture "rain"', "Light Rain", "°F", "radar"]) expect(text, text).toContain(part);
    expectNoExternalWeather(urls, baseURL);
  });

  test("overcast: a full deck at 2555 m @no-wk", async ({ page, baseURL }) => {
    const urls = await openWeather(page, baseURL, "overcast");
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-wx", "fixture");
    await expect(hero(page)).toHaveAttribute("data-world-wx-cloud", "100% 2555 m");
    expectNoExternalWeather(urls, baseURL);
    // the stops whose marker is under the clouds are seen from below them
    await expect(hero(page)).toHaveAttribute("data-world-under", /climb-0 .*climb-6/);
    const over = await page.evaluate(() => document.querySelector("[data-hero]").__world.anchors.filter((a) => a.shot.eye[2] > 2.555 - 0.19).map((a) => a.shot.name));
    expect(over).toEqual(["climb-8"]);
  });

  test("unavailable: clear sky, readout hidden, state says why @no-wk", async ({ page, baseURL }) => {
    const urls = await openWeather(page, baseURL, "unavailable");
    if (!urls) return;
    const h = hero(page);
    await expect(h).toHaveAttribute("data-world-wx", "unavailable");
    await expect(h).toHaveAttribute("data-world-wx-precip", "none");
    await expect(h).toHaveAttribute("data-world-wx-cloud", "none");
    await expect(readout(page)).toBeHidden();
    expectNoExternalWeather(urls, baseURL);
  });

  test("another hour of today keeps the sky clear and says that it has no weather @no-wk", async ({ page, baseURL }) => {
    const urls = await openWeather(page, baseURL, "rain");
    if (!urls) return;
    await expect(hero(page)).toHaveAttribute("data-world-wx", "fixture");
    await otherHour(page);
    await expect(hero(page)).toHaveAttribute("data-world-wx", "moment");
    await expect(hero(page)).toHaveAttribute("data-world-wx-precip", "none");
    await expect(readout(page)).toBeHidden();
    await expect(page.locator(".past-note")).toHaveText("Today's sky at this hour, worked out, without weather.");
    expectNoExternalWeather(urls, baseURL);
  });
});

test.describe("quality tiers", () => {
  test.use(LIVE);

  for (const [choice, tier] of [["low", "1"], ["high", "3"]]) {
    test(`the ${choice} choice sets tier ${tier} and says why @no-wk`, async ({ page }) => {
      await page.addInitScript(
        ([q, f]) => {
          localStorage.setItem("terrain-quality", q);
          if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", f);
        },
        [choice, JSON.stringify(PIN)],
      );
      await page.goto("/");
      await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
      if ((await page.evaluate(() => document.documentElement.dataset.world)) !== "live") {
        expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
        return;
      }
      await expect(hero(page)).toHaveAttribute("data-world-tier", tier);
      await expect(hero(page)).toHaveAttribute("data-world-tier-reason", `choice-${choice}`);
    });
  }
});
