// Shared fixtures for every spec.
//  - Offline: any request whose host is not 127.0.0.1/localhost is FULFILLED
//    with a stub (never aborted, so the browser prints no console errors).
//  - Guard: console errors, uncaught page errors, CSP violations and failed
//    same-origin responses fail the test that caused them.
import { test as base, expect } from "@playwright/test";
import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { withPullCount } from "./pull-count.js";

export { expect };

export const APP_DIR = process.env.APP_DIR || "/app";
export const LISTINGS_DIR = process.env.LISTINGS_FIXTURE_DIR || path.join(APP_DIR, "realtor-test-data");

export const resume = JSON.parse(readFileSync(path.join(APP_DIR, "data", "resume.json"), "utf8"));
resume.summary = withPullCount(resume.summary);
for (const item of resume.featured.items) item.detail = withPullCount(item.detail);

export const listings = readdirSync(LISTINGS_DIR)
  .filter((f) => /^listing\d+\.json$/.test(f))
  .sort()
  .map((f) => JSON.parse(readFileSync(path.join(LISTINGS_DIR, f), "utf8")));

export const ARTICLES = [
  { id: 0, title: "Scalable, Fault Tolerant, & Strongly Consistent Graph Store API" },
  { id: 2, title: "How To Internalize Site Reliability Engineering's Top 5 Golden Lessons" },
  { id: 3, title: "Go & React: A 1, 2 Punch Combo" },
  { id: 4, title: "AWS's Elastic Map Reduce Offering" },
  { id: 5, title: "A look at Infrastructure as Code in the AWS Cloud" },
];

// Solid-colour 1x1 PNG built by hand (no dependency).
function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
async function makePng(r, g, b, a) {
  const { deflateSync } = await import("node:zlib");
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.from([0, r, g, b, a]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
export const TRANSPARENT_PNG = await makePng(0, 0, 0, 0);
export const GRAY_PNG = await makePng(120, 120, 130, 255);

// The pages carry <link rel="preconnect" href="https://files.mitchelletzel.com">.
// A preconnect hint is not a request, so it cannot be routed or fulfilled, and
// the sandbox has no DNS (--network none): the browser reports the failed hint
// as a console error. That one message is the only one ignored besides the
// expected "Failed to load resource" of the 404/401 document tests.
const PRECONNECT_HINT = /^Failed to preconnect to https:\/\/files\.mitchelletzel\.com\//;

const isLocal = (url) => url.hostname === "127.0.0.1" || url.hostname === "localhost";

export const test = base.extend({
  // Expected failing document loads (404/401 tests). Only the "Failed to load
  // resource" console message and the response for that exact path are allowed.
  allowFailure: async ({}, use) => {
    const paths = new Set();
    const fn = (p) => paths.add(p);
    fn.paths = paths;
    await use(fn);
  },

  // Projects whose browser draws WebGL on a CPU rasteriser it does not name set
  // metadata.softwareGL (playwright.config.js). In the container WebKit renders
  // with Mesa's gallium software rasteriser but reports "Apple GPU", so the
  // product cannot see it; real visitors on such a browser get the stills from
  // the slow-first-frame check. The e2e freeze turns that check off, which made
  // every WebKit world test draw the live scene on the CPU (about 3 cores per
  // page) and stalled the run on a busy runner. On these projects the shim
  // reports the real renderer and drops the freeze, so world.js takes its own
  // software-GL path (the stills) at once. A test that must see the browser
  // unchanged sets test.use({ glShim: false }); glShim: "freeze" only hides the
  // freeze and keeps the masked name, so the frame-time path decides.
  glShim: [true, { option: true }],

  page: async ({ page, context, allowFailure, glShim }, use, testInfo) => {
    const problems = [];
    const stubbed = [];
    const softwareGL = testInfo.project.metadata?.softwareGL;
    if (glShim && softwareGL) {
      await context.addInitScript(({ name, unmask }) => {
        const UNMASKED_RENDERER_WEBGL = 0x9246;
        for (const C of unmask ? [window.WebGLRenderingContext, window.WebGL2RenderingContext] : []) {
          if (!C) continue;
          const get = C.prototype.getParameter;
          C.prototype.getParameter = function (p) {
            return p === UNMASKED_RENDERER_WEBGL ? name : get.call(this, p);
          };
        }
        const getItem = Storage.prototype.getItem;
        Storage.prototype.getItem = function (k) {
          return k === "terrain-freeze" ? null : getItem.call(this, k);
        };
      }, { name: softwareGL, unmask: glShim !== "freeze" });
    }

    await context.exposeBinding("__e2eCsp", (_src, detail) => {
      problems.push(`CSP violation: ${detail}`);
    });
    await context.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        try {
          window.__e2eCsp(`${e.violatedDirective} blocked ${e.blockedURI} on ${location.pathname}`);
        } catch (err) {
          /* binding not ready during teardown */
        }
      });
    });

    await context.route(
      (url) => !isLocal(url) && /^https?:$/.test(url.protocol),
      (route) => {
        const req = route.request();
        const type = req.resourceType();
        stubbed.push({ url: req.url(), type });
        if (type === "image") return route.fulfill({ status: 200, contentType: "image/png", body: TRANSPARENT_PNG });
        if (type === "script") {
          return route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
        }
        return route.fulfill({ status: 204, body: "" });
      },
    );

    // The server runs with WEATHER=fixtures. Specs that are not about weather
    // get the "unavailable" state (clear sky, as before live weather existed);
    // weather.spec.js picks its own state with a page route, which wins over
    // this context route.
    await context.route(
      (url) => isLocal(url) && url.pathname === "/api/weather" && !url.searchParams.has("state"),
      (route) => route.continue({ url: new URL("/api/weather?state=unavailable", route.request().url()).href }),
    );

    const allowed = (url) => {
      try {
        return allowFailure.paths.has(new URL(url).pathname);
      } catch {
        return false;
      }
    };

    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const loc = msg.location().url;
      if (/^Failed to load resource/.test(msg.text()) && allowed(loc)) return;
      if (PRECONNECT_HINT.test(msg.text())) return;
      problems.push(`console.error: ${msg.text()} (${loc})`);
    });
    page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
    page.on("response", (res) => {
      const url = res.url();
      if (!isLocal(new URL(url)) || res.status() < 400 || allowed(url)) return;
      problems.push(`HTTP ${res.status()} for ${url}`);
    });

    await use(page);

    if (stubbed.length) {
      const dir = testInfo.project.outputDir;
      mkdirSync(dir, { recursive: true });
      appendFileSync(
        path.join(dir, "stubbed-urls.log"),
        stubbed.map((s) => `${testInfo.project.name}\t${s.type}\t${s.url}`).join("\n") + "\n",
      );
    }
    expect(problems, "console errors, page errors, CSP violations and failed responses").toEqual([]);
  },
});

// True when nothing makes the page scroll sideways.
export async function noHorizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
}

// The time machine: open its panel, or go straight to another hour of today
// (the slider has the focus when the panel opens). A frame at high quality takes
// seconds without a graphics card.
export async function openPast(page) {
  await page.getByRole("button", { name: "Time machine" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-world-past", /open|alone/, { timeout: 30_000 });
  // the days draw after the panel opens: as slow as a frame (failed at 8 s on
  // a busy runner, Dec 31, 2026)
  await expect(page.locator(".past-day")).toHaveCount(4, { timeout: 30_000 });
}
export async function otherHour(page) {
  await openPast(page);
  await expect(page.getByRole("slider", { name: "Time in Bend" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("html")).toHaveAttribute("data-world-clock", "moment", { timeout: 30_000 });
}
