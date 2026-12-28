// Shared helpers: commands with time limits, the front window, the local proxy.
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib"; import crypto from "node:crypto";
import { execFile } from "node:child_process"; import { fileURLToPath } from "node:url";
export const KIT = path.dirname(fileURLToPath(import.meta.url));
export const MAC = process.platform === "darwin" || !!process.env.KIT_FAKE_MAC;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const median = (a) => { const s = a.filter((x) => typeof x === "number").sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };

// a command with a time limit; never throws
export const sh = (cmd, args, o = {}) => new Promise((done) => {
  execFile(cmd, args, { timeout: 60000, killSignal: "SIGKILL", maxBuffer: 1 << 27, ...o }, (e, out, err) => done({ ok: !e, code: e ? (e.code ?? "stopped") : 0, out: String(out || ""), err: String(err || (e && e.message) || "") }));
});

// ---- the front window. No Apple Events: they would raise a permission prompt.
export async function front() {
  const asn = (await sh("lsappinfo", ["front"], { timeout: 5000 })).out.trim();
  if (!asn) return { name: null, pid: null };
  const [n, p] = await Promise.all([sh("lsappinfo", ["info", "-only", "name", asn], { timeout: 5000 }), sh("lsappinfo", ["info", "-only", "pid", asn], { timeout: 5000 })]);
  const name = n.out.match(/^\s*"([^"=]+)"\s+ASN/m) || n.out.match(/"(?:LSDisplayName|name)"\s*=\s*"([^"]+)"/), pid = p.out.match(/"?\bpid"?\s*=\s*(\d+)/);
  return { name: name ? name[1] : null, pid: pid ? +pid[1] : null };
}
export const raise = (pid) => sh("osascript", ["-l", "JavaScript", "-e", `ObjC.import("AppKit"); var a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(pid)}); if (a) a.activateWithOptions(3);`], { timeout: 5000 });
export const locked = async () => /CGSSessionScreenIsLocked"?\s*=\s*(Yes|1|true)/i.test((await sh("ioreg", ["-n", "Root", "-d", "1", "-w", "0"], { timeout: 5000 })).out);
// seconds since anyone touched the keyboard, mouse or trackpad; null when unknown
export async function idleSeconds() { const m = (await sh("ioreg", ["-r", "-c", "IOHIDSystem", "-d", "1", "-w", "0"], { timeout: 5000 })).out.match(/"HIDIdleTime"\s*=\s*(\d+)/); return m ? +m[1] / 1e9 : null; }
// How much of a program's biggest window lies under other programs' windows, 0
// to 1. From the system's window list, which gives places and owners (no names,
// no pictures) without a permission. 1: not on the screen. null: no list.
export async function covered(pid) {
  const r = await sh("osascript", ["-l", "JavaScript", "-e", 'ObjC.import("CoreGraphics"); var l = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0))); JSON.stringify(l.map(function (w) { var b = w.kCGWindowBounds; return [w.kCGWindowOwnerPID, w.kCGWindowLayer, w.kCGWindowAlpha, b.X, b.Y, b.Width, b.Height]; }))'], { timeout: 8000 });
  let l; try { l = JSON.parse(r.out).filter((w) => w.length === 7 && w.every((n) => typeof n === "number")); } catch (e) { return null; }
  if (!r.ok || !l.length) return null;
  l = l.filter((w) => w[1] === 0 && w[2] > 0.05 && w[5] > 40 && w[6] > 40); // ordinary windows, front to back
  const own = l.filter((w) => w[0] === pid).sort((a, b) => b[5] * b[6] - a[5] * a[6])[0]; if (!own) return 1;
  const over = l.slice(0, l.indexOf(own)).filter((w) => w[0] !== pid); let hit = 0;
  for (let i = 0; i < 400; i++) { const x = own[3] + own[5] * ((i % 20) + 0.5) / 20, y = own[4] + own[6] * (Math.floor(i / 20) + 0.5) / 20; if (over.some((w) => x >= w[3] && x < w[3] + w[5] && y >= w[4] && y < w[4] + w[6])) hit++; }
  return hit / 400;
}

// Clean samples only. A sample counts when at every look (each 2 s, the first
// and the last moment included) its window was in front, or another program was
// active but covered at most a tenth of it. Otherwise it is thrown away and taken
// again, three tries in all. The window is brought forward only when nobody has
// touched the Mac for 5 s, after waiting up to 30 s for that, and only a few
// times a part: whoever uses the Mac wins.
export function windowGuard({ pid, forward, raises = 4, log = () => {} }) {
  const look = async () => {
    const p = await pid(), f = await front(); if (!p) return "gone"; if (f.pid === p) return "in front";
    const c = await covered(p); if (c !== null) return c <= 0.1 ? "uncovered" : "covered";
    return f.pid === null ? "unknown" : "behind";
  };
  const fine = (s) => s === "in front" || s === "uncovered";
  const ready = async () => {
    if (await locked()) return "locked";
    let s = await look(); if (fine(s)) return s;
    for (let i = 0; i < 15; i++) { const idle = await idleSeconds(); if (idle === null || idle >= 5) break; await sleep(2000); }
    const idle = await idleSeconds(); s = await look();
    if (!fine(s) && raises > 0 && (idle === null || idle >= 5)) { raises--; log(`bringing the window forward, ${raises} more times at most`); await forward(); await sleep(4000); s = await look(); }
    return s;
  };
  const watch = () => {
    const seen = {}; let over = false; const one = async () => { const s = await look(); seen[s] = (seen[s] || 0) + 1; };
    const loop = (async () => { while (!over) { await one(); for (let i = 0; i < 8 && !over; i++) await sleep(250); } await one(); })();
    return async () => { over = true; await loop; return { looks: seen, clean: Object.keys(seen).every(fine) }; };
  };
  const sample = async (what, take, tries = 3) => {
    const all = []; let value = null;
    for (let t = 1; t <= tries; t++) {
      if ((await ready()) === "locked") { all.push({ locked: 1 }); if (value === null) value = await take(t); break; }
      const stop = watch(); value = await take(t); const w = await stop(); all.push(w.looks); log(`${what}, try ${t}: ${w.clean ? "clean" : "not clean"} ${JSON.stringify(w.looks)}`);
      if (w.clean) return { value, window: { clean: true, window: w.looks.uncovered ? "not covered" : "in front", tries: t, looks: all } };
    }
    const kinds = new Set(all.flatMap(Object.keys)), why = kinds.has("locked") ? "the screen was locked" : kinds.has("covered") || kinds.has("behind") ? "another window was in front" : "could not tell what was in front";
    return { value, window: { clean: false, window: why, tries: all.length, looks: all } };
  };
  return { ready, watch, sample };
}
// Only on a Mac with windows (or in a test that asks for it).
export const GUARD = MAC && (!process.env.HEADLESS || !!process.env.KIT_FAKE_WINDOWS);
export const chromeGuard = (browser, log) => (GUARD ? windowGuard({ pid: async () => browser.process() && browser.process().pid, forward: async () => { const p = (await browser.pages()).pop(); if (p) await p.bringToFront().catch(() => {}); await raise(browser.process().pid); }, log }) : null);

// graphics memory in use by the whole Mac, in bytes (Apple graphics report it without sudo)
export async function gpuBytes() {
  const m = [...(await sh("ioreg", ["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"], { timeout: 5000 })).out.matchAll(/"In use system memory"\s*=\s*(\d+)/g)];
  return m.length ? Math.max(...m.map((x) => +x[1])) : null;
}

// ---- a proxy on 127.0.0.1, on a port nobody used before, so Safari has nothing
// stored for it and the first load is a cold one. It adds one script to the home page.
export async function proxy(upPort, { probe = true } = {}) {
  const token = crypto.randomBytes(12).toString("hex"), got = new Map(), waiting = new Map();
  const probeText = fs.readFileSync(path.join(KIT, "probe.js"), "utf8").trim().replace(/;$/, "");
  const script = fs.readFileSync(path.join(KIT, "inject.js"), "utf8").replace("__CFG__", () => JSON.stringify({ token, probe })).replace("__PROBE__", () => (probe ? probeText : "0"));
  const server = http.createServer((req, res) => {
    const p = req.url.split("?")[0];
    if (p === `/__kit/${token}.js`) { res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }); return res.end(script); }
    if (p === `/__kit/${token}` && req.method === "POST") {
      let b = "", big = false;
      req.on("data", (c) => { b += c; if (b.length > 4e6) { big = true; req.destroy(); } });
      return req.on("end", () => { res.end("ok"); if (big) return; let v; try { v = JSON.parse(b); } catch (e) { return; } got.set(v.label, v); const w = waiting.get(v.label); if (w) w(v); });
    }
    const home = p === "/" && req.method === "GET", headers = { ...req.headers, host: `127.0.0.1:${upPort}` };
    // cookies don't know about ports: whatever Safari holds for 127.0.0.1 stays out of the site
    delete headers.cookie; delete headers.authorization;
    if (home) { headers["accept-encoding"] = "identity"; delete headers["if-none-match"]; delete headers["if-modified-since"]; }
    const up = http.request({ host: "127.0.0.1", port: upPort, method: req.method, path: req.url, headers }, (r) => {
      delete r.headers["set-cookie"];
      if (!home || !/text\/html/.test(r.headers["content-type"] || "")) { res.writeHead(r.statusCode, r.headers); return r.pipe(res); }
      const parts = []; r.on("data", (c) => parts.push(c)); r.on("end", () => {
        const at = `<script src="/__kit/${token}.js" defer></script>`, t = Buffer.concat(parts).toString("utf8"), i = t.toLowerCase().lastIndexOf("</body>");
        let body = Buffer.from(i < 0 ? t + at : t.slice(0, i) + at + t.slice(i));
        const h = { ...r.headers }; for (const k of ["content-length", "etag", "last-modified", "content-encoding", "transfer-encoding"]) delete h[k];
        if (/\bgzip\b/.test(req.headers["accept-encoding"] || "")) { body = zlib.gzipSync(body); h["content-encoding"] = "gzip"; }
        h["content-length"] = body.length; res.writeHead(r.statusCode, h); res.end(body);
      });
    });
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  await new Promise((r, no) => { server.on("error", no); server.listen(0, "127.0.0.1", r); });
  return {
    url: (label) => `http://127.0.0.1:${server.address().port}/?kit=${label}`,
    wait: (label, ms) => new Promise((r) => { if (got.has(label)) return r(got.get(label)); const t = setTimeout(() => { waiting.delete(label); r(null); }, ms); waiting.set(label, (v) => { clearTimeout(t); r(v); }); }),
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

// The longest main-thread tasks of a trace and the functions they spent their
// time in, from the trace's processor samples: time inside a function with
// everything it calls, then the time of its own lines alone. Times as they ran
// here: Lighthouse counts them four times over for a phone, so 12.5 ms is "long".
export function longTasks(trace, site, top = 10) {
  const ev = trace.traceEvents || [], nodes = new Map(), hits = [], profiles = new Map();
  for (const e of ev) {
    const d = e.args && e.args.data, key = `${e.pid}:${e.id}`; if (!d) continue;
    if (e.name === "Profile") profiles.set(key, { at: d.startTime, tid: e.tid });
    if (e.name !== "ProfileChunk" || !d.cpuProfile) continue;
    const p = profiles.get(key); if (!p) continue;
    for (const n of d.cpuProfile.nodes || []) nodes.set(`${key}:${n.id}`, { f: n.callFrame, up: n.parent === undefined ? null : `${key}:${n.parent}` });
    (d.cpuProfile.samples || []).forEach((id, i) => { p.at += (d.timeDeltas || [])[i] || 0; hits.push({ ts: p.at, tid: p.tid, pid: e.pid, node: `${key}:${id}`, us: 0 }); });
  }
  hits.sort((a, b) => a.pid - b.pid || a.tid - b.tid || a.ts - b.ts);
  hits.forEach((h, i) => { const n = hits[i + 1]; h.us = n && n.pid === h.pid && n.tid === h.tid ? Math.max(0, n.ts - h.ts) : 0; });
  const nameOf = (f) => `${f.functionName || "(unnamed)"}${f.url ? ` ${f.url.replace(site, "").split("?")[0].split("/").pop()}:${f.lineNumber + 1}` : ""}`;
  const best = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n, us]) => `${n} ${Math.round(us / 1000)} ms`);
  const threads = new Set([...profiles.entries()].map(([k, p]) => `${k.split(":")[0]}:${p.tid}`)), origin = Math.min(...hits.map((h) => h.ts));
  return ev.filter((e) => e.name === "RunTask" && e.dur > 12500 && threads.has(`${e.pid}:${e.tid}`)).sort((a, b) => b.dur - a.dur).slice(0, top).map((t) => {
    const inside = new Map(), own = new Map();
    for (const h of hits) {
      if (h.pid !== t.pid || h.tid !== t.tid || h.ts < t.ts || h.ts > t.ts + t.dur) continue;
      const seen = new Set(); let n = nodes.get(h.node); if (n) own.set(nameOf(n.f), (own.get(nameOf(n.f)) || 0) + h.us);
      for (; n; n = n.up && nodes.get(n.up)) { const k = nameOf(n.f); if (n.f.url && !seen.has(k)) { seen.add(k); inside.set(k, (inside.get(k) || 0) + h.us); } }
    }
    return { startMs: Math.round((t.ts - origin) / 1000), ms: Math.round(t.dur / 1000), inside: best(inside), ownTime: best(own) };
  });
}

// redraws a second between two moments of a timeline (ms since the page began)
export function drawRate(samples, from, to) {
  const s = samples.filter((x) => x[1] !== null && x[0] >= from && x[0] <= to);
  if (s.length < 5) return null;
  const a = s[0], b = s[s.length - 1];
  return b[0] - a[0] < (to - from) * 0.6 ? null : +(((b[1] - a[1]) / (b[0] - a[0])) * 1000).toFixed(2);
}
