// A headless Chromium whose clock and frames are driven from here (virtual
// time and begin-frame control): every frame of the page is drawn, however
// long the software renderer needs for it, as a fast graphics card would.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync } from "node:fs";
const PH = readFileSync(new URL("./ph.jpg", import.meta.url)).toString("base64");
const require = createRequire("/g/node/package.json");
const WebSocket = require("ws");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHELL = "/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell";
export async function launch(extra = []) {
  const p = spawn(SHELL, ["--no-sandbox", "--deterministic-mode", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--hide-scrollbars", "--mute-audio", "--font-render-hinting=none", "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--remote-debugging-port=0", "--user-data-dir=" + mkdtempSync("/tmp/hs-"), ...extra, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise((ok, no) => { let s = ""; p.stderr.on("data", (d) => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); p.on("exit", () => no(new Error("exit " + s.slice(-400)))); });
  const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 1 << 28 });
  await new Promise((r) => ws.on("open", r));
  let id = 0; const wait = new Map(), subs = new Set();
  ws.on("message", (m) => { const d = JSON.parse(m); if (d.id) { const w = wait.get(d.id); wait.delete(d.id); d.error ? w.no(new Error(w.method + ": " + d.error.message)) : w.ok(d.result); } else for (const s of subs) s(d); });
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { const i = ++id; wait.set(i, { ok, no, method }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  return { send, on: (f) => (subs.add(f), () => subs.delete(f)), close: () => { ws.close(); p.kill("SIGKILL"); } };
}
export async function openPage(b, { w, h, dpr = 1, mobile = false, scheme = "dark", reduced = false }) {
  const { browserContextId } = await b.send("Target.createBrowserContext");
  const { targetId } = await b.send("Target.createTarget", { url: "about:blank", browserContextId, width: w, height: h, enableBeginFrameControl: true });
  const { sessionId } = await b.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p) => b.send(m, p, sessionId);
  const logs = [];
  let expired = null;
  const off = b.on((d) => {
    if (d.sessionId !== sessionId) return;
    if (d.method === "Emulation.virtualTimeBudgetExpired" && expired) expired();
    if (d.method === "Fetch.requestPaused") S("Fetch.fulfillRequest", { requestId: d.params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "image/jpeg" }], body: PH }).catch(() => {});
    if (d.method === "Runtime.exceptionThrown") logs.push("exception " + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text).slice(0, 300));
    if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") logs.push("console " + d.params.args.map((a) => a.value || a.description).join(" ").slice(0, 300));
  });
  await S("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] }); // pictures live on another host: a stand-in
  await S("Page.enable"); await S("Runtime.enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dpr, mobile });
  if (mobile) await S("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await S("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }, ...(mobile ? [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] : [])] });
  await S("Emulation.setFocusEmulationEnabled", { enabled: true });
  let ticks = 0, base = 0;
  const page = {
    S, logs, t: 0,
    async start(url) {
      const r = await S("Emulation.setVirtualTimePolicy", { policy: "pause" });
      base = ticks = r.virtualTimeTicksBase;
      S("Page.navigate", { url }).catch(() => {});
    },
    // let the page's clock run ms, then draw one frame
    async step(ms, shot = null) {
      const done = new Promise((r) => (expired = r));
      await S("Emulation.setVirtualTimePolicy", { policy: "pauseIfNetworkFetchesPending", budget: ms, maxVirtualTimeTaskStarvationCount: 100000 });
      await done; expired = null;
      ticks += ms; page.t += ms;
      const r = await S("HeadlessExperimental.beginFrame", { frameTimeTicks: ticks, interval: ms, ...(shot ? { screenshot: shot } : { noDisplayUpdates: false }) });
      return r.screenshotData ? Buffer.from(r.screenshotData, "base64") : null;
    },
    eval: async (f, ...a) => { const r = await S("Runtime.evaluate", { expression: `(${f})(...${JSON.stringify(a)})`, returnByValue: true, awaitPromise: false }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; },
    init: (src) => S("Page.addScriptToEvaluateOnNewDocument", { source: src }),
    close: async () => { off(); await b.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {}); },
  };
  return page;
}
