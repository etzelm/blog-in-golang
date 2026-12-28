// Test stand-in for Safari: opens one address in Playwright's WebKit (or
// Chromium with KIT_FAKE_ENGINE=chromium) and leaves when the page is done.
import { createRequire } from "node:module";
const pw = createRequire((process.env.FAKE_PW || "/home/claude/pw") + "/x.js")("playwright");
const [, form, url] = process.argv.slice(2), engine = process.env.KIT_FAKE_ENGINE || "webkit", state = process.env.FAKE_STATE;
const device = { desktop: { viewport: { width: 900, height: 600 } }, iphone: { viewport: { width: 402, height: 714 }, isMobile: true, hasTouch: true }, ipad: { viewport: { width: 834, height: 1124 }, hasTouch: true } }[form];
const c = await pw[engine].launchPersistentContext(`${state}/profile-${form}`, { ...device, args: engine === "chromium" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--no-sandbox"] : [] });
await c.addInitScript(() => { for (const k of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[k] = () => {}; const g = WebGL2RenderingContext.prototype.getParameter; WebGL2RenderingContext.prototype.getParameter = function (x) { const v = g.call(this, x); return typeof v === "string" && /swiftshader|llvmpipe/i.test(v) ? "Some GPU" : v; }; });
const p = c.pages()[0] || (await c.newPage());
p.on("pageerror", (e) => console.log("pageerror", String(e)));
await p.goto(url).catch((e) => console.log(String(e)));
const t0 = Date.now(); let left = false; p.on("close", () => { left = true; });
while (!left && Date.now() - t0 < 200000 && p.url() !== "about:blank") await new Promise((r) => setTimeout(r, 1000));
console.log("done", form, Date.now() - t0, p.isClosed() ? "closed itself" : p.url());
await c.close(); process.exit(0);
