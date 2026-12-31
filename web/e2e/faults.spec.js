// Layer 1 (client) failure modes, injected with Playwright routing and init
// scripts; no network. Invariant for every test (readable()): the résumé text
// is there and visible, the page scrolls, the hero shows the live world or
// its still (never blank), and nothing throws out (the shared fixtures fail a
// test on any uncaught error, console error or failed same-origin response
// that the test did not allow). Rows: docs/reliability/FAILURE-MODES.md.
// Tagged @faults: run on chromium-desktop only (playwright.config.js).
import { test, expect, resume } from "./fixtures.js";

const LIVE = { reducedMotion: "no-preference" };
const PIN = { y: 1, time: "2026-12-21T20:03:00Z" };
test.describe.configure({ mode: "parallel" });

const pin = (page, f = PIN) =>
  page.addInitScript((v) => {
    try { if (!localStorage.getItem("terrain-freeze")) localStorage.setItem("terrain-freeze", v); } catch (e) { /* storage blocked */ }
  }, JSON.stringify(f));

async function decided(page, timeout = 30_000) {
  await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout });
  return page.evaluate(() => ({ world: document.documentElement.dataset.world, reason: document.documentElement.dataset.worldReason }));
}

// the invariant
async function readable(page, { still = true } = {}) {
  const hero = page.locator(".hero[data-hero]");
  await expect(hero.locator("h1#hero-name")).toHaveText(resume.basics.name);
  await expect(hero.locator("h1#hero-name")).toBeVisible();
  await expect(hero.locator(".hero-summary")).toBeVisible();
  const text = (await page.locator("main").evaluate((m) => m.textContent)).replace(/\s+/g, " ");
  for (const w of resume.work.slice(0, 3)) expect(text).toContain(w.title);
  // scrolls, and the experience section is visible once scrolled to
  await page.evaluate(() => scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await page.evaluate(() => document.querySelector("#experience").scrollIntoView());
  await expect(page.locator("#experience h2")).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await page.evaluate(() => scrollTo(0, 0));
  // never a blank hero: live, or the still is displayed
  const world = await page.evaluate(() => document.documentElement.dataset.world);
  if (world !== "live" && still) await expect(page.locator(".hero .still")).toBeVisible();
}

test.describe("@faults scripts", () => {
  test.use(LIVE);

  for (const file of ["site.js", "fx.js"]) {
    test(`${file} answering 404: the page is complete without it`, async ({ page, allowFailure }) => {
      allowFailure(`/public/js/${file}`);
      await page.route(new RegExp(`/public/js/${file.replace(".", "\\.")}`), (r) => r.fulfill({ status: 404, body: "" }));
      await page.goto("/");
      await readable(page);
      // the reveal is never armed without site.js
      if (file === "site.js") expect(await page.evaluate(() => document.documentElement.classList.contains("reveal-armed"))).toBe(false);
    });
  }

  test("world.js failing to load: static (error), the still shows", async ({ page, allowFailure }) => {
    allowFailure("/public/js/terrain/world.js");
    await page.route(/\/public\/js\/terrain\/world\.js/, (r) => r.fulfill({ status: 500, body: "" }));
    await page.goto("/");
    expect(await decided(page)).toEqual({ world: "static", reason: "error" });
    await readable(page);
  });

  test("world.js with a syntax error: static (error)", async ({ page }) => {
    await page.route(/\/public\/js\/terrain\/world\.js/, (r) => r.fulfill({ status: 200, contentType: "application/javascript", body: "export function start( {" }));
    await page.goto("/");
    expect(await decided(page)).toEqual({ world: "static", reason: "error" });
    await readable(page);
  });

  test("an exception in an init step (IntersectionObserver throws): the other steps run, text stays visible", async ({ page }) => {
    await page.addInitScript(() => { window.IntersectionObserver = function () { throw new Error("injected"); }; });
    await page.goto("/");
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.initError || "")).toContain("reveal");
    expect(await page.evaluate(() => document.documentElement.classList.contains("reveal-armed"))).toBe(false);
    await readable(page);
  });

  test("localStorage throwing (private mode): the page and the world still work", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); }, configurable: true });
    });
    await page.goto("/");
    await decided(page);
    await readable(page);
  });
});

test.describe("@faults WebGL", () => {
  test.use(LIVE);

  test("getContext throwing: static, the still shows", async ({ page }) => {
    await page.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (t, ...r) { if (/webgl/i.test(String(t))) throw new Error("GPU process crashed"); return get.call(this, t, ...r); };
    });
    await page.goto("/");
    expect((await decided(page)).world).toBe("static");
    await readable(page);
  });

  test("shader link failure: static (error)", async ({ page }) => {
    await pin(page);
    await page.addInitScript(() => {
      const P = window.WebGL2RenderingContext && WebGL2RenderingContext.prototype;
      if (!P) return;
      const g = P.getProgramParameter;
      P.getProgramParameter = function (p, n) { return n === this.LINK_STATUS ? false : g.call(this, p, n); };
    });
    await page.goto("/");
    const s = await decided(page);
    expect(s.world).toBe("static");
    expect(["error", "no-webgl", "no-webgl2"]).toContain(s.reason);
    await readable(page);
  });

  test("GPU out of memory on upload: static (gpu-oom)", async ({ page }) => {
    await pin(page);
    await page.addInitScript(() => {
      const P = window.WebGL2RenderingContext && WebGL2RenderingContext.prototype;
      if (!P) return;
      let armed = false;
      const bd = P.bufferData;
      P.bufferData = function (...a) { armed = true; return bd.apply(this, a); };
      const ge = P.getError;
      P.getError = function () { if (armed) { armed = false; return this.OUT_OF_MEMORY; } return ge.call(this); };
    });
    await page.goto("/");
    const s = await decided(page);
    expect(s.world).toBe("static");
    if (await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"))) expect(s.reason).toBe("gpu-oom");
    await readable(page);
  });

  test("context lost mid-session and restored: the still comes back, no error, the page carries on", async ({ page }) => {
    await pin(page);
    await page.goto("/");
    const s = await decided(page);
    test.skip(s.world !== "live", "no WebGL2 in this browser");
    const ok = await page.evaluate(() => {
      const c = document.querySelector("canvas.world-canvas");
      const ext = c && c.getContext("webgl2").getExtension("WEBGL_lose_context");
      if (!ext) return false;
      ext.loseContext();
      window.__restore = () => ext.restoreContext();
      return true;
    });
    test.skip(!ok, "WEBGL_lose_context missing");
    await expect(page.locator("html")).toHaveAttribute("data-world", "static");
    await expect(page.locator("html")).toHaveAttribute("data-world-reason", "context-lost");
    await page.evaluate(() => window.__restore());
    await page.waitForTimeout(300);
    await expect(page.locator("canvas.world-canvas")).toHaveCount(0);
    await readable(page);
  });
});

test.describe("@faults terrain assets", () => {
  test.use(LIVE);
  const cases = [
    ["500", (r) => r.fulfill({ status: 500, body: "oops" }), true],
    ["404", (r) => r.fulfill({ status: 404, body: "" }), true],
    ["truncated", async (r) => { const res = await r.fetch(); const b = await res.body(); return r.fulfill({ response: res, body: b.subarray(0, Math.floor(b.length / 3)) }); }, false],
    ["corrupt", async (r) => { const res = await r.fetch(); const b = Buffer.from(await res.body()); for (let i = 0; i < b.length; i += 7) b[i] ^= 0xa5; return r.fulfill({ response: res, body: b }); }, false],
    ["an HTML error page", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<html><body>gateway</body></html>" }), false],
  ];
  for (const [what, handler, httpError] of cases) {
    test(`the wide grid answering ${what}: static, the still shows`, async ({ page, allowFailure }) => {
      if (httpError) for (const p of ["/public/terrain/terrain-wide.bin", "/public/terrain/terrain-wide-small.bin"]) allowFailure(p);
      await pin(page);
      await page.route(/\/public\/terrain\/terrain-wide(-small)?\.bin/, handler);
      await page.goto("/");
      const s = await decided(page);
      if (await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"))) expect(s).toEqual({ world: "static", reason: "error" });
      await readable(page);
    });
  }

  test("the connection drops while the page loads and comes back: the scene and the pictures come without a reload", async ({ page, allowFailure }) => {
    await pin(page);
    let down = true;
    const lost = (r) => {
      if (!down) return r.fallback();
      allowFailure(new URL(r.request().url()).pathname);
      return r.abort("internetdisconnected");
    };
    await page.route(/\/public\/terrain\/terrain-wide(-small)?\.bin/, lost);
    await page.route(/files\.mitchelletzel\.com\/.*about/, lost);
    await page.goto("/");
    const gl = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
    test.skip(!gl, "no WebGL2 in this browser");
    expect(await decided(page)).toEqual({ world: "static", reason: "error" });
    await page.locator(".about-photo img").scrollIntoViewIfNeeded();
    await expect.poll(() => page.locator(".about-photo img").evaluate((i) => i.complete && !i.naturalWidth)).toBe(true);
    down = false;
    const again = page.waitForRequest(/files\.mitchelletzel\.com\/.*about/);
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await again;
    await expect(page.locator("html")).toHaveAttribute("data-world", "live", { timeout: 30_000 });
    await expect(page.locator("canvas.world-canvas")).toHaveCount(1);
    await readable(page);
  });

  test("peaks.json malformed: static (error)", async ({ page }) => {
    await pin(page);
    await page.route(/\/public\/terrain\/peaks\.json/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"peaks": [' }));
    await page.goto("/");
    expect((await decided(page)).world).toBe("static");
    await readable(page);
  });

  test("the core grid and the star catalogue answering 404 after live: the world stays live", async ({ page, allowFailure }) => {
    for (const p of ["/public/terrain/terrain-core.bin", "/public/terrain/terrain-core-small.bin", "/public/terrain/stars.bin"]) allowFailure(p);
    await pin(page);
    await page.route(/\/public\/terrain\/(terrain-core(-small)?|stars)\.bin/, (r) => r.fulfill({ status: 404, body: "" }));
    await page.goto("/");
    const s = await decided(page);
    test.skip(s.world !== "live", "no WebGL2 in this browser");
    await page.waitForTimeout(1500);
    await expect(page.locator("html")).toHaveAttribute("data-world", "live");
    await readable(page);
  });

  test("a terrain grid that never answers: the still stays and the page is usable meanwhile", async ({ page }) => {
    await pin(page);
    await page.route(/\/public\/terrain\/terrain-wide(-small)?\.bin/, () => {});
    await page.goto("/");
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => document.documentElement.dataset.world)).not.toBe("live");
    await readable(page);
  });

  test("a scene that never comes, opened at a section on a wide screen: the still near the reader shows, the far ones don't load", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await pin(page);
    await page.route(/\/public\/terrain\/terrain-wide(-small)?\.bin/, () => {});
    await page.goto("/#experience");
    const gap = page.locator(".vista:has(+ #experience)");
    await expect(gap.locator(".still")).toBeVisible();
    await expect.poll(() => gap.locator("img").evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
    const stills = await page.evaluate(() => performance.getEntriesByType("resource").map((r) => r.name).filter((n) => n.includes("/terrain/stills/")).join("\n"));
    expect(stills).toContain("/experience-wide-");
    for (const far of ["featured", "writing"]) expect(stills).not.toContain(`/${far}-`);
  });

  test("hero stills, fonts and the stylesheet answering 404: the text is still there and readable", async ({ page, allowFailure }) => {
    const paths = [];
    await page.route(/\/public\/(terrain\/stills\/|fonts\/|css\/site-min\.css)/, (r) => { const p = new URL(r.request().url()).pathname; paths.push(p); allowFailure(p); return r.fulfill({ status: 404, body: "" }); });
    await page.goto("/");
    expect(paths.some((p) => p.includes("site-min.css"))).toBe(true);
    await readable(page, { still: false });
  });
});

test.describe("@faults /api/weather", () => {
  test.use(LIVE);
  const wxState = (page) => page.locator(".hero[data-hero]").getAttribute("data-world-wx");
  const open = async (page, handler) => {
    await pin(page);
    await page.route("**/api/weather*", handler);
    await page.goto("/");
    const s = await decided(page);
    return s.world === "live";
  };
  for (const [what, handler, allow] of [
    ["500", (r) => r.fulfill({ status: 500, body: "" }), true],
    ["malformed JSON", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"v":1,"status":"li' }), false],
    ["schema drift", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ v: 1, status: "live", now: "2026-12-21T20:03:00Z", stations: "none", radar: { w: -1, h: "x", cells: 7 }, clouds: [1, 2] }) }), false],
    ["a future schema version", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ v: 9, status: "live", now: "2026-12-21T20:03:00Z" }) }), false],
    ["a stale copy (server time two days after the data)", async (r) => {
      const res = await r.fetch({ url: r.request().url().replace(/\/api\/weather.*/, "/api/weather?state=rain") });
      const j = await res.json();
      j.now = new Date(Date.parse(j.now) + 48 * 3600e3).toISOString();
      j.status = "live";
      j.fixture = "";
      return r.fulfill({ response: res, json: j });
    }, false],
  ]) {
    test(`${what}: clear sky, no readout, no error`, async ({ page, allowFailure }) => {
      if (allow) allowFailure("/api/weather");
      const live = await open(page, handler);
      test.skip(!live, "no WebGL2 in this browser");
      await expect.poll(() => wxState(page)).not.toBe("loading");
      expect(["unavailable", "error"]).toContain(await wxState(page));
      await expect(page.locator("[data-world-wx-text]")).toBeHidden();
      await expect(page.locator("html")).toHaveAttribute("data-world", "live");
      await readable(page);
    });
  }

  for (const hours of [3, -3]) {
    test(`client clock ${hours > 0 ? "ahead" : "behind"} by ${Math.abs(hours)} h: fresh data still shows (ages come from the server's clock)`, async ({ page }) => {
      await pin(page, { ...PIN, time: new Date(Date.parse(PIN.time) + hours * 3600e3).toISOString() });
      await page.route("**/api/weather*", (r) => r.continue({ url: r.request().url().replace(/\/api\/weather.*/, "/api/weather?state=rain") }));
      await page.goto("/");
      const s = await decided(page);
      test.skip(s.world !== "live", "no WebGL2 in this browser");
      await expect.poll(() => wxState(page)).toBe("fixture");
      await readable(page);
    });
  }

  test("offline mid-session and back online: no error, and the weather is asked again when the network returns", async ({ page, context, allowFailure }) => {
    allowFailure("/api/weather");
    let n = 0;
    let fail = true;
    const live = await open(page, (r) => { n++; return fail ? r.abort("internetdisconnected") : r.continue({ url: r.request().url().replace(/\/api\/weather.*/, "/api/weather?state=clear") }); });
    test.skip(!live, "no WebGL2 in this browser");
    await expect.poll(() => n).toBeGreaterThan(0);
    await expect.poll(() => wxState(page)).toBe("unavailable");
    await page.evaluate(() => { window.__sawOnline = false; addEventListener("online", () => { window.__sawOnline = true; }); });
    await context.setOffline(true);
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector("#experience").scrollIntoView());
    fail = false;
    await context.setOffline(false);
    await page.waitForTimeout(300);
    // Chrome fires "online" here; the headless shell in the e2e image does not
    // change navigator.onLine under emulation, so the event is sent by hand
    // only when the browser did not send it
    await page.evaluate(() => { if (!window.__sawOnline) dispatchEvent(new Event("online")); });
    await expect.poll(() => n, { timeout: 10_000 }).toBeGreaterThan(1);
    await expect.poll(() => wxState(page)).toBe("fixture");
    await readable(page);
  });
});

test.describe("@faults preferences", () => {
  test("Save-Data: static (save-data), no terrain grid requested", async ({ page }) => {
    const asked = [];
    page.on("request", (r) => { if (/\/public\/terrain\/terrain-/.test(r.url())) asked.push(r.url()); });
    await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, "connection", { get: () => ({ saveData: true }), configurable: true }); });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    expect(await decided(page)).toEqual({ world: "static", reason: "save-data" });
    expect(asked).toEqual([]);
    await readable(page);
  });

  test("forced colours: static (forced-colors), the pictures are hidden, the text is there", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "no-preference" });
    await page.goto("/");
    expect(await decided(page)).toEqual({ world: "static", reason: "forced-colors" });
    await expect(page.locator(".hero .still")).toBeHidden();
    await readable(page, { still: false });
  });

  test("more contrast: static (more-contrast)", async ({ page }) => {
    await page.emulateMedia({ contrast: "more", reducedMotion: "no-preference" });
    await page.goto("/");
    expect(await decided(page)).toEqual({ world: "static", reason: "more-contrast" });
    await readable(page);
  });
});

test.describe("@faults viewports and zoom (WCAG 1.4.10 reflow)", () => {
  test.use(LIVE);
  // 320x256 is 1280x1024 at 400% zoom; 640x512 is 200%; 3840x2160 a 4K screen
  for (const [w, h] of [[320, 256], [640, 512], [3840, 2160], [280, 653]]) {
    test(`${w}x${h}: no sideways scroll, the résumé reads`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await pin(page);
      await page.goto("/");
      await decided(page);
      const over = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(await over()).toBeLessThanOrEqual(1);
      await readable(page);
      expect(await over()).toBeLessThanOrEqual(1);
    });
  }
});

test.describe("@faults slow main thread", () => {
  test.use(LIVE);
  test("6x CPU throttle: the text is readable and the page scrolls within 10 s, the world decides within 30 s", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "CPU throttling needs CDP");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    const t0 = Date.now();
    await page.goto("/");
    await expect(page.locator("h1#hero-name")).toBeVisible({ timeout: 10_000 });
    await page.mouse.wheel(0, 800);
    await expect.poll(() => page.evaluate(() => scrollY), { timeout: 10_000 }).toBeGreaterThan(0);
    expect(Date.now() - t0).toBeLessThan(20_000);
    await decided(page, 30_000);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await readable(page);
  });
});
