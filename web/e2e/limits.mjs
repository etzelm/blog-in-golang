// The limits gate: Lighthouse on every page type, phone and desktop, plus page
// weight, memory and processor use at rest, checked against limits.json.
// Runs in the e2e image, offline, after the browser tests:
//   LIMITS=1 bash web/e2e/run.sh
// Exit 1 when a limit is missed or a page cannot be measured. The middle of
// `runs` runs counts, so one slow run on a busy machine does not decide (weight,
// memory and rest are measured again only after a miss).
// Not covered: the scene shows its still picture here, because the image has no
// graphics card; and pictures on files.mitchelletzel.com weigh nothing, because
// the container has no network.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import lighthouse, { desktopConfig } from "lighthouse";
import { judge, median } from "./limits-judge.mjs";

const { runs, pages, limits } = JSON.parse(readFileSync(new URL("./limits.json", import.meta.url)));
const appDir = process.env.APP_DIR || "/app", site = "http://127.0.0.1:8080", port = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(`${appDir}/blog-in-golang`, { cwd: appDir, stdio: "ignore", env: { ...process.env, PORT: "8080", WEATHER: "fixtures", PR_COUNT: "off" } });
const browser = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
let bad = 0;
try {
  for (let i = 0; ; i++) { if (await fetch(site + "/healthz").then((r) => r.ok, () => false)) break; if (i > 150) throw new Error("the server did not start"); await sleep(200); }
  const finder = await browser.newPage();
  await finder.goto(site + "/posts");
  const first = (sel) => finder.locator(sel).first().evaluate((a) => new URL(a.href).pathname);
  const paths = { ...pages, category: await first('a[href^="/category/"]'), article: await first('a[href^="/article/"]') };
  await finder.close();

  for (const [page, path] of Object.entries(paths)) for (const form of ["mobile", "desktop"]) {
    const rows = [];
    for (let n = 0; n < runs; n++) {
      const { lhr } = await lighthouse(site + path, { port, logLevel: "error", onlyCategories: ["performance", "accessibility", "best-practices", "seo"] }, form === "desktop" ? desktopConfig : undefined);
      if (lhr.runtimeError) throw new Error(`${page} ${form}: ${lhr.runtimeError.code}`);
      const num = (k) => lhr.audits[k].numericValue;
      const row = { lcp: num("largest-contentful-paint"), cls: num("cumulative-layout-shift"), tbt: num("total-blocking-time") };
      for (const [k, c] of Object.entries(lhr.categories)) row[k] = c.score === null ? null : Math.round(c.score * 100);
      rows.push(row);
    }
    const got = Object.fromEntries(Object.keys(rows[0]).map((k) => [k, median(rows.map((r) => r[k]))]));
    const uses = [await use(path, form)];
    while (uses.length < runs && judge(limits, page, form, { ...got, ...uses[0] }).some((r) => !r.ok && r.name in uses[0])) uses.push(await use(path, form));
    for (const k of Object.keys(uses[0])) got[k] = median(uses.map((u) => u[k]));
    for (const r of judge(limits, page, form, got)) { if (!r.ok) bad++; console.log(`${r.ok ? "ok  " : "MISS"} ${`${page} ${form}`.padEnd(17)} ${r.name.padEnd(15)} ${String(r.got).padStart(7)}  limit ${r.limit}`); }
  }
} finally {
  await browser.close();
  server.kill();
}
console.log(bad ? `limits: ${bad} missed` : "limits: all met");
process.exit(bad ? 1 : 0);

// A first visit with an empty cache: bytes on the wire until the page is still,
// then the heap after a clean-up and the main thread's share of ten seconds at rest.
async function use(path, form) {
  const context = await browser.newContext(form === "mobile" ? { viewport: { width: 412, height: 823 }, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true } : { viewport: { width: 1350, height: 940 } });
  const page = await context.newPage(), cdp = await context.newCDPSession(page), types = new Map();
  let weight = 0, js = 0;
  await cdp.send("Network.enable"); await cdp.send("Performance.enable");
  cdp.on("Network.responseReceived", (e) => types.set(e.requestId, e.type));
  cdp.on("Network.loadingFinished", (e) => { weight += e.encodedDataLength; if (types.get(e.requestId) === "Script") js += e.encodedDataLength; });
  await page.goto(site + path, { waitUntil: "load" });
  await sleep(6000);
  await cdp.send("HeapProfiler.collectGarbage");
  const metric = async (n) => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === n).value;
  const heap = (await metric("JSHeapUsedSize")) / 2 ** 20, busy = await metric("TaskDuration"), t0 = performance.now();
  await sleep(10000);
  const rest = ((await metric("TaskDuration")) - busy) / ((performance.now() - t0) / 1000) * 100;
  await context.close();
  return { weight: weight / 1024, js: js / 1024, heap, rest };
}
