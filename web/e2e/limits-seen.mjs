// When a visitor sees the page, for the limits gate (limits.mjs). Lighthouse
// works its times out from the downloads and the scripts' work, so it misses
// text that a script holds back with a timer. This opens the page on a line as
// slow as Lighthouse's own and watches.
import { textAt } from "./limits-judge.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LINE = { mobile: { latency: 150, kbits: 1638.4 }, desktop: { latency: 40, kbits: 10240 } };

// Runs in the page before its own scripts: the largest paint, and how many
// letters of the main text show in the first screen, ten times a second.
function watch() {
  const v = (window.__shown = { lcp: null, text: [] });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) v.lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
  setInterval(() => {
    const main = document.querySelector("main"); let n = 0;
    if (main) for (const w = document.createTreeWalker(main, NodeFilter.SHOW_TEXT); w.nextNode(); ) {
      const s = w.currentNode.data.trim(), p = w.currentNode.parentElement;
      if (!s || !p.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const r = p.getBoundingClientRect();
      if (r.width && r.height && r.top < innerHeight && r.bottom > 0) n += s.length;
    }
    if (n !== (v.text.at(-1) || [0, 0])[1]) v.text.push([performance.now(), n]);
  }, 100);
}

/** One first visit: the largest paint and the main text, in ms after the click. */
export async function seen(browser, url, form, screen) {
  const context = await browser.newContext(screen);
  try {
    await context.addInitScript(watch);
    const page = await context.newPage(), cdp = await context.newCDPSession(page), { latency, kbits } = LINE[form];
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency, downloadThroughput: (kbits * 1024) / 8, uploadThroughput: (kbits * 1024) / 16 });
    await page.goto(url, { waitUntil: "load" });
    await sleep(6000);
    const v = await page.evaluate(() => window.__shown);
    return { "lcp seen": v.lcp, "text seen": textAt(v.text) };
  } finally { await context.close(); }
}
