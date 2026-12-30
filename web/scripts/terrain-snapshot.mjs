// Renders the static stills of the home page world (one per section shot,
// dark and light, desktop and phone) with the real renderer in headless
// Chrome. They are the page for visitors without WebGL, JS or with reduced
// motion.
//
//   cd blog && go run ./dev/cmd/terrain-demo -addr 127.0.0.1:8140 &
//   cd web && node scripts/terrain-snapshot.mjs http://127.0.0.1:8140 ../blog/public/terrain/stills
//
// ONLY=hero,about limits the sections and THEMES=dark the themes. The dark stills
// show the real sky over Bend for the time in world-snap.js (skyMs).
//
// Needs Google Chrome (channel "chrome"; SOFTWARE=1 uses Chromium without a
// graphics card instead) and ffmpeg with libsvtav1.
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [base = "http://127.0.0.1:8140", out = "../blog/public/terrain/stills"] = process.argv.slice(2);
// shot name per section; the work section uses the summit (newest job) shot
const shots = { hero: "hero", featured: "featured", education: "education", about: "about", experience: "climb-8", skills: "skills", writing: "writing" };
const sizes = { wide: { w: 1600, h: 900, crf: 36 }, narrow: { w: 720, h: 1280, crf: 38 } };
fs.mkdirSync(out, { recursive: true });
// SOFTWARE=1 draws without a graphics card, in Playwright's own Chromium
const soft = process.env.SOFTWARE === "1";
const browser = await chromium.launch(soft ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] } : { channel: "chrome", args: ["--use-angle=metal", "--ignore-gpu-blocklist"] });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "world-snap-"));
try {
  const only = process.env.ONLY ? process.env.ONLY.split(",") : null;
  for (const [section, shot] of Object.entries(shots)) {
    if (only && !only.includes(section)) continue;
    for (const [size, s] of Object.entries(sizes)) {
      for (const theme of process.env.THEMES ? process.env.THEMES.split(",") : ["dark", "light"]) {
        const page = await browser.newPage({ viewport: { width: 1700, height: 1400 } });
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto(`${base}/world-snap.html?w=${s.w}&h=${s.h}&theme=${theme}&shot=${shot}`);
        await page.waitForFunction(() => window.__snap, null, { timeout: 60000 });
        if (errors.length) throw new Error(errors.join("\n"));
        const snap = await page.evaluate(() => window.__snap);
        const png = path.join(tmp, `${section}-${size}-${theme}.png`);
        fs.writeFileSync(png, Buffer.from(snap.png.split(",")[1], "base64"));
        const avif = path.join(out, `${section}-${size}-${theme}.avif`);
        execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", png, "-c:v", "libsvtav1", "-crf", String(s.crf), "-pix_fmt", "yuv420p", "-frames:v", "1", avif]);
        if (section === "hero" && size === "wide" && theme === "dark") fs.writeFileSync(path.join(out, "hero-wide-dark.webp"), Buffer.from(snap.webp.split(",")[1], "base64"));
        console.log(section, size, theme, fs.statSync(avif).size, "B");
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
