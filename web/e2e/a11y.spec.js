import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "./fixtures.js";

const PAGES = ["/", "/posts", "/article/4"];

test.describe("accessibility (axe)", () => {
  // Reduced motion: .reveal sections are shown at once, so contrast is not
  // measured halfway through a fade.
  test.use({ reducedMotion: "reduce" });

  for (const theme of ["dark", "light"]) {
    for (const url of PAGES) {
      test(`${url} in the ${theme} theme has no serious or critical violations`, async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
        await page.goto(url);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(page.locator(".reveal:not(.is-visible)")).toHaveCount(0);
        const { violations } = await new AxeBuilder({ page }).analyze();
        for (const v of violations) {
          if (v.impact === "serious" || v.impact === "critical") continue;
          console.log(`AXE ${v.impact} ${theme} ${url} ${v.id}: ${v.help} (${v.nodes.length} nodes)`);
        }
        const blocking = violations
          .filter((v) => v.impact === "serious" || v.impact === "critical")
          .map((v) => `${v.impact} ${v.id}: ${v.help} -> ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
        expect(blocking).toEqual([]);
      });
    }
  }
});
