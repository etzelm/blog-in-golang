// Renders the static fallback images of the hero terrain with the real
// renderer in headless Chrome, plus the label anchors for the template.
//
//   cd blog && go run ./dev/cmd/terrain-demo -addr 127.0.0.1:8140 &
//   cd web && node scripts/terrain-snapshot.mjs http://127.0.0.1:8140 ../blog/public/terrain
//
// Needs Google Chrome (channel "chrome") and ffmpeg with libsvtav1 for AVIF.
// Output: static-{dark,light}-{wide,narrow}.avif, static-dark-wide.webp,
// static-labels.json. Re-run after changing the renderer, camera or data.
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [base = "http://127.0.0.1:8140", out = "../blog/public/terrain"] = process.argv.slice(2);
// layouts match the .terrain box in site.css: wide = the 72rem frame at
// --terrain-ratio 3.2, narrow = a 390 px phone at ratio 1.6
const layouts = { wide: { w: 1152, h: 360, grid: "main" }, narrow: { w: 390, h: 243.75, grid: "small" } };
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--ignore-gpu-blocklist"] });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "terrain-snap-"));
const labels = {};
try {
  for (const [name, l] of Object.entries(layouts)) {
    for (const theme of ["dark", "light"]) {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${base}/snap.html?w=${l.w}&h=${l.h}&dpr=2&theme=${theme}&grid=${l.grid}`);
      await page.waitForFunction(() => window.__snap, null, { timeout: 30000 });
      if (errors.length) throw new Error(errors.join("\n"));
      const snap = await page.evaluate(() => window.__snap);
      const png = path.join(tmp, `${theme}-${name}.png`);
      fs.writeFileSync(png, Buffer.from(snap.png.split(",")[1], "base64"));
      const avif = path.join(out, `static-${theme}-${name}.avif`);
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", png, "-c:v", "libsvtav1", "-crf", "30", "-pix_fmt", "yuv420p", "-frames:v", "1", avif]);
      if (theme === "dark" && name === "wide") fs.writeFileSync(path.join(out, "static-dark-wide.webp"), Buffer.from(snap.webp.split(",")[1], "base64"));
      if (theme === "dark") labels[name] = snap.labels;
      console.log(name, theme, "gl2", snap.gl2, "avif", fs.statSync(avif).size, "B");
      await page.close();
    }
  }
  fs.writeFileSync(path.join(out, "static-labels.json"), JSON.stringify(labels, null, 2) + "\n");
} finally {
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
