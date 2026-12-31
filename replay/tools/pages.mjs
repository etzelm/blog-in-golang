// The site's other pages (no scene): pages.mjs BASE OUT. Every page type by window, theme and engine, pairs covered.
import { createRequire } from "node:module"; import fs from "node:fs";
const require = createRequire("/g/node/package.json"), pw = require("playwright");
const [, , BASE, OUT] = process.argv; fs.mkdirSync(OUT, { recursive: true });
const V = { phone: [390, 844, 1], land: [844, 390, 1], tablet: [820, 1180, 1], short: [1280, 665, 0], laptop: [1440, 900, 0], wide: [2560, 1080, 0] };
const P = { posts: "/posts", article: "/article/4", contact: "/contact", missing: "/nothing-here", article3: "/article/3" };
const E = ["chromium", "webkit", "firefox"], T = ["dark", "light"]; let n = 0; const out = [];
for (const [pi, p] of Object.keys(P).entries()) for (const [vi, v] of Object.keys(V).entries()) out.push({ p, v, e: E[(pi + vi) % 3], t: T[(pi + vi + (vi > 2)) % 2] });
for (const e of E) { const b = await pw[e].launch();
  for (const c of out.filter((c) => c.e === e)) { const [w, h, m] = V[c.v];
    const x = await b.newContext({ viewport: { width: w, height: h }, colorScheme: c.t, ...(m && e !== "firefox" ? { isMobile: true, hasTouch: true } : {}) });
    await x.route((u) => u.hostname !== "127.0.0.1", (r) => r.request().resourceType() === "image" ? r.fulfill({ contentType: "image/jpeg", path: "/tools/ph.jpg" }) : r.fulfill({ status: 204, body: "" }));
    const q = await x.newPage(); await q.goto(BASE + P[c.p]).catch(() => {}); await q.waitForTimeout(900);
    const id = `p${String(++n).padStart(2, "0")}-${c.p}-${c.v}-${c.e}-${c.t}`; await q.screenshot({ path: `${OUT}/${id}-a.jpg`, type: "jpeg", quality: 82 });
    const H = await q.evaluate(() => document.documentElement.scrollHeight); let k = 0;
    for (const y of [h * 0.9, H / 2, H]) { await q.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y); await q.waitForTimeout(900); await q.screenshot({ path: `${OUT}/${id}-${"bcd"[k++]}.jpg`, type: "jpeg", quality: 82 }); }
    await x.close(); }
  await b.close(); }
console.log(n); process.exit(0);
