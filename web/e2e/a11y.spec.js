import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "./fixtures.js";

// the home page's sky follows the hour in Bend: by day and by night
const PAGES = [["/", "2026-12-30T17:25:57Z", " by day"], ["/", "2026-12-31T06:00:00Z", " by night"], ["/posts"], ["/article/0"], ["/article/4"]];

// Known app bug, tracked for a fix in blog/templates/header.html: the search
// button's aria-label ("Search pages and posts") does not start with its visible
// text ("Search"), WCAG 2.5.3. Remove the entry once the template is fixed.
const KNOWN = new Set();

test.describe("accessibility (axe)", () => {
  // Reduced motion: .reveal sections are shown at once, so contrast is not
  // measured halfway through a fade.
  test.use({ reducedMotion: "reduce" });

  for (const theme of ["dark", "light"]) {
    for (const [url, time, when = ""] of PAGES) {
      test(`${url}${when} in the ${theme} theme has no serious or critical violations`, async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
        if (time) await page.addInitScript((now) => { Date.now = () => now; }, Date.parse(time));
        await page.goto(url);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(page.locator(".reveal:not(.is-visible)")).toHaveCount(0);
        // Let WebKit finish its first style pass before sampling colors. Under
        // parallel load mobile-webkit could be read mid-pass: axe saw its
        // built-in dark defaults (#ffffff text, #9e9eff links) on a light page
        // in 4 of 200 stress runs; with this wait 0 of 200 (Chromium 0 of 200
        // either way). The assertions below are unchanged.
        await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));
        const { violations } = await new AxeBuilder({ page }).analyze();
        for (const v of violations) {
          const tag = KNOWN.has(v.id) ? "KNOWN " : "";
          if (!KNOWN.has(v.id) && (v.impact === "serious" || v.impact === "critical")) continue;
          console.log(`AXE ${tag}${v.impact} ${theme} ${url} ${v.id}: ${v.help} (${v.nodes.length} nodes)`);
        }
        const blocking = violations
          .filter((v) => !KNOWN.has(v.id) && (v.impact === "serious" || v.impact === "critical"))
          .map((v) => `${v.impact} ${v.id}: ${v.help} -> ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
        expect(blocking).toEqual([]);
      });
    }
  }
});

// With the live scene the name stands on the drawn sky. Checked twice at three
// moments of a winter day in Bend, each in the theme that is furthest from the
// sky: by axe, which knows the sky only from --name-sky, and against the pixels
// that are really there. 4 PM on a phone once left dark letters on a dim sky.
test.describe("accessibility over the live scene", () => {
  test.use({ reducedMotion: "no-preference" });
  test.describe.configure({ timeout: 120_000 }); // drawn without a graphics card, a frame can take seconds

  for (const [when, time, theme] of [["at noon", "2026-12-28T20:00:00Z", "dark"], ["before sunset", "2026-12-29T00:00:00Z", "dark"], ["at night", "2026-12-29T06:00:00Z", "light"]]) {
    test(`the home page ${when} in the ${theme} theme: axe finds nothing serious, the name reads on the sky @no-wk`, async ({ page }) => {
      await page.addInitScript(([t, at]) => {
        const P = window.WebGL2RenderingContext.prototype, get = P.getParameter;
        P.getParameter = function (k) { return k === 0x9246 ? "Apple GPU" : get.call(this, k); };
        localStorage.setItem("theme", t);
        localStorage.setItem("terrain-quality", "low");
        localStorage.setItem("terrain-freeze", JSON.stringify({ y: 1, time: at }));
      }, [theme, time]);
      await page.goto("/");
      await page.waitForFunction(() => document.documentElement.dataset.world === "live", null, { timeout: 60_000 });
      const name = page.locator("#hero-name");
      await expect.poll(() => name.evaluate((el) => el.closest("[data-hero]").style.getPropertyValue("--name-sky")), { timeout: 30_000 }).toMatch(/^rgb/);
      // the entrance animations and the canvas fade
      await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect.target?.closest(".hero, .world")).length), { timeout: 30_000 }).toBe(0);

      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} ${n.any[0]?.data?.contrastRatio ?? ""}`).join(" | ")}`)).toEqual([]);

      // the sky where the letters are, without them
      const ink = await name.evaluate((el) => getComputedStyle(el).color);
      const { x, y, width, height } = await name.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().toJSON(); });
      await name.evaluate((el) => { el.style.visibility = "hidden"; });
      const shot = await page.screenshot({ clip: { x, y: y + height * 0.2, width, height: height * 0.6 } });
      const contrast = await page.evaluate(async ([bytes, css]) => {
        const img = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
        const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d");
        c.drawImage(img, 0, 0);
        const px = c.getImageData(0, 0, img.width, img.height).data, lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        const lum = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b), text = lum(...css.match(/\d+/g).map(Number)), all = [];
        for (let i = 0; i < px.length; i += 4) { const s = lum(px[i], px[i + 1], px[i + 2]); all.push((Math.max(text, s) + 0.05) / (Math.min(text, s) + 0.05)); }
        // a star or a peak's label may touch a letter: the lowest twentieth is left out
        return all.sort((a, b) => a - b)[Math.floor(all.length / 20)];
      }, [[...shot], ink]);
      expect(contrast).toBeGreaterThanOrEqual(3);
    });
  }
});
