// Specs for the home page world: a fixed WebGL2 terrain behind the résumé,
// with a static path (pictures) for visitors without WebGL2, with reduced
// motion or without scripts. Each test detects which path its project gets
// and asserts that path; nothing is skipped on a guess.
//
// Determinism: localStorage "terrain-freeze" = {"y": px} pins the camera to
// the shot for that document y and turns off the slow-first-frame fallback
// (software GL in the container is slower than the 12 ms budget).
import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import path from "node:path";
import { test, expect, resume, APP_DIR, noHorizontalOverflow } from "./fixtures.js";

const peaksDoc = JSON.parse(readFileSync(path.join(APP_DIR, "public", "terrain", "peaks.json"), "utf8"));
const commas = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const trimColon = (s) => s.trim().replace(/:$/, "");

// The skyline as the page lists it: summits more than 10 km west of Bend,
// south to north.
const bend = peaksDoc.peaks.find((p) => p.kind === "place");
const skyline = peaksDoc.peaks
  .filter((p) => p.kind === "summit" && p.x <= bend.x - 10000)
  .sort((a, b) => a.y - b.y);

// Every waypoint in page order: a job, then its sub entries.
const waypoints = resume.work.flatMap((w, i) => [
  { id: `job-${i}`, title: w.title, dates: w.dates },
  ...(w.subEntries || []).map((s, j) => ({ id: `job-${i}-${j}`, title: trimColon(s.title), dates: s.dates })),
]);
const N = waypoints.length;

const LIVE = { reducedMotion: "no-preference" };

// Tests of this file spread over the workers; each one opens its own page.
test.describe.configure({ mode: "parallel" });
// Set only when absent, so a test can move the pin later and reload.
const freezeAt = (page, y) =>
  page.addInitScript((v) => {
    if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", JSON.stringify({ y: v }));
  }, y);
const hasGL2 = (page) =>
  page.evaluate(() => {
    try {
      return !!document.createElement("canvas").getContext("webgl2");
    } catch (e) {
      return false;
    }
  });

// Waits until world.js has decided and returns the state it published.
async function worldState(page, timeout = 30_000) {
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout });
  return page.evaluate(() => {
    const d = document.documentElement.dataset;
    return { world: d.world, reason: d.worldReason, hero: document.querySelector("[data-hero]").dataset.world };
  });
}

function annotate(testInfo, state) {
  const line = `world-path: ${testInfo.project.name} ${state.world} ${state.reason}`;
  testInfo.annotations.push({ type: "world-path", description: line });
  console.log(line);
}

// The live world is expected where the browser has WebGL2 on a rasteriser the
// product accepts. Projects with metadata.softwareGL (WebKit: Mesa's software
// rasteriser behind a masked renderer name) get the stills, as their visitors do.
const expectsLive = async (page, testInfo) => (await hasGL2(page)) && !testInfo.project.metadata?.softwareGL;

// Opens / with the camera frozen and the world live where expected. Returns the
// state; gl2 is true when the live path is expected.
async function openLive(page, testInfo, y = 1) {
  await freezeAt(page, y);
  await page.goto("/");
  const gl2 = await expectsLive(page, testInfo);
  const state = await worldState(page);
  annotate(testInfo, state);
  expect(state.world, `${testInfo.project.name}: live expected ${gl2} reason ${state.reason}`).toBe(gl2 ? "live" : "static");
  return { ...state, gl2 };
}

const STATIC_REASONS = /^(no-webgl2|no-webgl|webgl1-missing-extensions)$/;

// ---------- a. first paint, before the module runs ----------
async function expectHeroPainted(page) {
  const hero = page.locator(".hero[data-hero]");
  await expect(hero.locator("h1#hero-name")).toHaveText(resume.basics.name);
  await expect(hero.locator("h1#hero-name")).toBeVisible();
  await expect(hero.locator(".hero-role")).toHaveText(resume.basics.label);
  await expect(hero.locator(".hero-role")).toBeVisible();
  await expect(hero.locator(".hero-summary")).toHaveText(resume.summary);
  await expect(hero.locator(".hero-summary")).toBeVisible();
  const actions = hero.locator(".cta-row a");
  await expect(actions).toHaveCount(4);
  for (let i = 0; i < 4; i++) await expect(actions.nth(i)).toBeVisible();
  const still = hero.locator(".still");
  await expect(still).toBeVisible();
  const box = await still.boundingBox();
  expect(box.width).toBeGreaterThan(100);
  expect(box.height).toBeGreaterThan(100);
  const img = still.locator("img");
  await expect.poll(() => img.evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
  expect(await img.getAttribute("fetchpriority")).toBe("high");
}

test.describe("first paint", () => {
  test.use(LIVE);

  test("the hero still and every hero string paint before world.js runs @no-wk", async ({ page }) => {
    let served = 0;
    await page.route("**/public/js/terrain/world.js*", (route) => {
      served++;
      return route.fulfill({ status: 200, contentType: "application/javascript", body: "globalThis.startScene = () => null;" });
    });
    await page.goto("/");
    await expectHeroPainted(page);
    await expect.poll(() => served, { timeout: 10_000 }).toBe(1);
    // the stub decided nothing: the page stays in its first-paint state
    expect(await page.evaluate(() => document.documentElement.dataset.world)).toBeUndefined();
    await expectHeroPainted(page);
  });

  test.describe("JavaScript disabled", () => {
    test.use({ javaScriptEnabled: false });

    test("every section's text is present and the vistas show stills @no-wk", async ({ page }) => {
      await page.goto("/");
      await expectHeroPainted(page);
      const text = (await page.locator("main").evaluate((m) => m.textContent)).replace(/\s+/g, " ");
      const want = [resume.basics.name, resume.basics.label, resume.summary, "What a journey it's been", resume.featured.title];
      for (const it of resume.featured.items) want.push(it.title, it.detail);
      for (const e of resume.education) want.push(e.degree, e.school, e.attendedShort);
      for (const w of resume.work) want.push(w.title, w.dates, ...(w.company ? [w.company] : []), ...(w.bullets || []));
      for (const s of resume.skills) want.push(s.category);
      for (const t of want) expect(text, t).toContain(t);
      for (const id of ["featured", "education", "about", "experience", "skills", "writing"]) await expect(page.locator(`#${id} h2`)).toBeVisible();
      const vistas = page.locator(".vista");
      await expect(vistas).toHaveCount(6);
      for (let i = 0; i < 6; i++) await expect(vistas.nth(i).locator(".still")).toBeVisible();
      await expect(page.locator(".world-ui button").first()).toBeHidden();
    });
  });
});

// The first thing on the screen shows the light the live scene comes up with,
// in both themes, on a first visit and a reload, and however old the copy of the
// page is: the clock is the visitor's, the page is the same one every time.
test.describe("the opening picture shows Bend as it is now", () => {
  const INK = { light: "rgb(12, 14, 18)", dark: "rgb(243, 245, 249)" };
  for (const theme of ["dark", "light"]) {
    for (const [when, time, by] of [["9:25 in the morning", "2026-12-30T17:25:57Z", "light"], ["ten in the evening", "2026-12-31T06:00:00Z", "dark"]]) {
      test(`${theme} theme, ${when}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: theme });
        await page.addInitScript((now) => { Date.now = () => now; }, Date.parse(time));
        const asked = [];
        page.on("request", (r) => { const m = r.url().match(/\/stills\/(hero-[^?]+)/); if (m) asked.push(m[1]); });
        for (const visit of ["first", "reload"]) {
          asked.length = 0;
          if (visit === "first") await page.goto("/");
          else await page.reload();
          expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
          await expect.poll(() => page.locator(".hero .still img").evaluate((i) => i.complete && i.currentSrc)).toContain(`-${by}.avif`);
          // the other one is never asked for, so nothing swaps
          expect(asked.filter((f) => !f.endsWith(`-${by}.avif`)), visit).toEqual([]);
          expect(asked.length, visit).toBeLessThanOrEqual(1);
          // a phone's picture has the deeper blue of a higher sky behind the name
          const phone = page.viewportSize().width <= 760;
          await expect(page.locator(".hero-title")).toHaveCSS("color", INK[phone ? "dark" : by]);
          if (phone && by === "light") await expect(page.locator(".hero .still")).toHaveCSS("background-color", "rgb(84, 116, 162)");
        }
        // paper is white at any hour
        await page.emulateMedia({ media: "print", colorScheme: theme });
        await expect(page.locator(".hero-title")).toHaveCSS("color", "rgb(0, 0, 0)");
      });
    }
  }
});

// The hero card lets the sky shine through. A card of the other shade than the
// sky (white at night, black by day) must stay its own shade under its text.
test.describe("the hero card reads on every sky", () => {
  for (const theme of ["dark", "light"]) {
    for (const [when, time] of [["by day", "2026-12-30T20:00:00Z"], ["at night", "2026-12-31T06:00:00Z"]]) {
      test(`${theme} theme, ${when}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: theme });
        await page.addInitScript((now) => { Date.now = () => now; }, Date.parse(time));
        await page.goto("/");
        const ratio = await page.evaluate((night) => {
          const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
          const paint = (...colors) => { for (const v of colors) { c.fillStyle = v; c.fillRect(0, 0, 1, 1); } return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); };
          const lum = (rgb) => { const [r, g, b] = rgb.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
          const card = getComputedStyle(document.querySelector(".hero-text")).backgroundColor;
          const text = getComputedStyle(document.querySelector(".hero-summary")).color;
          const a = lum(paint(night ? "#08080b" : "#9fc0e0", card)), b = lum(paint(text));
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        }, when === "at night");
        expect(ratio).toBeGreaterThan(6.5);
        // the menu bar is the same shade over the sky as over a card of the page
        const bar = await page.evaluate((night) => {
          const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
          const over = (under) => { for (const v of [under, getComputedStyle(document.querySelector(".site-header")).backgroundColor]) { c.fillStyle = v; c.fillRect(0, 0, 1, 1); } return c.getImageData(0, 0, 1, 1).data[1]; };
          return Math.abs(over(night ? "#08080b" : "#9fc0e0") - over(getComputedStyle(document.body).backgroundColor));
        }, when === "at night");
        expect(bar).toBeLessThan(when === "at night" === (theme === "dark") ? 60 : 16);
      });
    }
  }
});

// Reduced motion: every gap has a still picture. Where the hero's meets the first
// gap's, and at every other end, the picture has faded into the page.
// a night picture on the white page faded into a thick band of grey smoke
test("a still picture unlike the page around it has clean edges and a gap to the next @no-wk", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-09T08:43:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.world)).toBe("static");
  const look = () => page.evaluate(() => {
    const s = [...document.querySelectorAll(".hero .still, .vista .still")], b = s.map((e) => e.getBoundingClientRect());
    return { still: document.documentElement.dataset.still, tall: b.every((r) => r.height > 100), masks: s.map((e) => getComputedStyle(e).maskImage), gap: b[1].top - b[0].bottom };
  });
  // the pictures are laid out a moment after the page says that it is still
  await expect.poll(async () => (await look()).gap).toBeGreaterThanOrEqual(8);
  const d = await look();
  expect(d.still).toBe("dark");
  expect(d.tall).toBe(true);
  expect(d.masks).toEqual(Array(7).fill("none"));
});

// black on deep blue read badly, and turned to white and back as the scene came up
test("on a phone the name is light on the still's deep blue sky @no-wk", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-09T20:43:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.goto("/");
  const color = () => page.evaluate(() => getComputedStyle(document.querySelector(".hero-title")).color);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(color).toBe("rgb(243, 245, 249)");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(color).toBe("rgb(12, 14, 18)");
});

// the pinned chart took the place of the job's name on a low screen, and the
// search button of a phone alone among its neighbours stood on a white square
test("low screens and phones keep the top of the page clear @no-wk", async ({ page }) => {
  await page.goto("/");
  const css = (q, k) => page.evaluate(([s, p]) => getComputedStyle(document.querySelector(s))[p], [q, k]);
  await page.setViewportSize({ width: 1280, height: 665 });
  expect(await css(".route-strip", "position")).toBe("relative");
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(await css(".route-strip", "position")).toBe("sticky");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.mouse.move(5, 500);
  await expect.poll(() => css(".search-btn", "backgroundColor")).toBe("rgba(0, 0, 0, 0)");
});

test("the still pictures end softly, not in a line across the page @no-wk", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-09T20:43:00Z"));
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.world)).toBe("static");
  const masks = await page.evaluate(() => [...document.querySelectorAll(".hero .still, .vista .still")].map((e) => getComputedStyle(e).maskImage));
  expect(masks).toHaveLength(7);
  // on a wide page the hero's picture is the backdrop of the whole page (below): it has no end to fade
  if (page.viewportSize().width > 760) expect(masks[0]).toBe("none");
  else expect(masks[0]).toMatch(/^linear-gradient\(rgb\(0, 0, 0\) \d+%, (transparent|rgba\(0, 0, 0, 0\))\)$/);
  for (const m of masks.slice(1)) expect(m).toMatch(/^linear-gradient\((transparent|rgba\(0, 0, 0, 0\)), .*(transparent|rgba\(0, 0, 0, 0\))\)$/);
});

// beside the panels the scene shows through; with motion off that side was a bare
// page for screens on end. The hero's picture, already loaded, stays behind it all.
test("with motion off the picture stays behind the whole page, beside the panels @no-wk", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.world)).toBe("static");
  const still = page.locator(".hero .still");
  await expect.poll(() => still.locator("img").evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
  // the middle of the work history, far from the hero and from any gap
  await page.locator("#experience").evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + scrollY + el.offsetHeight / 2 - innerHeight / 2));
  const look = () => page.evaluate(() => {
    const s = document.querySelector(".hero .still img"), r = s.getBoundingClientRect(), sec = document.querySelector("#experience").getBoundingClientRect();
    return { pos: getComputedStyle(s).position, top: r.top, left: r.left, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, panelRight: sec.right, onScreen: sec.top < 0 && sec.bottom > innerHeight };
  });
  const d = await look();
  expect(d.onScreen).toBe(true);
  expect(d.pos).toBe("fixed");
  expect([d.top, d.left, d.w, d.h]).toEqual([0, 0, d.vw, d.vh]);
  // the panels are a column on the left: a good strip of the screen lies right of them
  expect(d.vw - d.panelRight).toBeGreaterThan(400);
  // on a phone the panels take the width, and the picture stays in the hero (not pinned)
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await look()).pos).toBe("static");
});

// ---------- the path of this project ----------
test.describe("world path", () => {
  test.use(LIVE);

  test("WebGL2 gives the live world, nothing else does @smoke", async ({ page }, testInfo) => {
    const s = await openLive(page, testInfo, 0);
    if (s.gl2) {
      expect(s.reason).toBe("webgl2");
      // b. the canvas covers the viewport, the hero still steps aside
      await expect(page.locator("[data-hero]")).toHaveAttribute("data-world", "live");
      const m = await page.evaluate(() => {
        const c = document.querySelector(".world-canvas");
        const r = c.getBoundingClientRect();
        return {
          pos: getComputedStyle(document.querySelector(".world")).position,
          r: [r.left, r.top, r.width, r.height],
          iw: innerWidth,
          ih: innerHeight,
          cw: c.width,
          ch: c.height,
          opacity: getComputedStyle(c).opacity,
        };
      });
      expect(m.pos).toBe("fixed");
      expect(m.r[0]).toBeCloseTo(0, 0);
      expect(m.r[1]).toBeCloseTo(0, 0);
      expect(Math.abs(m.r[2] - m.iw)).toBeLessThanOrEqual(1);
      expect(Math.abs(m.r[3] - m.ih)).toBeLessThanOrEqual(1);
      expect(m.cw).toBeGreaterThanOrEqual(m.iw);
      expect(m.ch).toBeGreaterThanOrEqual(m.ih);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector(".world-canvas")).opacity)).toBe("1");
      await expect(page.locator(".hero .still")).toBeHidden();
      await expect(page.locator(".vista .still").first()).toBeHidden();
      // the scene covers the stills further down: a wide screen gets the hero's only
      // (a scene live after eight seconds, on a busy machine, comes after the nearest one was let go)
      if (m.iw > 760 && await page.evaluate(() => !document.querySelector(".vista[data-near]"))) {
        const stills = await page.evaluate(() => performance.getEntriesByType("resource").map((r) => r.name).filter((n) => n.includes("/terrain/stills/")));
        expect(stills.filter((n) => !n.includes("/hero-")), stills.join("\n")).toEqual([]);
      }
      await expect(page.locator("button[data-explore]")).toBeVisible();
    } else {
      expect(s.reason).toMatch(testInfo.project.metadata?.softwareGL ? /^software-gl$/ : STATIC_REASONS);
      await expect(page.locator("[data-hero]")).toHaveAttribute("data-world", "static");
      await expect(page.locator(".world-canvas")).toHaveCount(0);
      await expect(page.locator(".hero .still")).toBeVisible();
    }
  });

  // The still leaves only once the scene behind it is whole: for half a second
  // around the handover every frame is covered by the one or the other, never by
  // the bare page (white in the light theme, black in the dark one).
  for (const theme of ["dark", "light"]) {
    test(`the scene takes over from the still without the bare page showing, ${theme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript(() => {
        window.__handover = [];
        const look = () => {
          const live = document.documentElement.dataset.world === "live";
          const canvas = document.querySelector(".world-canvas");
          const still = document.querySelector(".hero .still");
          if (live && canvas && still) {
            const c = Number(getComputedStyle(canvas).opacity);
            const cs = getComputedStyle(still);
            const s = cs.display === "none" ? 0 : Number(cs.opacity);
            window.__handover.push({ t: performance.now(), scene: c, still: s, bare: (1 - c) * (1 - s) });
          }
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      const s = await openLive(page, testInfo, 0);
      if (!s.gl2) return;
      await expect(page.locator(".hero .still")).toBeHidden();
      const seen = await page.evaluate(() => window.__handover);
      expect(seen.length).toBeGreaterThan(0);
      expect(Math.max(...seen.map((f) => f.bare)), JSON.stringify(seen.slice(0, 5))).toBeLessThan(0.01);
    });
  }

  // The browser as a visitor has it: no renderer shim, no freeze. WebKit draws
  // WebGL on Mesa's software rasteriser here and calls it "Apple GPU", so only
  // the first-frame probe can catch it. How fast that rasteriser is depends on
  // the host, so the slow-frame path is driven by a forced frame time
  // (terrain-frame-ms) and the real run is checked against its own measurement.
  const SLOW_MS = 200;
  const stillsShown = async (page) => {
    await expect(page.locator(".world-canvas")).toHaveCount(0);
    await expect(page.locator(".hero .still")).toBeVisible();
  };
  const forceFrameMs = (page, ms, freeze) =>
    page.addInitScript(([v, f]) => {
      localStorage.setItem("terrain-frame-ms", v);
      if (f) localStorage.setItem("terrain-freeze", f);
    }, [String(ms), freeze ? JSON.stringify(freeze) : ""]);
  const settled = (page) =>
    page.waitForFunction(() => {
      const d = document.documentElement.dataset;
      return d.world === "static" || ["probe", "probe-tight"].includes(d.worldTierReason);
    }, null, { timeout: 30_000 });

  test.describe("software GL behind a masked renderer name", () => {
    test.use({ glShim: false });

    test("falls back to the stills by frame time @smoke", async ({ page }, testInfo) => {
      test.skip(!testInfo.project.metadata?.softwareGL, "only projects that render WebGL in software");
      await forceFrameMs(page, SLOW_MS);
      await page.goto("/");
      const lowest = await page.evaluate(async () => {
        const { FLOOR, budgetMs } = await import("/public/js/terrain/tiers.js");
        return FLOOR * budgetMs(1, matchMedia("(pointer: coarse)").matches);
      });
      expect(SLOW_MS, "the forced frame is over the lowest live tier's limit").toBeGreaterThan(lowest);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.world), { timeout: 30_000, message: "world settles on the stills" })
        .toBe("static");
      const s = await worldState(page);
      annotate(testInfo, s);
      expect(s).toEqual({ world: "static", reason: "slow-first-frame", hero: "static" });
      expect(await page.evaluate(() => document.documentElement.dataset.worldFrameMs)).toBe(SLOW_MS.toFixed(2));
      await stillsShown(page);
    });

    test("settles where its measured frame time puts it @smoke", async ({ page }, testInfo) => {
      test.skip(!testInfo.project.metadata?.softwareGL, "only projects that render WebGL in software");
      await page.goto("/");
      await settled(page);
      // read the verdict at once (the rolling monitor may move the tier later)
      // and work out what the round 4 tier table says for the measured time
      const v = await page.evaluate(async () => {
        const d = { ...document.documentElement.dataset };
        const { HEADROOM, FLOOR, budgetMs } = await import("/public/js/terrain/tiers.js");
        const { HARD_FRAME_MS } = await import("/public/js/terrain/caps.js");
        const coarse = matchMedia("(pointer: coarse)").matches;
        let expected;
        if (d.worldTierPredict) {
          const p = JSON.parse(d.worldTierPredict);
          const fits = (t, k) => p[t] <= k * budgetMs(t, coarse);
          expected = [3, 2, 1].find((t) => fits(t, HEADROOM)) ?? (fits(1, FLOOR) ? 1 : 0);
        } else {
          // no median: one frame over HARD_FRAME_MS ended the probe
          expected = Number(d.worldFrameMs) > HARD_FRAME_MS ? 0 : -1;
        }
        return { world: d.world, reason: d.worldReason, tier: d.worldTier, tierReason: d.worldTierReason, frameMs: d.worldFrameMs, predict: d.worldTierPredict || "", expected };
      });
      const line = `frame-time: ${testInfo.project.name} ${v.frameMs} ms predict ${v.predict || "-"} -> expected ${v.expected ? "T" + v.expected : "stills"}, got ${v.world} ${v.world === "live" ? "T" + v.tier : v.reason}`;
      testInfo.annotations.push({ type: "frame-time", description: line });
      console.log(line);
      expect(v.frameMs, "the probe recorded its frame time").toMatch(/^\d+\.\d\d$/);
      expect(v.expected, "the measured time maps to a verdict").toBeGreaterThanOrEqual(0);
      if (v.expected === 0) {
        expect(v).toMatchObject({ world: "static", reason: "slow-first-frame" });
        await stillsShown(page);
      } else {
        // the still stays until the first weather is there, two seconds at most
        expect(v.tier).toBe(String(v.expected));
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.world)).toBe("live");
      }
    });
  });

  // #1079: specs set terrain-freeze, which turns the probe off. On software-GL
  // projects the harness hides it, so a frame over the lowest tier's limit
  // still ends on the stills instead of drawing the scene on the CPU forever.
  test.describe("software GL with the e2e freeze set (#1079 guard)", () => {
    test.use({ glShim: "freeze" });

    test("still ends on the stills when the frames are too slow @smoke", async ({ page }, testInfo) => {
      test.skip(!testInfo.project.metadata?.softwareGL, "only projects that render WebGL in software");
      await forceFrameMs(page, SLOW_MS, { y: 1 });
      await page.goto("/");
      expect(await page.evaluate(() => Object.keys(localStorage)), "the spec did set the freeze").toContain("terrain-freeze");
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.world), { timeout: 30_000, message: "world settles on the stills" })
        .toBe("static");
      const s = await worldState(page);
      annotate(testInfo, s);
      expect(s).toEqual({ world: "static", reason: "slow-first-frame", hero: "static" });
      await stillsShown(page);
    });
  });
});

// ---------- c to f. one live session ----------
// One page load (frozen on the hero) carries the checks that only need the live
// world: waypoints, peak labels, terrain requests and explore mode. The full
// set runs on the Chromium projects (WebGL2); mobile-webkit keeps the live
// path and explore in and out.
const FULL_PROJECTS = ["chromium-desktop", "mobile-chromium"];
const isFull = (testInfo) => FULL_PROJECTS.includes(testInfo.project.name);

test.describe("live world", () => {
  test.use(LIVE);
  test.setTimeout(90_000);

  test("waypoints, peak labels, terrain requests and explore mode", async ({ page }, testInfo) => {
    const full = isFull(testInfo);
    const got = [];
    page.on("response", (res) => {
      if (/\/public\/js\/terrain\/|\/public\/terrain\/(terrain-|peaks\.json)/.test(res.url())) got.push({ url: res.url(), status: res.status() });
    });
    // the lowest quality has the same labels and controls and draws faster
    await page.addInitScript(() => localStorage.setItem("terrain-quality", "low"));
    const s = await openLive(page, testInfo);
    const btn = page.locator("button[data-explore]");

    if (full) {
      await test.step("one waypoint per job and sub entry, linked and labelled", async () => {
        const items = await page.evaluate(() =>
          [...document.querySelectorAll("[data-waypoint]")].map((e) => ({ id: e.id, tag: e.tagName })),
        );
        expect(items.map((i) => i.id)).toEqual(waypoints.map((w) => w.id));
        expect(items.every((i) => i.tag === "LI")).toBe(true);
        await expect(page.locator(".tl-item[data-waypoint]")).toHaveCount(resume.work.length);
        await expect(page.locator("[data-map-wp]")).toHaveCount(N);
        if (!s.gl2) {
          await expect(page.locator("li.wp")).toHaveCount(0);
          await expect(page.locator("[data-map-wp]").first()).toBeHidden();
          return;
        }
        await expect(page.locator("li.wp")).toHaveCount(N);
        const marks = await page.evaluate(() =>
          [...document.querySelectorAll("li.wp")].map((li) => {
            const a = li.querySelector("a");
            const id = a.getAttribute("href").slice(1);
            return { href: a.getAttribute("href"), exists: !!document.getElementById(id), label: li.querySelector(".wp-label").textContent, spill: li.querySelector(".wp-label").scrollWidth - li.querySelector(".wp-label").clientWidth };
          }),
        );
        marks.forEach((m, p) => {
          expect(m.href, `marker ${p}`).toBe("#" + waypoints[p].id);
          expect(m.exists, m.href).toBe(true);
          expect(m.label, m.href).toContain(waypoints[p].title);
          expect(m.label, m.href).toContain(waypoints[p].dates);
          expect(m.spill, `${m.label}: inside its box`).toBeLessThanOrEqual(0);
        });
        await expect(page.locator("svg[data-route-profile] g[data-mark]")).toHaveCount(N);
        // its dots are round and its years as wide as they are meant to be, on any screen
        const [sx, sy] = await page.locator("svg[data-route-profile] g[data-mark]").first().evaluate((g) => { const m = g.getScreenCTM(); return [m.a, m.d]; });
        expect(sx / sy).toBeCloseTo(1, 1);
        // every year stays inside the chart's own box
        const over = await page.locator(".route-strip").evaluate((f) => { const b = f.getBoundingClientRect(); return Math.max(...[...f.querySelectorAll("text")].map((t) => b.top - t.getBoundingClientRect().top)); });
        expect(over).toBeLessThanOrEqual(0);
        // a timeline: dots go up the route in order, each job's start year
        // once, the last end year at the summit, and no two years shown overlap
        const xs = await page.locator("svg[data-route-profile] g[data-mark]").evaluateAll((gs) => gs.map((g) => [Number(g.dataset.mark), g.getBoundingClientRect().x]).sort((a, b) => a[0] - b[0]).map((m) => m[1]));
        xs.slice(1).forEach((x, i) => expect(x, `dot ${i + 1}`).toBeGreaterThanOrEqual(xs[i] - 0.5));
        const years = await page.locator(".route-strip text[data-year]").evaluateAll((ts) => ts.map((t) => ({ text: t.textContent, on: t.getAttribute("visibility") !== "hidden", left: t.getBoundingClientRect().left, right: t.getBoundingClientRect().right })));
        const ends = resume.work.map((w) => w.dates.match(/\d{4}/g));
        expect(years.map((y) => y.text)).toEqual([...ends.map((d) => d[0]).sort(), String(Math.max(...ends.map((d) => Number(d[d.length - 1]))))]);
        const shown = years.filter((y) => y.on);
        expect(shown[shown.length - 1]).toBe(years[years.length - 1]);
        shown.slice(1).forEach((y, i) => expect(y.left, `${shown[i].text} then ${y.text}`).toBeGreaterThan(shown[i].right));
      });

      await test.step("the six peaks match peaks.json and show in the hero shot", async () => {
        expect(skyline).toHaveLength(6);
        const peaks = page.locator(".world ul.world-peaks li.peak");
        await expect(peaks).toHaveCount(6);
        await expect(peaks.locator(".peak-name")).toHaveText(skyline.map((p) => p.name));
        await expect(peaks.locator(".peak-elev")).toHaveText(skyline.map((p) => `${commas(p.elevFt)} ft`));
        await expect(peaks.locator("button.peak-btn")).toHaveCount(6);
        expect(await peaks.evaluateAll((els) => els.map((e) => e.dataset.peak))).toEqual(skyline.map((p) => p.id));
        if (!s.gl2) {
          await expect(peaks.first()).toBeHidden();
          return;
        }
        await expect(page.locator("[data-hero]")).toHaveAttribute("data-world-shot", "hero");
        const on = () => page.locator(".world .peak.is-on").count();
        const min = page.viewportSize().width >= 1000 ? 4 : 1;
        await expect.poll(on, { message: "hero shot labels" }).toBeGreaterThanOrEqual(min);
        await expect(page.locator(".world .peak.is-on .peak-label").first()).toBeVisible();
      });

      await test.step("terrain assets are same-origin 200 and sized for the screen", async () => {
        const origin = new URL(page.url()).origin;
        if (s.gl2) {
          // frozen frames draw only on events: nudge the page until the probe
          // frames are done and the core grid is requested
          let k = 0;
          await expect
            .poll(
              async () => {
                await page.evaluate((v) => scrollBy(0, v % 2 ? 1 : -1), k++);
                return got.some((g) => /terrain-core/.test(g.url));
              },
              { timeout: 15_000, message: "the core grid is requested" },
            )
            .toBe(true);
        }
        for (const g of got) {
          expect(g.url.startsWith(origin + "/"), g.url).toBe(true);
          expect(g.status, g.url).toBe(200);
        }
        const files = got.map((g) => new URL(g.url).pathname.split("/").pop());
        expect(files, "the module is requested with its content hash").toContain("world.js");
        expect(got.find((g) => g.url.includes("world.js")).url).toMatch(/world\.js\?v=[0-9a-f]{10}$/);
        if (!s.gl2) {
          expect(files.filter((f) => f.endsWith(".bin"))).toEqual([]);
          return;
        }
        const bins = files.filter((f) => f.endsWith(".bin")).sort();
        expect(bins, "the small maps of the lowest quality").toEqual(["terrain-core-small.bin", "terrain-wide-small.bin"]);
        expect(files).toContain("peaks.json");
      });
    }

    if (!s.gl2) {
      await expect(btn).toBeHidden();
      await expect(page.locator("[data-world-hud]")).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.dataset.explore)).toBeUndefined();
      return;
    }

    if (full) {
      await test.step("explore by keyboard: Enter, arrows move the camera, Escape returns focus", async () => {
        let focused = false;
        for (let i = 0; i < 60 && !focused; i++) {
          await page.keyboard.press("Tab");
          focused = await page.evaluate(() => document.activeElement?.hasAttribute("data-explore") ?? false);
        }
        expect(focused, "Tab reaches the explore button").toBe(true);
        await page.keyboard.press("Enter");
        await expect(page.locator("html")).toHaveAttribute("data-explore", "1");
        await expect(btn).toHaveAttribute("aria-pressed", "true");
        const hud = () => page.evaluate(() => document.querySelector("[data-world-hud]").textContent);
        const shot = () => page.evaluate(() => document.querySelector("[data-hero]").dataset.worldShot);
        const shot0 = await shot();
        await expect.poll(hud).toMatch(/heading \d{3}°/);
        const before = await hud();
        await page.keyboard.press("ArrowRight");
        await expect.poll(hud, { message: "ArrowRight turns the view" }).not.toBe(before);
        const turned = await hud();
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("ArrowLeft");
        await expect.poll(hud, { message: "ArrowLeft turns it back past the start" }).not.toBe(turned);
        expect(await shot()).toBe(shot0);
        await page.keyboard.press("Escape");
        await expect(page.locator("html")).toHaveAttribute("data-explore", "0");
        await expect(btn).toHaveAttribute("aria-pressed", "false");
        expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-explore"))).toBe(true);
      });
    }

    await test.step("explore by pointer: on, panels step aside, off", async () => {
      await expect(btn).toHaveText("Explore the terrain");
      await expect(btn).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator("[data-world-reset]")).toBeHidden();
      await btn.click();
      await expect(page.locator("html")).toHaveAttribute("data-explore", "1");
      await expect(page.locator("[data-hero]")).toHaveAttribute("data-explore", "1");
      await expect(btn).toHaveAttribute("aria-pressed", "true");
      await expect(btn).toHaveText("Back to the résumé");
      await expect(page.locator("[data-world-reset]")).toBeVisible();
      await expect(page.locator(".hero")).toBeHidden();
      await expect(page.locator("#featured")).toBeHidden();
      await expect(page.locator("#education")).toBeHidden();
      await expect(page.locator("#experience")).toBeHidden();
      await expect(btn).toBeVisible();
      await expect(page.locator(".peak-btn").first()).toHaveAttribute("tabindex", "0");
      await btn.click();
      await expect(page.locator("html")).toHaveAttribute("data-explore", "0");
      await expect(btn).toHaveAttribute("aria-pressed", "false");
      await expect(btn).toHaveText("Explore the terrain");
      await expect(page.locator(".hero")).toBeVisible();
      await expect(page.locator(".peak-btn").first()).toHaveAttribute("tabindex", "-1");
    });

    if (full) {
      await test.step("Show on map enters explore mode at that job's climb shot", async () => {
        // the first job (newest, climb-(N-1)) and the first sub entry of its job list
        const subIdx = waypoints.findIndex((w) => /^job-\d+-0$/.test(w.id));
        for (const p of [0, subIdx]) {
          const id = waypoints[p].id;
          const wp = page.locator(`#${id} [data-map-wp]`).first();
          await wp.scrollIntoViewIfNeeded();
          await expect(wp).toBeVisible();
          await wp.click();
          await expect(page.locator("html")).toHaveAttribute("data-explore", "1");
          await expect.poll(() => page.evaluate(() => document.querySelector("[data-hero]").dataset.worldShot), { message: id }).toBe(`climb-${N - 1 - p}`);
          await page.keyboard.press("Escape");
          await expect(page.locator("html")).toHaveAttribute("data-explore", "0");
        }
      });
    }
  });

  test("the maps fit the screen and the computer, with the ground around Bend @no-wk", async ({ page }, testInfo) => {
    const bins = new Set();
    page.on("response", (res) => { const m = /\/public\/terrain\/(terrain-[\w-]+\.bin)/.exec(res.url()); if (m) bins.add(m[1]); });
    if (!(await openLive(page, testInfo)).gl2) return expect([...bins]).toEqual([]);
    // phones, and computers with 4 cores or 4 GB or less (tiers.js), start with the small maps
    const small = await page.evaluate(() => matchMedia("(pointer: coarse)").matches || innerWidth < 760 || navigator.hardwareConcurrency <= 4 || navigator.deviceMemory <= 4);
    // frozen frames draw only on events: nudge the page until the probe frames are done
    let k = 0;
    await expect
      .poll(async () => { await page.evaluate((v) => scrollBy(0, v % 2 ? 1 : -1), k++); return [...bins].sort(); }, { timeout: 30_000 })
      .toEqual(small ? ["terrain-core-small.bin", "terrain-wide-small.bin"] : ["terrain-core.bin", "terrain-town.bin", "terrain-wide.bin"]);
  });
});

// ---------- section to shot ----------
// [section name, world shot]. Chromium checks them all, mobile-webkit two.
const SHOTS = [
  ["hero", "hero"],
  ["featured", "summit-light"],
  ["education", "foothills"],
  ["about", "deschutes"],
  ["the first job", `climb-${N - 1}`],
  ["the last job", "climb-0"],
  ["skills", "high-vista"],
  ["writing", "dusk-east"],
];
const WK_SHOTS = ["featured", "the first job"];

// The document y where the camera should switch to each section's shot. The
// live page is taller than the static one (the route strip shows), so it is
// measured on the live page.
const sectionYs = (page) =>
  page.evaluate(() => {
    const vh = innerHeight;
    const at = (el) => {
      const r = el.getBoundingClientRect();
      return Math.round(r.top + scrollY + 0.35 * Math.min(r.height, vh) + 1);
    };
    const wps = [...document.querySelectorAll("[data-waypoint]")];
    return {
      hero: 1,
      featured: at(document.querySelector("#featured")),
      education: at(document.querySelector("#education")),
      about: at(document.querySelector("#about")),
      "the first job": at(wps[0]),
      "the last job": at(wps[wps.length - 1]),
      skills: at(document.querySelector("#skills")),
      writing: at(document.querySelector("#writing")),
    };
  });

test.describe("section to shot", () => {
  test.use(LIVE);
  test.setTimeout(120_000);

  test("every section frames its shot", async ({ page }, testInfo) => {
    await freezeAt(page, 1);
    await page.goto("/");
    const first = await worldState(page);
    annotate(testInfo, first);
    await page.evaluate(() => document.fonts.ready);
    if (first.world === "static") {
      // static path: no camera, but every section still names its shot
      expect(await page.evaluate(() => document.querySelector("[data-hero]").dataset.worldShot)).toBeUndefined();
      const names = await page.evaluate(() => [...document.querySelectorAll("[data-shot]")].map((e) => e.dataset.shot));
      expect(names).toEqual(["hero", "featured", "education", "about", "skills", "writing"]);
      return;
    }
    const ys = await sectionYs(page);
    const want = isFull(testInfo) ? SHOTS : SHOTS.filter(([name]) => WK_SHOTS.includes(name));
    const shotOf = () => page.evaluate(() => document.querySelector("[data-hero]").dataset.worldShot);
    for (const [name, shot] of want) {
      const y = ys[name];
      if (y !== 1) {
        // the world reads its pin once at start: move it and reload
        await page.evaluate((v) => localStorage.setItem("terrain-freeze", JSON.stringify({ y: v })), y);
        await page.reload();
        expect((await worldState(page)).world).toBe("live");
      }
      await expect.poll(shotOf, { message: `${name} at y=${y}`, timeout: 15_000 }).toBe(shot);
    }
  });
});

// ---------- g. contrast of the text panels ----------
const PANELS = [
  ["hero text", ".hero-text"],
  ["featured", "#featured"],
  ["education", "#education"],
  ["about", "#about"],
  ["experience", "#experience"],
  ["skills", "#skills"],
  ["writing", "#writing"],
];

async function contrastRun(page, testInfo, theme, live) {
  test.skip(!["chromium-desktop", "mobile-chromium"].includes(testInfo.project.name), "axe contrast runs on the Chromium projects only (task g)");
  await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
  let s = { world: "static", reason: "reduced-motion" };
  if (live) {
    // the lowest quality has the same panels and draws faster
    await page.addInitScript(() => localStorage.setItem("terrain-quality", "low"));
    await freezeAt(page, 1);
    await page.goto("/");
    s = await worldState(page);
    expect(s.world, s.reason).toBe("live");
  } else {
    await page.goto("/");
    s = await worldState(page);
    expect(s.world).toBe("static");
  }
  annotate(testInfo, s);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await page.evaluate(() => document.fonts.ready);
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  for (const [name, sel] of PANELS) {
    // walk through the panel so every reveal has run, then settle at its top
    await page.evaluate(async (q) => {
      const el = document.querySelector(q);
      const r = el.getBoundingClientRect();
      const top = r.top + scrollY;
      for (let y = top; y < top + r.height; y += innerHeight * 0.8) {
        scrollTo(0, y);
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(res))));
      }
      el.scrollIntoView({ block: "start" });
    }, sel);
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === "running").length), { timeout: 10_000 }).toBe(0);
    await frames();
    const { violations } = await new AxeBuilder({ page }).include(sel).withRules(["color-contrast"]).analyze();
    const blocking = violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${name}: ${v.id} -> ${v.nodes.slice(0, 3).map((n) => `${n.target.join(" ")} ${n.any[0]?.message ?? ""}`).join(" | ")}`);
    expect(blocking, `${theme} ${live ? "live" : "static"} ${name}`).toEqual([]);
  }
}

test.describe("text contrast in panels", () => {
  test.setTimeout(120_000);
  for (const theme of ["dark", "light"]) {
    test.describe("static path", () => {
      test.use({ reducedMotion: "reduce" });
      test(`${theme} theme has no serious color-contrast violations @no-wk`, async ({ page }, testInfo) => contrastRun(page, testInfo, theme, false));
    });
    test.describe("live path", () => {
      test.use(LIVE);
      test(`${theme} theme has no serious color-contrast violations @no-wk`, async ({ page }, testInfo) => contrastRun(page, testInfo, theme, true));
    });
  }
});

// ---------- h. portrait ----------
let pngCache = new Map();
function solidPng(w, h) {
  const key = `${w}x${h}`;
  if (pngCache.has(key)) return pngCache.get(key);
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + w * 3, 90);
  row[0] = 0;
  const raw = Buffer.alloc(row.length * h);
  for (let y = 0; y < h; y++) row.copy(raw, y * row.length);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  pngCache.set(key, png);
  return png;
}

for (const width of [1440, 390]) {
  for (const dpr of [1, 2]) {
    test.describe(`portrait at ${width} px, DPR ${dpr}`, () => {
      test.use({ viewport: { width, height: 900 }, deviceScaleFactor: dpr, reducedMotion: "reduce" });

      test("the browser picks a file with enough pixels and the frame is exact", async ({ page }) => {
        // The portrait files live on the file host, which the suite stubs. Serve
        // each one at its real pixel width (the srcset descriptors) so the
        // picked candidate shows in naturalWidth.
        // (naturalWidth is corrected by the density the browser derives from
        // sizes, so the file width is read from the file that was picked.)
        const widths = { "about-2000.webp": 2030, "about-1000.webp": 1000, "about-500.webp": 500 };
        await page.route(/files\.mitchelletzel\.com\/about\/about-\d+\.webp/, (route) => {
          const w = widths[route.request().url().split("/").pop()];
          return route.fulfill({ status: 200, contentType: "image/png", body: solidPng(w, Math.round((w * 755) / 1000)) });
        });
        await page.goto("/");
        const img = page.locator(".about-photo .photo-frame img");
        await img.scrollIntoViewIfNeeded();
        await expect.poll(() => img.evaluate((i) => i.complete && i.naturalWidth > 1), { timeout: 15_000 }).toBe(true);
        const m = await page.evaluate(() => {
          const fig = document.querySelector(".about-photo");
          const frame = fig.querySelector(".photo-frame");
          const i = frame.querySelector("img");
          const fr = frame.getBoundingClientRect();
          const ir = i.getBoundingClientRect();
          const gr = fig.getBoundingClientRect();
          return {
            nat: i.naturalWidth,
            src: i.currentSrc,
            dpr: devicePixelRatio,
            fig: [gr.left, gr.top, gr.width, gr.height],
            frame: [fr.left, fr.top, fr.width, fr.height],
            // content box of the frame: inside its border
            inner: [fr.left + frame.clientLeft, fr.top + frame.clientTop, frame.clientWidth, frame.clientHeight],
            img: [ir.left, ir.top, ir.width, ir.height],
            sizes: i.sizes,
          };
        });
        // the source is 4:3 and cropped square: its width is 4/3 of the frame's
        const need = Math.min(2030, Math.ceil(m.img[2] * m.dpr * (4 / 3)));
        expect(m.dpr).toBe(dpr);
        const picked = widths[m.src.split("/").pop()];
        expect(picked, `unknown file ${m.src}`).toBeGreaterThan(0);
        expect(picked, `${m.src} sizes="${m.sizes}" rendered ${m.img[2]}px at DPR ${m.dpr}, needs ${need}px`).toBeGreaterThanOrEqual(need);
        const same = (a, b, what) => a.forEach((v, k) => expect(Math.abs(v - b[k]), `${what}[${k}] ${a} vs ${b}`).toBeLessThanOrEqual(0.5));
        same(m.img, m.inner, "img box vs frame inner box");
        same(m.fig, m.frame, "figure box vs frame box");
        expect(Math.abs(m.frame[2] - m.frame[3])).toBeLessThanOrEqual(0.5);
      });
    });
  }
}

// ---------- i. the static path ----------
const STILL = { featured: "featured", education: "education", about: "about", experience: "experience", skills: "skills", writing: "writing" };
const CAPTION = { experience: "South Sister", skills: "Mount Bachelor" };

async function expectStaticStills(page) {
  const narrow = page.viewportSize().width <= 760;
  // by day or by night, as it is in Bend now, not by the theme
  const by = await page.evaluate(() => document.documentElement.dataset.still);
  expect(by).toMatch(/^(light|dark)$/);
  const hero = page.locator(".hero .still img");
  await expect(page.locator(".hero .still")).toBeVisible();
  await expect.poll(() => hero.evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
  expect(await hero.evaluate((i) => i.currentSrc)).toMatch(new RegExp(`/stills/hero-${narrow ? "narrow" : "wide"}-${by}\\.(avif|webp)`));
  const vistas = page.locator(".vista");
  await expect(vistas).toHaveCount(6);
  const names = Object.keys(STILL);
  for (let i = 0; i < 6; i++) {
    const v = vistas.nth(i);
    await v.scrollIntoViewIfNeeded();
    await expect(v.locator(".still")).toBeVisible();
    const im = v.locator(".still img");
    await expect.poll(() => im.evaluate((e) => e.complete && e.naturalWidth > 0), { message: `vista ${names[i]}` }).toBe(true);
    expect(await im.evaluate((e) => e.currentSrc)).toMatch(new RegExp(`/stills/${names[i]}-${narrow ? "narrow" : "wide"}-${by}\\.avif`));
    // a place is named only where the still plainly shows it (the summit, Mount Bachelor)
    await expect(v.locator(".vista-caption")).toHaveCount(CAPTION[names[i]] ? 1 : 0);
    if (CAPTION[names[i]]) await expect(v.locator(".vista-caption span").first()).toHaveText(CAPTION[names[i]]);
  }
  // no place name shows twice on the page
  const tags = await page.locator(".vista-caption span:first-child").allTextContents();
  expect(new Set(tags).size).toBe(tags.length);
  // markers and controls stay hidden
  await expect(page.locator("button[data-explore]")).toBeHidden();
  await expect(page.locator("[data-world-hud]")).toBeHidden();
  await expect(page.locator(".world .peak").first()).toBeHidden();
  await expect(page.locator("[data-map-wp]").first()).toBeHidden();
  await expect(page.locator("li.wp")).toHaveCount(0);
  await expect(page.locator(".world-canvas")).toHaveCount(0);
  await expect(page.locator(".route-strip")).toBeHidden();
}

test.describe("static path", () => {
  test.describe("WebGL switched off", () => {
    test.use(LIVE);
    test("data-world is static (no-webgl) and every still shows @smoke", async ({ page }, testInfo) => {
      await page.addInitScript(() => {
        const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
          return /webgl/i.test(String(type)) ? null : get.call(this, type, ...rest);
        };
      });
      await page.goto("/");
      const s = await worldState(page);
      annotate(testInfo, s);
      expect(s).toEqual({ world: "static", reason: "no-webgl", hero: "static" });
      await expect(page.locator("html")).toHaveAttribute("data-world-reason", "no-webgl");
      await expectStaticStills(page);
    });
  });

  test.describe("reduced motion", () => {
    test.use({ reducedMotion: "reduce" });
    test("data-world is static (reduced-motion) and every still shows @smoke", async ({ page }, testInfo) => {
      await page.goto("/");
      const s = await worldState(page);
      annotate(testInfo, s);
      expect(s).toEqual({ world: "static", reason: "reduced-motion", hero: "static" });
      await expectStaticStills(page);
    });
  });
});

// ---------- j. layout ----------
for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  for (const mode of ["static", "live"]) {
    test.describe(`${width}x${height}, ${mode} path`, () => {
      test.use(mode === "live" ? LIVE : { reducedMotion: "reduce" });

      test(`no sideways scroll, the name and the four actions can be clicked${mode === "static" ? " @smoke" : " @no-wk"}`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height });
        if (mode === "live") await freezeAt(page, 1);
        await page.goto("/");
        const s = await worldState(page);
        annotate(testInfo, s);
        if (mode === "static") expect(s.world).toBe("static");
        else expect(s.world).toBe((await expectsLive(page, testInfo)) ? "live" : "static");
        await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
        for (const y of [0, 1500, 4000]) {
          await page.evaluate((v) => scrollTo(0, v), y);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          expect(await noHorizontalOverflow(page), `scrolled to ${y}`).toBe(true);
        }
        const targets = ["h1#hero-name", ...[0, 1, 2, 3].map((i) => `.hero .cta-row a >> nth=${i}`)];
        for (const sel of targets) {
          const loc = page.locator(sel);
          await loc.evaluate((el) => el.scrollIntoView({ block: "center" }));
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const hit = await loc.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return !!top && (el === top || el.contains(top));
          });
          expect(hit, `${sel} is the element at its own centre`).toBe(true);
        }
      });
    });
  }
}

// ---------- k. touch scrolling ----------
test.describe("touch scroll", () => {
  for (const mode of ["static", "live"]) {
    test.describe(`${mode} path`, () => {
      test.use(mode === "live" ? LIVE : { reducedMotion: "reduce" });

      test(`a vertical swipe in a vista gap scrolls the page @mobile-only`, async ({ page, browserName }, testInfo) => {
        if (mode === "live") await freezeAt(page, 1);
        await page.goto("/");
        const s = await worldState(page);
        annotate(testInfo, s);
        const vista = page.locator(".vista").nth(1);
        await vista.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const p = await vista.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        });
        // whatever is under the finger must let vertical pans through
        const chain = await page.evaluate(({ x, y }) => {
          const out = [];
          for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) out.push(`${el.tagName.toLowerCase()}.${el.className}:${getComputedStyle(el).touchAction}`);
          return out;
        }, p);
        for (const link of chain) expect(link, chain.join(" > ")).not.toMatch(/:(none|pan-x)$/);
        // synthesized touch pointer events over the gap: nothing may cancel them
        // and the camera must not take the vertical drag
        const res = await page.evaluate(({ x, y }) => {
          const target = document.elementFromPoint(x, y);
          const root = document.querySelector("[data-hero]");
          const prevented = [];
          const opts = (dy) => ({ bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY: y + dy, button: 0, buttons: 1 });
          for (const [type, dy] of [["pointerdown", 0], ["pointermove", -40], ["pointermove", -120], ["pointerup", -120]]) {
            const e = new PointerEvent(type, opts(dy));
            target.dispatchEvent(e);
            prevented.push(e.defaultPrevented);
          }
          const o = root.__world && root.__world.orbit;
          return { prevented, orbit: o ? { yaw: o.yaw, pitch: o.pitch } : null };
        }, p);
        expect(res.prevented).toEqual([false, false, false, false]);
        if (res.orbit) expect(res.orbit.pitch).toBe(0);
        if (browserName === "chromium") {
          // a real touch scroll gesture at the same point
          const before = await page.evaluate(() => scrollY);
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y }] });
          for (let k = 1; k <= 12; k++) {
            await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: p.x, y: p.y - k * 20 }] });
            await page.waitForTimeout(16);
          }
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before + 100);
        }
      });
    });
  }
});

// ---------- l. requests ----------
test.describe("requests", () => {
  test.use(LIVE);

  test("/posts, /article/4 and /contact do not load the terrain @no-wk", async ({ page, context }) => {
    const pages = [page, await context.newPage(), await context.newPage()];
    const seen = [];
    for (const p of pages) {
      p.on("request", (r) => {
        if (/\/public\/js\/terrain\/|\/public\/terrain\/(terrain-|peaks\.json)/.test(r.url())) seen.push(r.url());
      });
    }
    await Promise.all(["/posts", "/article/4", "/contact"].map((url, i) => pages[i].goto(url)));
    // past the 2 s idle timeout of the loader
    await Promise.all(pages.map((p) => p.waitForFunction(() => performance.now() > 2600)));
    expect(seen).toEqual([]);
    for (const p of pages) expect(await p.evaluate(() => document.querySelector("[data-terrain-src], .world, .world-ui"))).toBeNull();
  });
});
