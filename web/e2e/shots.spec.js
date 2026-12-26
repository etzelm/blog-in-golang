// Opt-in: SHOTS=1 runs only this spec (see playwright.config.js). It saves
// full-page screenshots for visual review. Remote images are stubbed with a
// flat grey tile, so only layout and colour are meaningful.
import { test, GRAY_PNG } from "./fixtures.js";

test.skip(process.env.SHOTS !== "1", "set SHOTS=1 to take screenshots");
test.use({ reducedMotion: "reduce" });

const PAGES = [
  ["home", "/"],
  ["posts", "/posts"],
  ["article-4", "/article/4"],
];

for (const theme of ["dark", "light"]) {
  for (const [name, url] of PAGES) {
    test(`${name} ${theme}`, async ({ page }, testInfo) => {
      await page.route(
        (u) => u.hostname === "files.mitchelletzel.com",
        (route) =>
          route.request().resourceType() === "image"
            ? route.fulfill({ status: 200, contentType: "image/png", body: GRAY_PNG })
            : route.fulfill({ status: 204, body: "" }),
      );
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      await page.locator(".reveal:not(.is-visible)").first().waitFor({ state: "detached" }).catch(() => {});
      await page.screenshot({
        path: `shots/${testInfo.project.name.replace(/^shots-/, "")}-${name}-${theme}.png`,
        fullPage: true,
        scale: "css", // the mobile home page is too tall at 3x (WebKit caps at 32767 px)
      });
    });
  }
}
