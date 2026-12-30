// Chaos walk for the dev preview only (round 5, layer 4 weather).
//
//   node blog/dev/chaos/walk.mjs <server-binary> <out-dir> [scenario ...]
//
// <server-binary> must be built with the chaos tag:
//   (cd blog && go build -tags chaos -o /tmp/blog-chaos .)
// For each scenario the script starts that binary on 127.0.0.1:$CHAOS_PORT
// (default 8146) with ENV_NAME=dev, WEATHER=live, UPSTREAM_CHAOS=<scenario>
// and its own copy of the weather cache ($CHAOS_CACHE, entries made due so
// the upstream layer must ask again), loads the home page in headless Chrome,
// and records: what the page showed (screenshot, data-world-wx, readout),
// /api/weather status and answer time (5 requests), and the blog_upstream_*
// lines of /metrics. Every scenario sets UPSTREAM_CHAOS_REPLAY=$CHAOS_SAMPLES,
// so the injector answers from saved responses and nothing reaches NOAA.
// Output: <out-dir>/<scenario>.png, <out-dir>/results.json, <out-dir>/table.md.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const [bin, out, ...only] = process.argv.slice(2);
if (!bin || !out) {
  console.error("usage: node walk.mjs <server-binary> <out-dir> [scenario ...]");
  process.exit(2);
}
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
const require = createRequire(path.join(ROOT, "web/package.json"));
const { chromium } = require("playwright-core");
const PORT = Number(process.env.CHAOS_PORT || 8146);
const BASE = `http://127.0.0.1:${PORT}`;
const SAMPLES = process.env.CHAOS_SAMPLES;
const CACHE = process.env.CHAOS_CACHE;
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// fixtures only: the walk must never reach DynamoDB or S3
if (!process.env.ARTICLES_FIXTURE || !process.env.LISTINGS_FIXTURE_DIR) {
  console.error("set ARTICLES_FIXTURE and LISTINGS_FIXTURE_DIR (the walk never talks to AWS)");
  process.exit(2);
}
if (!SAMPLES || !CACHE) {
  console.error("set CHAOS_SAMPLES (saved upstream responses) and CHAOS_CACHE (a weather cache dir to copy)");
  process.exit(2);
}
// name -> UPSTREAM_CHAOS value; "cold" scenarios start without a cache copy.
// Every scenario runs with UPSTREAM_CHAOS_REPLAY=$CHAOS_SAMPLES (saved bodies
// in the weather cache layout), so nothing reaches NOAA.
const SCENARIOS = {
  baseline: { env: "*:latency=0s" },
  "nws-obs-503": { env: "nws-obs:status=503" },
  "nws-obs-429": { env: "nws-obs:status=429" },
  "nws-grid-down": { env: "nws-grid:error=1" },
  "radar-down": { env: "mrms-list:error=1;mrms-ral:error=1;mrms-pflag:error=1" },
  "radar-corrupt": { env: "mrms-ral:corrupt=1;mrms-pflag:corrupt=1" },
  "all-slow-3s": { env: "*:latency=3s" },
  "all-hang": { env: "*:hang=1" },
  "all-reset": { env: "*:reset=1" },
  "half-errors": { env: "*:error=0.5" },
  "cold-all-down": { env: "*:error=1", cold: true },
  "cold-baseline": { env: "*:latency=0s", cold: true },
};
const names = only.length ? only : Object.keys(SCENARIOS);
fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function copyCache(dst, cold) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  if (cold) return;
  for (const f of fs.readdirSync(CACHE)) {
    const src = path.join(CACHE, f);
    if (f.endsWith(".json")) {
      // make every entry due: the upstream layer must try upstream again
      const m = JSON.parse(fs.readFileSync(src, "utf8"));
      m.fresh_until = "2000-01-01T00:00:00Z";
      fs.writeFileSync(path.join(dst, f), JSON.stringify(m));
    } else if (!f.endsWith(".lock")) fs.copyFileSync(src, path.join(dst, f));
  }
  // drop the cached radar objects, so the object fetch (and its faults) runs
  for (const f of fs.readdirSync(dst)) if (/^mrms-(ral|pflag)--/.test(f)) fs.rmSync(path.join(dst, f));
}

async function startServer(name, sc) {
  const cache = path.join(out, "cache-" + name);
  copyCache(cache, sc.cold);
  const log = fs.openSync(path.join(out, name + ".server.log"), "w");
  const p = spawn(bin, [], {
    cwd: path.join(ROOT, "blog"),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(PORT), ENV_NAME: "dev", WEATHER: "live", PR_COUNT: "off", WEATHER_CACHE_DIR: cache, UPSTREAM_CHAOS: sc.env, UPSTREAM_CHAOS_REPLAY: SAMPLES, ARTICLES_FIXTURE: process.env.ARTICLES_FIXTURE, LISTINGS_FIXTURE_DIR: process.env.LISTINGS_FIXTURE_DIR },
    stdio: ["ignore", log, log],
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + "/healthz")).ok) return p; } catch (e) { /* not up yet */ }
    await sleep(100);
  }
  p.kill();
  throw new Error("server did not start for " + name);
}

async function timedWeather() {
  const t = [];
  let status = 0, body = null;
  for (let i = 0; i < 5; i++) {
    const a = performance.now();
    const r = await fetch(BASE + "/api/weather");
    body = await r.text();
    t.push(performance.now() - a);
    status = r.status;
    await sleep(200);
  }
  let snap = {};
  try { snap = JSON.parse(body); } catch (e) { snap = { status: "not json" }; }
  return { status, maxMs: Math.max(...t), firstMs: t[0], wx: snap.status, reason: snap.reason || "" };
}

const metricLines = async () => (await (await fetch(BASE + "/metrics")).text()).split("\n").filter((l) => /^blog_upstream_(calls|errors|chaos)/.test(l));

const results = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
try {
  for (const name of names) {
    const sc = SCENARIOS[name];
    if (!sc) { console.error("unknown scenario " + name); continue; }
    const srv = await startServer(name, sc);
    const rec = { name, chaos: sc.env, cold: !!sc.cold, load1: (await import("node:os")).loadavg()[0].toFixed(1) };
    try {
      rec.endpoint = await timedWeather();
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(BASE + "/", { waitUntil: "load" });
      await page.waitForFunction(() => ["live", "static"].includes(document.documentElement.dataset.world), null, { timeout: 60000 }).catch(() => {});
      await page.waitForFunction(() => { const v = document.querySelector("[data-hero]").dataset.worldWx; return document.documentElement.dataset.world === "static" || (v && v !== "loading"); }, null, { timeout: 30000 }).catch(() => {});
      await sleep(1500);
      rec.page = await page.evaluate(() => {
        const h = document.querySelector("[data-hero]").dataset;
        const r = document.querySelector("[data-world-wx-text]");
        return { world: document.documentElement.dataset.world, reason: document.documentElement.dataset.worldReason, wx: h.worldWx, readout: r && !r.hidden ? r.textContent.replace(/\s+/g, " ").trim() : "(hidden)", name: !!document.querySelector("h1#hero-name") };
      });
      rec.pageErrors = errors;
      await page.screenshot({ path: path.join(out, name + ".png") });
      await page.close();
      rec.metrics = await metricLines();
    } catch (e) {
      rec.error = String(e.message || e);
    } finally {
      srv.kill("SIGTERM");
      await sleep(500);
    }
    results.push(rec);
    console.log(name, JSON.stringify({ endpoint: rec.endpoint, page: rec.page, error: rec.error }));
  }
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(out, "results.json"), JSON.stringify(results, null, 2));
const sum = (lines, re) => lines.filter((l) => re.test(l)).reduce((a, l) => a + Number(l.split(" ").pop()), 0);
const rows = results.map((r) => {
  // load next to every timing (the Studio is shared)
  const m = r.metrics || [];
  return `| ${r.name} | \`${r.chaos}\`${r.cold ? " (cold)" : ""} | ${r.load1} | ${r.endpoint ? `${r.endpoint.status} ${r.endpoint.wx}${r.endpoint.reason ? " " + r.endpoint.reason : ""}, first ${r.endpoint.firstMs.toFixed(0)} ms, max ${r.endpoint.maxMs.toFixed(0)} ms` : r.error} | ${r.page ? `${r.page.world}, wx ${r.page.wx}, readout ${r.page.readout}` : "-"} | ${sum(m, /^blog_upstream_calls_total/)} | ${sum(m, /^blog_upstream_errors_total/)} | ${sum(m, /^blog_upstream_chaos_injected_total/)} | ${(r.pageErrors || []).length} | ${r.name}.png |`;
});
fs.writeFileSync(path.join(out, "table.md"), ["| scenario | UPSTREAM_CHAOS | load1 | /api/weather | page showed | upstream calls | upstream errors | faults injected | page errors | screenshot |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |", ...rows].join("\n") + "\n");
