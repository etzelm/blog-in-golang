// Runs every part, one after another, and prints the table. Started by mac.sh,
// which also cleans up if this program is killed.
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net"; import http from "node:http";
import { spawn } from "node:child_process";
import { KIT, MAC, sh, sleep, front, raise, locked, proxy, drawRate } from "./lib.mjs";
import { build, homeMissed } from "./report.mjs";

const ALL = ["lh", "use", "phone", "memory", "visits", "redraw", "safari", "iphone", "ipad"], REPO = "https://github.com/etzelm/blog-in-golang";
const argv = process.argv.slice(2), opt = {};
for (let i = 0; i < argv.length; i++) { const k = argv[i].replace(/^--/, ""); if (!/^--(work|ref|part|types|runs)$/.test(argv[i]) || argv[i + 1] === undefined) die(`unknown option ${argv[i]} (see bash mac.sh --help)`); opt[k] = argv[++i]; }
function die(m) { console.log("NOT RUN: " + m); process.exit(1); }
const work = opt.work && opt.work.replace(/\/+$/, ""), ref = opt.ref || "develop", runs = opt.runs || "5", types = opt.types || "home,posts,category,article,contact";
const parts = opt.part ? opt.part.split(",").map((s) => s.trim()).filter(Boolean) : ALL;
if (!work || !fs.existsSync(work)) die("start it with mac.sh");
if (!/^[\w][\w./-]*$/.test(ref) || ref.includes("..")) die("--ref takes a branch or a commit");
if (!/^[1-9]\d?$/.test(runs)) die("--runs takes a number from 1 to 99");
if (types.split(",").some((t) => !["home", "posts", "category", "article", "contact"].includes(t))) die("--types takes home,posts,category,article,contact");
if (!parts.length || parts.some((p) => !ALL.includes(p))) die("--part takes " + ALL.join(","));

const windows = {}, home = os.homedir(), evidence = path.join(home, "blog-dev-evidence"), began = Date.now(), notes = [];
let out = null, commit = null, server = null, child = null, done = false, stopping = false, power = null;
const run = () => ({ ref, commit, at: new Date(began).toISOString(), minutes: Math.round((Date.now() - began) / 60000), parts: opt.part ? parts : null, types: types.split(","), power, windows, notes, complete: done, machine: { os: `${os.type()} ${os.release()} ${os.arch()}`, cpu: os.cpus()[0].model, cores: os.cpus().length } });
const log = (m) => { if (out) fs.appendFileSync(path.join(out, "run.log"), `${new Date().toISOString()} ${m}\n`); };
const saveRun = () => out && fs.writeFileSync(path.join(out, "run.json"), JSON.stringify(run(), null, 1));
const note = (m) => { notes.push(m); log("NOTE " + m); saveRun(); };

// ---- the end, however it comes: stop the server, write the table
let ending = null;
const end = (code) => (ending ||= (async () => {
  if (child) child.kill("SIGTERM");
  if (server) { server.kill("SIGTERM"); await Promise.race([new Promise((r) => server.once("exit", r)), sleep(6000)]); if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL"); }
  let missed = false;
  if (out) { saveRun(); const r = build(out); missed = r.result.mustMisses > 0; console.log(r.text); }
  process.exit(code === 0 && missed ? 3 : code);
})());
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { if (stopping) return; stopping = true; note("stopped early by " + s); if (!out) console.log("NOT RUN: stopped while the site was being built"); end(130); });

// the script that cleans up is gone (killed outright): stop too
const parent = process.ppid; setInterval(() => { if (process.ppid !== parent && !stopping) { stopping = true; note("mac.sh was killed"); end(130); } }, 2000).unref();

// ---- the site: this commit, exported from a clone, built outside of it
const must = async (what, cmd, args, o = {}) => { log(`$ ${cmd} ${args.join(" ")}`); const r = await sh(cmd, args, { timeout: 600000, ...o }); if (!r.ok) { log(r.out + r.err); throw new Error(`${what} failed: ${(r.err || r.out).trim().split("\n").pop().slice(0, 160)}`); } return r.out.trim(); };
// public repository: no password, passphrase or keychain question can come up
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "true", SSH_ASKPASS: "true", GIT_SSH_COMMAND: "ssh -o BatchMode=yes", GIT_CONFIG_GLOBAL: "/dev/null" }, noHelper = ["-c", "credential.helper="];
async function clone() {
  const mine = path.join(home, "blog-dev-src");
  if (!fs.existsSync(mine)) { await must("git clone", "git", [...noHelper, "clone", "-q", "--no-checkout", REPO, mine], { env: gitEnv }); return mine; }
  const u = await sh("git", ["-C", mine, "remote", "get-url", "origin"]);
  if (u.ok && /[/:]etzelm\/blog-in-golang(\.git)?\/?$/.test(u.out.trim())) return mine;
  const to = path.join(work, "clone"); await must("git clone", "git", [...noHelper, "clone", "-q", "--no-checkout", REPO, to], { env: gitEnv }); return to;
}
async function buildSite() {
  // fetches one branch into a name of its own (removed again below): the branches
  // and whatever is checked out in that clone stay as they are
  const git = await clone(), target = "refs/blogkit/" + path.basename(work).split(".").pop(), full = /^[0-9a-f]{40}$/i.test(ref), sha = /^[0-9a-f]{7,40}$/i.test(ref), at = (n) => sh("git", ["-C", git, "rev-parse", "--verify", "-q", n + "^{commit}"]);
  let c = { ok: false }; const got = await sh("git", ["-C", git, ...noHelper, "fetch", "-q", REPO, full ? ref : `+refs/heads/${ref}:${target}`], { env: gitEnv, timeout: 300000 });
  if (got.ok) c = await at(full ? ref : target); else if (sha) c = await at(ref);
  if (got.ok && !full) await sh("git", ["-C", git, "update-ref", "-d", target]);
  if (!c.ok) throw new Error(/couldn't find remote ref|not our ref/i.test(got.err) ? `no branch or commit "${ref}" on GitHub${sha && !full ? " (give all 40 characters of a commit)" : ""}` : `GitHub could not be read: ${got.err.trim().split("\n").pop().slice(0, 160)}`);
  commit = c.out.trim();
  const src = path.join(work, "src"), app = path.join(work, "app"); fs.mkdirSync(src); fs.mkdirSync(app);
  await must("export", "git", ["-C", git, "archive", "-o", path.join(work, "src.tar"), commit, "blog", "daemon/articles", "realtor/test-data"]);
  await must("export", "tar", ["-xf", path.join(work, "src.tar"), "-C", src]); fs.rmSync(path.join(work, "src.tar"));
  const blog = path.join(src, "blog"), env = { ...process.env, CGO_ENABLED: "0", GOTOOLCHAIN: "local", GOFLAGS: "" };
  // The server listens on every network. If this commit has no setting for that,
  // the build swaps one line so it listens on this Mac only. The export and the
  // clone keep the original file (go build -overlay).
  const file = path.join(blog, "server.go"), text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const names = [...new Set([...text.matchAll(/getenv\("([A-Z_]*(?:BIND|LISTEN)[A-Z_]*|HOST)"\)/gi)].map((m) => m[1]))], line = 'cfg.addr = ":" + port';
  const args = ["build", "-buildvcs=false", "-o", path.join(app, "blog-in-golang")]; let swapped = false;
  if (!names.length && text.split(line).length === 2) {
    fs.writeFileSync(path.join(app, "server.go"), text.replace(line, 'cfg.addr = "127.0.0.1:" + port'));
    fs.writeFileSync(path.join(app, "overlay.json"), JSON.stringify({ Replace: { [file]: path.join(app, "server.go") } })); swapped = true;
  }
  await must("go build", "go", [...args, ...(swapped ? ["-overlay", path.join(app, "overlay.json")] : []), "."], { cwd: blog, env });
  await must("article data", "go", ["run", "-buildvcs=false", "./dev/cmd/fixture", "-articles", path.join(src, "daemon/articles"), "-out", path.join(app, "articles.json")], { cwd: blog, env });
  // what the shipped image does to the files after the build, in the exported copy
  const steps = [...new Set([...(fs.existsSync(path.join(blog, "Dockerfile")) ? fs.readFileSync(path.join(blog, "Dockerfile"), "utf8") : "").matchAll(/go run \.\/dev\/cmd\/(\w+)([^\n&|;\\]*)/g)].map((m) => `${m[1]}${m[2]}`.trim()))];
  if (steps.includes("minjs public/js")) await must("scripts without comments", "go", ["run", "-buildvcs=false", "./dev/cmd/minjs", "public/js"], { cwd: blog, env });
  for (const x of steps.filter((x) => x !== "minjs public/js")) note(`limits may read too high: the image build runs a step this script doesn't know: ${x.slice(0, 60)}`);
  return { blog, app, names, listings: path.join(src, "realtor/test-data"), swapped };
}
const freePort = () => new Promise((r, no) => { const s = net.createServer(); s.on("error", no); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const get = (port, p) => new Promise((r) => { const q = http.get({ host: "127.0.0.1", port, path: p, timeout: 5000 }, (x) => { x.resume(); x.on("end", () => r(x.statusCode)); }); q.on("error", () => r(0)); q.on("timeout", () => q.destroy()); });
async function startSite(b, useNames = true) {
  const port = await freePort(), own = path.join(work, "home"); fs.mkdirSync(own, { recursive: true });
  // nothing of this Mac's environment gets in: no AWS keys, files or metadata
  const env = { PATH: "/usr/bin:/bin", HOME: own, PORT: String(port), ARTICLES_FIXTURE: path.join(b.app, "articles.json"), LISTINGS_FIXTURE_DIR: b.listings, WEATHER: "fixtures", AWS_EC2_METADATA_DISABLED: "true", AWS_SHARED_CREDENTIALS_FILE: "/dev/null", AWS_CONFIG_FILE: "/dev/null", ...(useNames ? Object.fromEntries(b.names.map((n) => [n, "127.0.0.1"])) : {}) };
  const fd = fs.openSync(path.join(out, "server.log"), "a"), s = spawn(path.join(b.app, "blog-in-golang"), [], { cwd: b.blog, env, stdio: ["ignore", fd, fd] }); fs.closeSync(fd);
  server = s; s.on("error", (e) => log(String(e)));
  for (let i = 0; i < 60 && s.exitCode === null && !stopping; i++) { if ((await get(port, "/healthz")) === 200) break; await sleep(500); }
  if (s.exitCode !== null || (await get(port, "/healthz")) !== 200) { s.kill("SIGKILL"); server = null; if (useNames && b.names.length) return startSite(b, false); throw new Error("the site did not start, see server.log"); }
  for (const p of ["/", "/posts", "/contact"]) if ((await get(port, p)) !== 200) throw new Error(`the site answers ${p} with an error`);
  const l = await sh("lsof", ["-nP", "-a", "-p", String(s.pid), "-iTCP", "-sTCP:LISTEN"], { timeout: 15000 }), where = l.out.split("\n").slice(1).filter((x) => /LISTEN/.test(x));
  if (!where.length) note("could not check which network the site listens on"); else if (where.some((x) => !/127\.0\.0\.1:/.test(x))) note("the site was reachable from the local network while this ran");
  log(`site on 127.0.0.1:${port}, listen line swapped at build: ${b.swapped}`);
  return port;
}

// ---- Chrome parts: another program each, with a time limit and its window in front
const chromeEnv = { ...process.env, KIT_TMP: work };
const chromePids = async () => (await sh("ps", ["-axww", "-o", "pid=", "-o", "command="])).out.split("\n").filter((l) => l.includes(`--user-data-dir=${work}/`) && !l.includes("--type=")).map((l) => parseInt(l, 10));
async function chromePart(name, args, minutes) {
  if (stopping) return;
  log("start " + name);
  const fd = fs.openSync(path.join(out, `${name.replace(/\W+/g, "-")}.log`), "a");
  const shut = MAC && (await locked()), c = (child = spawn(process.execPath, [...args, `--kit-owner=${work}/`], { cwd: KIT, env: chromeEnv, stdio: ["ignore", fd, fd] })); fs.closeSync(fd);
  let over = false, away = 0, raised = 0, seen = 0; const gone = new Promise((r) => c.once("exit", (code, sig) => { over = true; r({ code, sig }); }));
  const watch = (async () => {
    while (!over && MAC && !process.env.HEADLESS) {
      await sleep(5000); if (over) break;
      const pids = await chromePids(); if (!pids.length) continue;
      const f = await front(); if (f.pid === null || over) continue;
      seen++; if (pids.includes(f.pid)) continue;
      away++; if (raised < 3) { raised++; await raise(pids[0]); }
    }
  })();
  const limit = sleep(minutes * 60000).then(() => "late"), r = await Promise.race([gone, limit]);
  if (r === "late") { c.kill("SIGTERM"); await Promise.race([gone, sleep(8000)]); c.kill("SIGKILL"); note(`${name} took over ${minutes} minutes and was stopped`); }
  else if (r.code !== 0 && !stopping) note(`${name} ended with an error, see ${name.replace(/\W+/g, "-")}.log`);
  over = true; child = null; await watch;
  // what a killed browser left behind
  for (const p of await chromePids()) try { process.kill(p, "SIGTERM"); } catch (e) { /* gone */ }
  windows[name] = { looks: seen, away, locked: shut || (MAC && (await locked())) };
  if (windows[name].locked) note(`${name}: the screen was locked, so its frame times don't count`);
  if (MAC && !process.env.HEADLESS && !seen && !stopping) note(`${name}: could not tell which window was in front`);
  else if (away > 1) note(`${name}: another window was in front ${away} of ${seen} looks`);
  log("end " + name);
}

// ---- Safari: a cold load, then a warm one, each with probe.js after 28 s
const good = (v) => {
  if (!v) return "no answer from the page";
  // the first seconds don't count: the browser may still be coming to the front,
  // and building the scene can hold the page
  const s = v.timeline.samples.filter((x) => x[0] >= Math.max(4000, v.timeline.settledMs || 0)), gap = Math.max(0, ...s.slice(1).map((x, i) => x[0] - s[i][0]));
  if (v.timeline.hiddenAt.some((t) => t >= 4000) || s.some((x) => x[2] === 0) || gap > 4000) return "the window was covered or paused";
  if (v.error || !v.result) return "the probe failed: " + v.error;
  if (v.timeline.settledMs === null) return "the scene never settled";
  if (["keydown", "wheel", "pointerdown"].some((k) => (v.timeline.events[k] || 0) > (k === "pointerdown" ? 1 : 0))) return "someone used the page while it was measured";
  return v.result.scroll.worstMs > 3000 ? "the window was covered or paused" : null;
};
async function safariLoads(port, name, open, keep) {
  const r = { label: name, simulator: name !== "safari", tries: [] };
  for (let t = 0; t < 2 && !(r.cold && r.warm) && !stopping; t++) {
    const px = await proxy(port);
    try {
      for (const kind of ["cold", "warm"]) {
        if (stopping || (r[kind] && kind === "warm")) continue;
        const label = `${name}-${kind}-${t}`, opened = await open(px.url(label));
        if (!opened.ok) { r.tries.push([label, "did not open: " + opened.err.trim().split("\n")[0].slice(0, 120)]); r.why = "did not open"; break; }
        let over = false; const kept = keep ? keep(() => over) : null, v = await px.wait(label, 200000); over = true; const k = await kept;
        const bad = good(v); r.tries.push([label, bad || "ok", k || undefined]); log(`${label}: ${bad || "ok"} ${JSON.stringify(k || {})}`);
        if (v) fs.writeFileSync(path.join(out, `${label}.json`), JSON.stringify(v));
        if (!bad && !r[kind]) r[kind] = { ...v, startRate: drawRate(v.timeline.samples, 4900, 30100), restRate: drawRate(v.timeline.samples, 29900, 55000), perFiveSeconds: Array.from({ length: 11 }, (_, i) => drawRate(v.timeline.samples, i * 5000, i * 5000 + 5999)) };
        if (bad) r.why = bad;
        await sleep(3000);
      }
    } finally { px.close(); }
  }
  fs.writeFileSync(path.join(out, name + ".json"), JSON.stringify(r, null, 1));
  if (!r.cold || !r.warm) note(`${name}: ${[!r.cold && "cold", !r.warm && "warm"].filter(Boolean).join(" and ")} load unmeasured (${r.why})`);
}
const skip = (name, why) => { fs.writeFileSync(path.join(out, name + ".json"), JSON.stringify({ label: name, why })); note(`${name}: ${why}`); };
async function macSafari(port) {
  if (!MAC) return skip("safari", "needs a Mac");
  if (await locked()) return skip("safari", "the screen was locked");
  const open = (url) => sh("open", ["-a", "Safari", url], { timeout: 30000 });
  // look every 2 s; bring Safari back at most 3 times a load
  const keep = async (over) => {
    const k = { looks: 0, away: 0, raised: 0 }; await sleep(2500);
    while (!over()) { const f = await front(); if (f.name !== null) { k.looks++; if (!/^Safari/.test(f.name)) { k.away++; if (k.raised < 3) { k.raised++; await sh("open", ["-a", "Safari"], { timeout: 10000 }); } } } await sleep(2000); }
    return k;
  };
  const had = (await sh("pgrep", ["-x", "Safari"], { timeout: 5000 })).ok;
  await safariLoads(port, "safari", open, keep);
  if (!had) note("Safari was not running before and is still open");
}
async function simulator(port, name, family, like) {
  if (!MAC) return skip(name, "needs a Mac");
  if (!(await sh("xcode-select", ["-p"], { timeout: 5000 })).ok) return skip(name, "Xcode is not set up");
  // a new simulator of the kit's own, deleted afterwards: the ones Mitchell has are never touched
  const list = await sh("xcrun", ["simctl", "list", "-j"], { timeout: 90000 }); let all; try { all = JSON.parse(list.out); } catch (e) { return skip(name, "no simulators found"); }
  const ver = (v) => String(v).split(".").reduce((t, x, i) => t + Number(x) / 1000 ** i, 0);
  const runtime = (all.runtimes || []).filter((r) => r.isAvailable !== false && /\biOS\b/.test(r.name || r.identifier)).sort((a, b) => ver(b.version) - ver(a.version))[0];
  if (!runtime) return skip(name, "no iOS simulator is installed");
  const kinds = (runtime.supportedDeviceTypes && runtime.supportedDeviceTypes.length ? runtime.supportedDeviceTypes : all.devicetypes || []).filter((d) => String(d.name).startsWith(family)), kind = kinds.find((d) => d.name === like) || kinds[kinds.length - 1];
  if (!kind) return skip(name, `no ${family} simulator for iOS ${runtime.version}`);
  fs.writeFileSync(path.join(work, "sims-wanted"), "");
  const made = await sh("xcrun", ["simctl", "create", `${path.basename(work)}-${name}`, kind.identifier, runtime.identifier], { timeout: 120000 }), udid = made.out.trim().split("\n").pop();
  if (!made.ok || !/^[0-9A-Fa-f-]{36}$/.test(udid)) return skip(name, "the simulator could not be made");
  fs.appendFileSync(path.join(work, "sims.txt"), udid + "\n");
  try {
    log(`boot a new ${kind.name}, iOS ${runtime.version}`);
    const b = await sh("xcrun", ["simctl", "boot", udid], { timeout: 180000 }); if (!b.ok) { log(b.err); return skip(name, "the simulator did not start"); }
    await sh("xcrun", ["simctl", "bootstatus", udid, "-b"], { timeout: 300000 }); await sleep(15000);
    const open = async (url) => { let r; for (let i = 0; i < 5 && !stopping; i++) { r = await sh("xcrun", ["simctl", "openurl", udid, url], { timeout: 60000 }); if (r.ok) break; await sleep(8000); } return r || { ok: false, err: "stopped" }; };
    await safariLoads(port, name, open, null);
    const f = path.join(out, name + ".json"), v = JSON.parse(fs.readFileSync(f, "utf8")); fs.writeFileSync(f, JSON.stringify({ device: `${kind.name} SIMULATOR, iOS ${runtime.version}`, ...v }, null, 1));
  } finally { await sh("xcrun", ["simctl", "shutdown", udid], { timeout: 60000 }); await sh("xcrun", ["simctl", "delete", udid], { timeout: 60000 }); }
}

// ---- go
const need = (p) => parts.includes(p) && !stopping;
try {
  const b = await buildSite();
  const t = new Date(began), two = (n) => String(n).padStart(2, "0");
  out = path.join(evidence, `${t.getFullYear()}${two(t.getMonth() + 1)}${two(t.getDate())}-${two(t.getHours())}${two(t.getMinutes())}${two(t.getSeconds())}-${commit.slice(0, 7)}`); fs.mkdirSync(out);
  if (!b.swapped && !b.names.length) log("no line to swap for the listen address");
  if (MAC) { const p = (await sh("pmset", ["-g", "batt"], { timeout: 5000 })).out; power = /AC Power/.test(p) ? "mains power" : /Battery Power/.test(p) ? "battery" : null; }
  if (fs.existsSync(path.join(work, "npm.log"))) fs.copyFileSync(path.join(work, "npm.log"), path.join(out, "npm.log"));
  if (fs.existsSync(path.join(work, "npm-failed.txt"))) note("npm could not fetch Lighthouse; without it the Chrome checks are unmeasured");
  saveRun();
  const port = await startSite(b), site = `http://127.0.0.1:${port}`;
  const only = ["lh", "use"].filter(need), chromeParts = ["phone", "memory", "visits", "redraw"].filter(need);
  if (only.length) await chromePart("chrome", ["measure.mjs", site, "--out", out, "--only", only.join(","), "--runs", runs, "--types", types], 45);
  // home missed its load or response time: measure it again with still pictures,
  // so that the choice between the two needs no second run
  let summary = null; try { summary = JSON.parse(fs.readFileSync(path.join(out, "summary.json"), "utf8")); } catch (e) { /* no Chrome numbers */ }
  if (only.length && !stopping && homeMissed(summary).length) await chromePart("home-stills", ["measure.mjs", site, "--out", path.join(out, "stills"), "--only", only.join(","), "--runs", runs, "--types", "home", "--stills", "1"], 15);
  for (const p of chromeParts) await chromePart(p, ["extra.mjs", p, site, out], p === "visits" ? 16 : 8);
  if (need("safari")) await macSafari(port);
  if (need("iphone")) await simulator(port, "iphone", "iPhone", "iPhone 17");
  if (need("ipad")) await simulator(port, "ipad", "iPad", "iPad Pro 11-inch (M5)");
  done = !stopping; await end(0);
} catch (e) {
  if (!stopping) { log(String(e && e.stack)); if (!out) { console.log("NOT RUN: " + e.message); process.exit(1); } note("stopped: " + e.message); await end(1); }
}
