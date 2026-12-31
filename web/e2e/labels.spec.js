// Peak labels on the home page world: placed by the label solver
// (blog/public/js/terrain/labelsolve.js) so no two label boxes touch and no
// label sits under the hero panel, the nav, the HUD or the world buttons.
// Live WebGL2 path only; a project on the static path asserts that and stops.
import { test, expect } from "./fixtures.js";

test.use({ reducedMotion: "no-preference" });

const KEEP_OUT = [".site-header", ".hero-title", ".hero-text", ".terrain-readout", ".world-ui .btn", ".world-hud", ".world-time", ".world-wx", ".world-now"];

async function heroLive(page) {
  await page.addInitScript(() => localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1 })));
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  return page.evaluate(() => document.documentElement.dataset.world);
}

// shown label boxes and keep-out boxes once the label easing has settled
async function layout(page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  // only the world's own transitions: the page frame has a looping animation
  await page.waitForFunction(() => document.getAnimations().filter((a) => a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest(".world")).every((a) => a.playState !== "running"));
  return page.evaluate((keep) => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    };
    const labels = [...document.querySelectorAll(".world .peak.is-on")].map((p) => ({ name: p.querySelector(".peak-name").textContent, state: p.dataset.label, ...box(p.querySelector(".peak-label")) }));
    const avoid = keep.flatMap((s) => [...document.querySelectorAll(s)]).map((el) => ({ sel: el.className, ...box(el) })).filter((r) => r.w > 0 && r.h > 0);
    return { labels, avoid, vw: innerWidth, vh: innerHeight };
  }, KEEP_OUT);
}

const hit = (a, b, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

function expectClean({ labels, avoid, vw, vh }) {
  for (const a of labels) {
    expect(a.x, `${a.name} inside`).toBeGreaterThanOrEqual(0);
    expect(a.x + a.w, `${a.name} inside`).toBeLessThanOrEqual(vw);
    expect(a.y + a.h, `${a.name} inside`).toBeLessThanOrEqual(vh);
    for (const k of avoid) expect(hit(a, k), `${a.name} vs ${k.sel}`).toBe(false);
    for (const b of labels) if (a !== b) expect(hit(a, b, 6), `${a.name} vs ${b.name}`).toBe(false);
  }
}

test("@desktop-only peak labels never overlap each other or the page chrome at 1200, 1440 and 1920 wide", async ({ page }) => {
  if ((await heroLive(page)) !== "live") return expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
  for (const [w, h] of [[1200, 775], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForFunction(([ww]) => innerWidth === ww, [w]);
    const l = await layout(page);
    expectClean(l);
    // the camera's coordinates stand in for the static line, never on top of it
    await expect(page.locator("[data-world-hud]")).toBeVisible();
    await expect(page.locator(".terrain-readout")).toBeHidden();
    // every summit of the skyline is named on a wide screen, Middle and North Sister included
    expect(l.labels.map((x) => x.name).sort(), `${w}x${h}`).toEqual(["Broken Top", "Middle Sister", "Mount Bachelor", "North Sister", "South Sister", "Tumalo Mountain"]);
  }
});

test("@mobile-only peak labels stay clear on a phone and a tucked peak shows its name on tap", async ({ page }) => {
  if ((await heroLive(page)) !== "live") return expect(await page.evaluate(() => document.documentElement.dataset.worldReason)).toBeTruthy();
  const l = await layout(page);
  expectClean(l);
  const tucked = page.locator('.world .peak.is-near[data-label="tucked"]');
  if (await tucked.count()) {
    const p = tucked.first();
    await p.locator(".peak-btn").dispatchEvent("click");
    await expect(p).toHaveClass(/is-pinned/);
    await expect(p.locator(".peak-label")).toHaveCSS("opacity", "1");
  }
});

// On a phone the controls lie across the whole foot of the first screen. Where
// that screen has room under the card, the summits stand between the two.
test.describe("a tall phone", () => {
  test.use({ reducedMotion: "no-preference", viewport: { width: 390, height: 844 } });
  test("shows the mountains between the card and the buttons @no-wk", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("terrain-freeze", '{"y":1}'));
    await page.goto("/");
    await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
    if (await page.evaluate(() => document.documentElement.dataset.world) !== "live") return;
    const at = () => page.evaluate(() => {
      const box = (e) => e.getBoundingClientRect();
      const buttons = [...document.querySelectorAll(".world-buttons .btn")].filter((b) => b.offsetWidth > 0).map(box);
      const dots = [...document.querySelectorAll(".peak.is-near .peak-dot")].map(box).filter((r) => r.right > 0 && r.left < innerWidth);
      return { card: box(document.querySelector(".hero-text")).bottom, buttons: Math.min(...buttons.map((b) => b.top)), rows: new Set(buttons.map((b) => Math.round(b.top))).size, top: Math.min(...dots.map((r) => r.top)), low: Math.max(...dots.map((r) => r.bottom)), n: dots.length };
    });
    await expect.poll(async () => (await at()).n).toBeGreaterThan(1);
    const m = await at();
    expect(m.rows, "one row of buttons").toBe(1);
    expect(m.top, "under the card").toBeGreaterThan(m.card);
    expect(m.low, "above the buttons, with the mountain itself in view").toBeLessThan(m.buttons - 20);
  });
});

// On a low laptop window the lines of readings lay on Middle and North Sister.
test.describe("a low laptop window", () => {
  test.use({ reducedMotion: "no-preference", viewport: { width: 1280, height: 665 } });
  test("keeps the panel off the mountains @no-wk", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("terrain-freeze", '{"y":1}'));
    await page.goto("/");
    await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
    if (await page.evaluate(() => document.documentElement.dataset.world) !== "live") return;
    const box = (q) => page.evaluate((s) => [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => [r.top, r.bottom]), q);
    await expect.poll(async () => (await box(".peak.is-near .peak-dot")).length).toBe(6);
    const low = Math.max(...(await box(".peak.is-near .peak-dot")).map((r) => r[1]));
    const top = Math.min(...(await box(".world-buttons .btn, .world-readouts > *, .world-hud")).map((r) => r[0]));
    expect(low).toBeLessThan(top);
  });
});

// Around a setting sun two colours ran into their stops: a neon yellow patch.
test.describe("a clear sunset", () => {
  test.use({ reducedMotion: "no-preference", viewport: { width: 2300, height: 970 } });
  test("is no neon yellow @desktop-only @no-wk", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("terrain-freeze", '{"y":1,"time":"2026-08-01T03:22:00Z"}'));
    await page.goto("/");
    await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
    if (await page.evaluate(() => document.documentElement.dataset.world) !== "live") return;
    await page.waitForTimeout(1500);
    const shot = (await page.screenshot()).toString("base64");
    const neon = await page.evaluate(async (b64) => {
      const im = new Image();
      im.src = "data:image/png;base64," + b64;
      await im.decode();
      const c = Object.assign(document.createElement("canvas"), { width: im.width, height: im.height }).getContext("2d");
      c.drawImage(im, 0, 0);
      const d = c.getImageData(0, 0, im.width, im.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 225 && d[i + 1] > 200 && d[i + 2] < 90) n++;
      return n / (d.length / 4);
    }, shot);
    expect(neon).toBeLessThan(0.002);
  });
  // a still has its caption; over the scene it named a mountain out of view
  test("no tag of a still stays over the live scene @no-wk", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("terrain-freeze", '{"y":1}'));
    await page.goto("/");
    await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
    if (await page.evaluate(() => document.documentElement.dataset.world) !== "live") return;
    await expect(page.locator(".vista-caption").first()).toBeHidden();
    await expect(page.locator(".section > .profile").first()).toBeHidden();
  });
});

// The route's markers follow the ground, the cards lie over it: a marker behind
// a card shone through it as a pale dot and a line of ghostly letters.
test.describe("the route beside the jobs", () => {
  test.use({ reducedMotion: "no-preference" });
  test("shows no marker behind a card @no-wk", async ({ page }) => {
    await page.addInitScript(() => { if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", '{"y":1}'); });
    await page.goto("/");
    await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
    if (await page.evaluate(() => document.documentElement.dataset.world) !== "live") return;
    let seen = 0;
    for (const id of ["job-1", "job-3", "job-5"]) {
      const y = await page.evaluate((i) => { document.documentElement.style.scrollBehavior = "auto"; const e = document.getElementById(i); return Math.round(e.getBoundingClientRect().top + scrollY - innerHeight * 0.16); }, id);
      await page.evaluate((v) => { localStorage.setItem("terrain-freeze", JSON.stringify({ y: v + innerHeight / 2 })); }, y);
      await page.reload();
      await page.waitForFunction(() => document.documentElement.dataset.world === "live", null, { timeout: 30_000 });
      await page.evaluate((v) => { document.documentElement.style.scrollBehavior = "auto"; scrollTo(0, v); }, y);
      await page.waitForTimeout(1500);
      const found = await page.evaluate(() => {
        const cards = [...document.querySelectorAll("main > .section")].map((e) => e.getBoundingClientRect());
        const dots = [...document.querySelectorAll(".wp.is-on .wp-dot")].map((e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
        return { on: dots.length, under: dots.filter(([x, v]) => cards.some((b) => x > b.left + 2 && x < b.right - 2 && v > b.top + 2 && v < b.bottom - 2)).length };
      });
      seen += found.on;
      expect(found.under, id).toBe(0);
    }
    if (page.viewportSize().width > 1000) expect(seen).toBeGreaterThan(0);
  });
});

// A job's line (title and dates) was wider than an upright phone, so no shift
// could keep it inside: it ran off both edges, first and last letters cut.
// Each line must fit the screen less its 8 px margins (clampShift does the rest).
test("@mobile-only a job's line beside the route fits the screen", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("terrain-freeze", '{"y":1}'));
  await page.goto("/");
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 30_000 });
  if (await page.evaluate(() => document.documentElement.dataset.world) !== "live") return;
  const { widths, vw } = await page.evaluate(() => ({ widths: [...document.querySelectorAll(".world .wp-label")].map((e) => [e.textContent.trim(), e.offsetWidth]), vw: innerWidth }));
  expect(widths.length).toBeGreaterThan(0);
  for (const [t, w] of widths) expect(w, t).toBeLessThanOrEqual(vw - 16);
});
