// The short opening (sunrise to now), the line of live readings and the time
// machine. What a visitor who only wants the résumé gets is checked first: the
// text and buttons are there at once and stay where they are, nothing opens by
// itself, and nothing of the recorded days is asked for before it is opened.
import AxeBuilder from "@axe-core/playwright";
import { test, expect, openPast } from "./fixtures.js";

// without a graphics card each new day takes seconds to draw
test.describe.configure({ timeout: 120_000 });

const NOON = "2026-12-21T20:03:00Z";
// this machine draws without a graphics card: tell the page that it is fast enough
const OPENING = { freeze: { animate: true, opening: true }, store: { "terrain-quality": "high", "terrain-frame-ms": "5" } };
const html = (page) => page.locator("html");
const world = (page) => page.evaluate(() => ({ ...document.documentElement.dataset }));

async function open(page, baseURL, { theme = "dark", state = "water-open", freeze = {}, store = {} } = {}) {
  // quality: the lowest draws fastest here; what is said and shown is the same
  store = { "terrain-quality": "low", ...store };
  const asked = [];
  page.on("request", (r) => asked.push(new URL(r.url()).pathname));
  await page.route("**/api/weather*", (r) => r.continue({ url: `${baseURL}/api/weather?state=${state}` }));
  await page.addInitScript(([t, f, more]) => {
    for (const k in more) localStorage.setItem(k, more[k]);
    localStorage.setItem("theme", t);
    localStorage.setItem("terrain-freeze", f);
    // the test's own evaluate() calls count as a visitor's press in Chromium
    Object.defineProperty(navigator, "userActivation", { value: { hasBeenActive: false, isActive: false }, configurable: true });
    // where the first screen's text and links stand, from the first frame on
    window.__moved = new Set();
    const at = new Map();
    const look = () => {
      for (const el of document.querySelectorAll(".hero-title, .hero-text p, .hero-text a")) {
        // the layout's place, not the entrance animation's (a transform)
        let x = 0, y = 0;
        for (let e = el; e; e = e.offsetParent) [x, y] = [x + e.offsetLeft, y + e.offsetTop];
        const now = `${x},${y}`;
        if (at.has(el) && at.get(el) !== now && document.fonts.status === "loaded" && window.__settled) window.__moved.add(`${el.className || el.tagName}: ${at.get(el)} to ${now}`);
        at.set(el, now);
      }
      requestAnimationFrame(look);
    };
    document.addEventListener("DOMContentLoaded", () => {
      document.fonts.ready.then(() => { window.__settled = true; });
      look();
    });
  }, [theme, JSON.stringify({ y: 1, time: NOON, ...freeze }), store]);
  // with "animate" the scene reads the page's own clock
  if (freeze.animate) await page.clock.setFixedTime(NOON);
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  return { live: (await world(page)).world === "live", asked };
}
const live = async (page) => {
  await expect(page.locator("[data-world-now]")).toBeVisible({ timeout: 30_000 });
};

test.describe("with motion allowed", () => {
  test.use({ reducedMotion: "no-preference" });

  test("the opening ends at the present by itself, the first screen's text never moves, and no recorded day is asked for @no-wk", async ({ page, baseURL }) => {
    const { live: on, asked } = await open(page, baseURL, OPENING);
    if (!on) return;
    await expect(html(page)).toHaveAttribute("data-world-opening", "played", { timeout: 60_000 });
    await expect(html(page)).toHaveAttribute("data-world-clock", "now");
    await live(page);
    await expect(page.locator("p[data-world-time]")).toHaveText(/^Bend 12:03 PM/, { timeout: 15_000 });
    expect(await page.evaluate(() => [...window.__moved])).toEqual([]);
    expect(await page.evaluate(() => [scrollY, document.activeElement === document.body, document.querySelectorAll("dialog[open]").length])).toEqual([0, true, 0]);
    expect(await page.locator(".world-past").isHidden()).toBe(true);
    expect(asked.filter((u) => /moments|record/.test(u))).toEqual([]);
  });

  test("the first key goes straight to the present @no-wk", async ({ page, baseURL }) => {
    const { live: on } = await open(page, baseURL, OPENING);
    if (!on) return;
    expect((await world(page)).worldOpening).toMatch(/wait|on/);
    await page.keyboard.press("Tab");
    await expect(html(page)).toHaveAttribute("data-world-opening", "cut", { timeout: 60_000 });
    await expect(page.locator("p[data-world-time]")).toHaveText(/^Bend 12:03 PM/, { timeout: 15_000 });
  });

  test("a reading shows its source and time in place, by keyboard too @no-wk", async ({ page, baseURL }) => {
    if (!(await open(page, baseURL)).live) return;
    await live(page);
    const buttons = page.locator(".now-line button");
    const n = await buttons.count();
    expect(n).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < n; i++) {
      await buttons.nth(i).focus();
      await page.keyboard.press("Enter");
      await expect(buttons.nth(i)).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator("#now-detail")).toHaveText(/\S.{15,}/);
      const box = await buttons.nth(i).boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(24);
    }
    await page.keyboard.press("Enter");
    await expect(page.locator("#now-detail")).toBeHidden();
  });

  test("the recorded days: each says its date and what is real, and one press goes back to now @no-wk", async ({ page, baseURL }) => {
    const { live: on, asked } = await open(page, baseURL);
    if (!on) return;
    await live(page);
    const y = await page.evaluate(() => scrollY);
    await openPast(page);
    // the code and the list only; a day comes when it is picked
    expect(asked.filter((u) => /moments/.test(u)).map((u) => u.split("/").pop())).toEqual(["moments.js", "index.json"]);
    for (const [day, note, clock] of [["Northern lights", /^May 1[01], 2024\. .*Kp \d\.\d of 9/, "recorded"], ["Wildfires", /^September 9, 2024\. Satellites had marked [\d,]+ hot spots/, "recorded"], ["Valley fog", /^December 20, 2026\. /, "recorded"]]) {
      await page.getByRole("radio", { name: day }).check({ force: true });
      // the card leaves the sky to the day
      await expect(page.locator(".hero-title")).toBeHidden();
      await expect(page.locator(".past-note")).toHaveText(note);
      await expect(html(page)).toHaveAttribute("data-world-clock", clock);
      await expect(page.locator("p[data-world-time]")).toHaveText(/^Bend \w+ \d+, 20\d\d, /);
    }
    await page.locator(".past-more summary").click();
    for (const a of await page.locator(".past-facts a").all()) expect(await a.getAttribute("href")).toMatch(/^https:\/\//);
    await expect(page.locator(".past-facts h3").first()).toHaveText("Recorded");
    await page.getByRole("button", { name: "Back to now" }).click();
    await expect(html(page)).toHaveAttribute("data-world-clock", "now");
    await expect(page.locator(".world-past")).toBeHidden();
    await live(page);
    await expect(page.locator(".hero-title")).toBeVisible();
    await expect(page.locator(".hero-title")).toBeInViewport();
    expect(await page.evaluate(() => scrollY)).toBe(y);
  });

  // the panel lies over a view that turns when it is dragged
  test("dragging the slider moves the hour and leaves the view where it is @no-wk", async ({ page, baseURL }) => {
    if (!(await open(page, baseURL)).live) return;
    await live(page);
    await openPast(page);
    await page.getByRole("radio", { name: "Wildfires" }).check({ force: true });
    await expect(page.locator(".past-note")).toContainText("hot spots");
    const at = () => page.evaluate(() => { const st = document.querySelector("[data-hero]").__world; return [JSON.stringify(st.orbit), document.querySelector(".past-range").value]; });
    const box = await page.locator(".past-range").boundingBox();
    const [view, hour] = await at();
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    const [after, later] = await at();
    expect(later).not.toBe(hour);
    expect(after).toBe(view);
  });

  for (const theme of ["dark", "light"]) {
    test(`the readings and the open panel have no serious or critical violations, ${theme} @no-wk`, async ({ page, baseURL }) => {
      if (!(await open(page, baseURL, { theme })).live) return;
      await live(page);
      const bad = async () => (await new AxeBuilder({ page }).include(".world-ui").analyze()).violations.filter((v) => ["serious", "critical"].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
      await page.locator(".now-line button").first().click();
      expect(await bad()).toEqual([]);
      await openPast(page);
      await page.getByRole("radio", { name: "Wildfires" }).check({ force: true });
      await expect(page.locator(".past-note")).toContainText("hot spots");
      await page.locator(".past-more summary").click();
      expect(await bad()).toEqual([]);
    });
  }
});

test("reduced motion: no opening, no time machine, the page as it was @smoke", async ({ page, baseURL }) => {
  const { live: on, asked } = await open(page, baseURL, { freeze: undefined });
  expect(await page.evaluate(() => document.documentElement.dataset.worldOpening)).not.toBe("on");
  if (!on) await expect(page.locator("[data-world-time-mode]")).toBeHidden();
  await expect(page.locator(".world-past")).toBeHidden();
  expect(asked.filter((u) => /moments|record/.test(u))).toEqual([]);
});
