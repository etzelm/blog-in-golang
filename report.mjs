// Compares what is in a run's folder with limits.md and makes the table.
//   node report.mjs <run folder>     prints it again for a finished run
// The limits below are the ones in limits.md; its checksum is checked, so a
// changed limits.md can't pass unnoticed.
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib"; import crypto from "node:crypto";
import { fileURLToPath } from "node:url"; import { KIT, drawRate } from "./lib.mjs";

const LIMITS_SHA = "a962516c54c94e807de27fbac9a73111d19bfe1b349694e75e63e0fee755b05b";
const TYPES = ["home", "posts", "category", "article", "contact"], FORMS = [["mobile", "phone"], ["desktop", "desktop"]];
const WIDTH = 112, LINES = 40;
const r0 = (x) => Math.round(x), sec = (ms) => (ms / 1000).toFixed(2), max = (a) => Math.max(...a);
const cut = (s, n) => (s.length > n ? s.slice(0, n - 2) + ".." : s);

// Did home miss its load time (L5) or response time (U1)? The two limits that
// decide on still pictures in limits.md. Unmeasured is not a miss.
export function homeMissed(sum) {
  const lh = (sum && sum.lighthouse) || {}, use = ((sum && sum.use) || {}).home || {}, why = [];
  for (const [f, label] of FORMS) { const e = lh["home " + f]; if (e && e.median.lcp > 2500) why.push({ id: "L5", form: label, value: e.median.lcp }); }
  for (const f of ["phone", "desktop"]) { const m = ((use.interactionMs || {})[f] || {}).middle; if (m > 200) why.push({ id: "U1", form: f, value: m }); }
  return why;
}

export function build(dir) {
  const json = (n) => { try { return JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")); } catch (e) { return null; } };
  const gz = (n) => { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, n))).toString()); } catch (e) { return null; } };
  const run = json("run.json") || {}, WANT = run.types || TYPES, sum = json("summary.json") || {}, lh = sum.lighthouse || {}, use = sum.use || {};
  const phone = json("phone.json"), cs8 = json("cases.json"), pics = json("pictures.json"), ps = json("phone-scrolls.json"), mem = json("memory.json"), fv = json("visits.json"), rc = json("redraw-chrome.json");
  const saf = json("safari.json") || {}, sims = { iPhone: json("iphone.json") || {}, iPad: json("ipad.json") || {} };
  const rows = [], misses = [], notes = [...(run.notes || [])];
  // one row: a number that is missing is unmeasured, never a pass
  // win: what the window check said about the sample; one that was not clean has no result
  const row = (id, check, limit, result, ok, part, win) => { if (win && win.clean === false) { result = `${win.window}, ${win.tries} ${win.tries === 1 ? "try" : "tries"}`; ok = null; } rows.push({ id, check, limit, result: ok === null ? result || "no result" : result, status: ok === null ? "unmeasured" : ok ? "pass" : "miss", window: win ? win.window : undefined, part }); };
  const num = (x) => typeof x === "number" && Number.isFinite(x);

  // ---- Lighthouse: every page type and form against the limit, medians of the runs
  const reasons = (type, form, cat) => {
    const e = lh[`${type} ${form}`], l = e && gz(e.runs[e.runs.length - 1].file || ""); if (!l) return [];
    if (cat === "lcp") { const it = JSON.stringify(((l.audits["lcp-breakdown-insight"] || l.audits["largest-contentful-paint-element"] || {}).details) || {}).match(/"snippet":"((?:[^"\\]|\\.)*)"/); return it ? [JSON.parse(`"${it[1]}"`).slice(0, 160)] : []; }
    const c = l.categories[cat]; return c ? c.auditRefs.filter((x) => x.weight > 0 && l.audits[x.id] && l.audits[x.id].score !== null && l.audits[x.id].score < 0.9).map((x) => x.id) : [];
  };
  const lab = (id, name, key, limit, ok, show, cat) => {
    const all = []; for (const t of TYPES) for (const [f, label] of FORMS) { const e = lh[`${t} ${f}`]; if (e && num(e.median[key])) all.push({ t, f, label, v: e.median[key], n: e.runs.filter((r) => num(r[key])).length }); }
    if (!all.length) return row(id, name, limit, "", null, "lh");
    const bad = all.filter((x) => !ok(x.v)), higher = key === "performance" || cat && cat !== "lcp" && key === cat, sorted = [...all].sort((a, b) => (higher ? a.v - b.v : b.v - a.v)), pages = new Set(all.map((x) => x.t)).size;
    for (const x of bad) misses.push({ id, page: x.t, form: x.label, value: x.v, limit, why: reasons(x.t, x.f, cat || key) });
    const list = (bad.length ? sorted.filter((x) => bad.includes(x)) : sorted.slice(0, 1)).map((x) => `${show(x.v)} ${x.t} ${x.label}`);
    let text = bad.length ? list.slice(0, 2).join(", ") + (list.length > 2 ? `, +${list.length - 2} more` : "") : "worst " + list[0];
    if (pages < TYPES.length) text += ` (${pages} of ${TYPES.length} pages)`;
    // a page that was asked for and gave nothing: the rest can't pass for it
    const full = WANT.every((t) => FORMS.every(([f]) => all.some((x) => x.t === t && x.f === f)));
    const few = Math.min(...all.map((x) => x.n)); if (few < 5) text += ` (${few} run${few > 1 ? "s" : ""})`;
    row(id, name, limit, text, bad.length ? false : full && few >= 5 ? true : null, "lh");
  };
  lab("L1", "Lighthouse performance", "performance", "90+", (v) => v >= 90, r0, "performance");
  lab("L2", "Lighthouse accessibility", "accessibility", "90+", (v) => v >= 90, r0, "accessibility");
  lab("L3", "Lighthouse best practices", "best-practices", "90+", (v) => v >= 90, r0, "best-practices");
  lab("L4", "Lighthouse SEO", "seo", "90+", (v) => v >= 90, r0, "seo");
  lab("L5", "Largest paint, lab", "lcp", "2.5 s", (v) => v <= 2500, (v) => sec(v) + " s", "lcp");
  lab("L6", "Layout shift, lab", "cls", "0.1", (v) => v <= 0.1, (v) => +v.toFixed(3));
  lab("L7", "Blocking time, lab (info)", "tbt", "200 ms", (v) => v <= 200, (v) => r0(v) + " ms");

  // ---- in use, Chrome on this Mac
  const worst = (id, name, limit, get, top, show, types = TYPES, win) => {
    if (!types.some((t) => WANT.includes(t))) return; // none of its pages was asked for
    const a = types.filter((t) => use[t]).map((t) => ({ t, v: get(use[t]) })).filter((x) => num(x.v)); if (!a.length) return row(id, name, limit, "", null, "use", win);
    a.sort((x, y) => y.v - x.v); const bad = a.filter((x) => x.v > top);
    if (!win || win.clean !== false) for (const x of bad) misses.push({ id, page: x.t, value: x.v, limit });
    row(id, name, limit, (bad.length ? bad : a.slice(0, 1)).slice(0, 3).map((x) => `${show(x.v)} ${x.t}`).join(", ") + (a.length < types.length ? ` (${a.length} of ${types.length} pages)` : ""), bad.length ? false : types.filter((t) => WANT.includes(t)).every((t) => a.some((x) => x.t === t)) ? true : null, "use", win);
  };
  const slow = (o, k) => { const v = ["scroll", "pointer", "explore"].map((x) => o && o[x] && o[x][k]).filter(num); return v.length ? max(v) : null; };
  const wasLocked = !!((run.windows || {}).chrome || {}).locked, home = use.home || {}, both = [saf.cold, saf.warm].filter(Boolean), safOk = both[0], live = (v) => v && v.state && v.state.world === "live" && v.result && v.result.before.world === "live" && v.result.after.world === "live";
  { const five = (f) => (u) => { const x = u.interactionMs && u.interactionMs[f]; return x && x.each.filter(num).length === 5 ? x.middle : null; }, w1 = ((use.home || {}).interactionMs || {}).window;
    worst("U1", "Slowest press, 5 new visits, desktop", "200 ms", five("desktop"), 200, (v) => v + " ms", TYPES, w1);
    worst("U1", "Same with the menu, phone (emulated)", "200 ms", five("phone"), 200, (v) => v + " ms", TYPES, w1); }
  worst("U2", "Layout shift, whole visit", "0.1", (u) => u.shiftWholeVisit, 0.1, (v) => v);
  { const a = cs8 ? cs8.reading : [], seen = a.filter((x) => !x.failed && x.world.state === "live"), bad = seen.filter((x) => x.shift > 0.1);
    for (const x of bad) misses.push({ id: "U2", page: "home /#experience, slow line", form: x.form, value: x.shift, limit: "0.1" });
    row("U2", "Work history read on a slow line", "0.1", seen.map((x) => `${+x.shift.toFixed(3)} ${x.form}`).join(", ") + (a.length > seen.length ? ` (${a.length - seen.length} without the scene)` : ""), bad.length ? false : seen.length === 3 ? true : null, "cases"); }
  { const a = (pics || []).filter((x) => x.held !== 0), seen = a.filter((x) => !x.failed && x.images.every((i) => i.width > 0)), top = [...seen].sort((x, y) => y.shift - x.shift)[0];
    for (const x of seen) if (x.shift > 0.1) misses.push({ id: "U2", page: x.article, form: x.form, value: x.shift, limit: "0.1", why: "pictures that come late" });
    row("U2", "Articles whose pictures come late", "0.1", top ? `worst ${+top.shift.toFixed(3)} ${top.article} ${top.form} (${seen.length} of ${a.length} visits)` : a.length ? "the pictures did not load" : "", seen.some((x) => x.shift > 0.1) ? false : seen.length && seen.length === a.length ? true : null, "pictures"); }
  const homeLive = !!home.world && home.world.state === "live" && home.worldAfterMoving === "live", safLive = both.length === 2 && both.every(live);
  const moveWin = (home.moving || {}).window, restWin = (home.rest || {}).window, safWin = (both.find((v) => v.window && v.window.window !== "in front") || both[0] || {}).window, clean = (w) => !w || w.clean;
  const cf = !wasLocked && homeLive ? slow(home, "middleMs") : null, sf = safLive ? max(both.map((v) => slow(v.result, "middleMs"))) : null;
  row("U3", "Middle frame moving, Chrome on Mac", "33 ms", num(cf) ? `${cf} ms, scene drew ${home.scroll.drawsPerSecond} a second` : wasLocked ? "the screen was locked" : home.world ? "the scene did not stay live" : "", num(cf) ? cf <= 33 : null, "use", moveWin);
  row("U3", "Middle frame moving, Safari on Mac", "33 ms", num(sf) ? `${sf} ms, scene drew ${Math.min(...both.map((v) => v.result.scroll.drawsPerSecond))} a second` : both.length === 1 ? "only one of two loads" : safOk ? "scene not live" : saf.why || "", num(sf) ? sf <= 33 : null, "safari", safWin);
  const p95 = [!wasLocked && homeLive && clean(moveWin) ? slow(home, "p95Ms") : null, safLive ? max(both.map((v) => slow(v.result, "p95Ms"))) : null];
  row("U4", "Slowest 5% of frames (info)", "50 ms", `Chrome ${p95[0] ?? "-"}, Safari ${p95[1] ?? "-"} ms`, p95.filter(num).some((v) => v > 50) ? false : p95.every(num) ? true : null, "use safari", moveWin && safWin && clean(moveWin) ? { ...moveWin, window: `Chrome ${moveWin.window}, Safari ${safWin.window}` } : undefined);
  worst("U5", "Longest task, first 30 s (info)", "200 ms", (u) => u.longestTaskMs, 200, (v) => v + " ms");

  // ---- weight
  { const all = cs8 ? cs8.weights : [], name = (x) => `${x.theme} ${x.time}${x.high ? " High" : ""}`, ok = (x) => !x.failed && x.world.state === "live" && (x.form === "phone" || x.world.tier === "3") && (!x.high || x.pressed === 2);
    const weigh = (id, check, form, want, limit, also) => {
      const mine = all.filter((x) => x.form === form && ok(x)).map((x) => [x.kib, name(x)]).concat(also).sort((a, b) => b[0] - a[0]), got = mine.length - also.length, bad = mine.filter((x) => x[0] > limit);
      for (const x of bad) misses.push({ id, page: "home", form, case: x[1], value: x[0], limit: limit + " KiB" });
      row(id, check, limit + " KiB", mine.length ? `${bad.length ? bad.slice(0, 3).map((x) => `${x[0]} ${x[1]}`).join(", ") : `at most ${mine[0][0]} KiB, ${mine[0][1]}`}${got < want ? ` (${got} of ${want} cases)` : ""}` : "", bad.length ? false : got === want ? true : null, "cases phone use");
    };
    weigh("W1", "Home on a phone (emulated), both themes", "phone", 2, 1600, phone && num(phone.kib) ? [[phone.kib, "now"]] : []);
    const v = home.weightKiB && home.weightKiB.all; weigh("W2", "Home on a desktop, all lights, High", "desktop", 6, 2667, num(v) ? [[v, "this window"]] : []); }
  worst("W3", "Posts, category, article, contact", "1000 KiB", (u) => u.weightKiB && u.weightKiB.all, 1000, (v) => v + " KiB", TYPES.slice(1));
  worst("W4", "JavaScript on any page", "170 KiB", (u) => u.weightKiB && u.weightKiB.js, 170, (v) => v + " KiB");
  { const net = gz("use-home-network.json.gz"), doc = net && net.find((x) => x.type === "Document"), v = doc && num(home.lcpMs) && home.lcpMs > 0 ? r0(net.filter((x) => x.end && x.end <= doc.start + home.lcpMs / 1000).reduce((a, x) => a + (x.bytes || 0), 0) / 1024) : null;
    row("W5", "Home before the largest paint (info)", "500 KiB", num(v) ? v + " KiB" : "", num(v) ? v <= 500 : null, "use"); }

  // ---- memory
  const grew = (a, b) => (num(a) && num(b) ? b <= a * 1.1 || b - a < 5 : null), rounds = (k) => ((mem && mem[k]) || []).filter((m) => !m.failed), on = rounds("cacheOn")[0] || null, off = rounds("cacheOff")[0] || null;
  row("R1", "Heap, home, phone (emulated)", "50 MB", phone ? phone.heapMB + " MB" : "", phone ? phone.heapMB <= 50 : null, "phone");
  worst("R1", "Heap, home, desktop", "100 MB", (u) => u.heapMB, 100, (v) => v + " MB", ["home"]);
  row("R2", "Heap growth, ten scrolls", "10% or <5 MB", num(home.heapAfterScrollsMB) ? `${home.heapMB} to ${home.heapAfterScrollsMB} MB${homeLive ? "" : ", scene not live"}` : "", homeLive ? grew(home.heapMB, home.heapAfterScrollsMB) : null, "use");
  const inScene = (m) => m.world.state === "live", few = mem && mem.visits < 10 ? ` (${mem.visits} visits)` : "", rise = (m) => +(m.end.heapMB - m.start.heapMB).toFixed(1);
  for (const [k, check, how, want] of [["cacheOn", "Heap growth, ten visits, 3 times", "cleaned up at start and end", 3], ["cleanedEveryVisit", "Same, cleaned up after every visit", "cleaned up after every visit", 3], ["cacheOff", "Same, back-button cache off", "back-button cache off", 1]]) {
    const a = rounds(k), fits = a.map((m) => (inScene(m) && (k !== "cacheOff" || m.restoredFromCache === false) ? grew(m.start.heapMB, m.end.heapMB) : null));
    a.forEach((m, i) => { if (fits[i] === false) misses.push({ id: "R2", page: "home, ten visits", how, value: rise(m), limit: "10% or under 5 MB" }); });
    row("R2", check, "10% or <5 MB", a.length ? `${a.map((m) => (rise(m) < 0 ? "" : "+") + rise(m)).join(", ")} MB from ${a[0].start.heapMB}${few}` : "", fits.includes(false) ? false : fits.length >= want && fits.every((x) => x === true) ? true : null, "memory");
  }
  { const a = (ps || []).filter((x) => !x.failed), g = (x, k) => +(x[k].heapMB - x.start.heapMB).toFixed(1), live2 = (x) => x.startSettled && x.world.state === "live" && x.worldAfter.state === "live", fits = a.map((x) => (live2(x) ? grew(x.start.heapMB, x.after10.heapMB) : null)), up = (v) => (v < 0 ? "" : "+") + v;
    a.forEach((x, i) => { if (fits[i] === false) misses.push({ id: "R2", page: "home, ten scrolls", form: "phone", value: g(x, "after10"), limit: "10% or under 5 MB", rested: g(x, "rested"), after20: g(x, "after20"), after40: g(x, "after40") }); });
    row("R2", "Same, phone (emulated), 3 loads", "10% or <5 MB", a.length ? `${a.map((x) => up(g(x, "after10"))).join(", ")} MB; after 40: ${a.map((x) => up(g(x, "after40"))).join(", ")}${a.every(live2) ? "" : ", start not settled"}` : "", fits.includes(false) ? false : fits.length === 3 && fits.every((x) => x === true) ? true : null, "phone"); }
  row("R4", "Graphics memory, home (info, whole Mac)", "1024 MB", rc && num(rc.graphicsMB) ? `about ${rc.graphicsMB} MB more` : "", rc && num(rc.graphicsMB) && rc.graphicsMB > 0 ? rc.graphicsMB <= 1024 : null, "redraw");

  // ---- at rest (home counts only with the scene live and the screen on)
  const rested = !!home.rest && !wasLocked && !!home.world && home.world.state === "live";
  worst("P1", "Home at rest, main thread", "2% of a core", (u) => (rested ? u.rest.mainPct : null), 2, (v) => v + "%", ["home"], restWin);
  worst("P2", "Home at rest, all processes", "10% of a core", (u) => (rested ? u.rest.allProcessesPct : null), 10, (v) => v + "%", ["home"], restWin);
  worst("P3", "Other pages at rest", "1% of a core", (u) => (u.rest && !wasLocked ? u.rest.mainPct : null), 1, (v) => v + "%", TYPES.slice(1));
  row("P4", "Hidden tab draws nothing", "0 frames", num(home.hiddenDraws) ? home.hiddenDraws + " frames" + (home.wasHidden && home.drawsBeforeHiding > 0 && home.worldWhenHidden === "live" ? "" : ", but the test did not hold") : "", num(home.hiddenDraws) && home.wasHidden && home.drawsBeforeHiding > 0 && home.worldWhenHidden === "live" ? home.hiddenDraws === 0 : null, "use");

  // ---- Safari and the devices nobody can script
  const down = both.find((v) => !live(v));
  row("B3", "Scene in Safari on Mac", "live, stays live", down ? `${down.state.world || "not started"}: ${(down.result && down.result.after.why) || down.state.why}` : both.length ? `live, tier ${both.map((v) => v.result.after.tier).join(" and ")}${both.length < 2 ? ", only one of two loads" : ""}` : saf.why || "", down ? false : both.length === 2 ? true : null, "safari");
  const simText = Object.entries(sims).map(([n, s]) => { const v = [s.cold, s.warm].filter(Boolean).find((x) => !live(x)) || s.cold || s.warm; return v ? `${n} ${live(v) ? slow(v.result, "middleMs") + " ms" : v.state.world}` : null; }).filter(Boolean);
  row("U3+", "Real iPhone and iPad: U3 R3 P5 B3", "limits.md", simText.length ? `SIMULATORS only: ${simText.join(", ")}` : Object.values(sims).map((s) => s.why).filter(Boolean)[0] || "needs the devices", null, "iphone ipad");
  row("B1+", "B1 B2 G1-G7 K1-K3 V1", "limits.md", "not in this script", null, "");

  // ---- the open questions, answered from the numbers and never beyond them
  const answers = [];
  if (on && off) {
    const steady = off.each.length > 3 && num(off.each[2].heapMB) ? off.each[off.each.length - 1].heapMB - off.each[2].heapMB : null, right = on.restoredFromCache === true && off.restoredFromCache === false, both = inScene(on) && inScene(off) && mem.visits >= 10;
    const say = !both ? "the scene was not live in both, or too few visits: not settled" : !right ? "the cache setting could not be confirmed, so not settled" : grew(off.start.heapMB, off.end.heapMB) && !grew(on.start.heapMB, on.end.heapMB) ? "pages kept for the back button, no leak seen" : !grew(off.start.heapMB, off.end.heapMB) ? (steady !== null && steady < 5 ? "grows once, then stays level" : "still grows without that cache: a leak is likely") : "no growth this time";
    answers.push({ q: "memory", text: `Memory: ${on.start.heapMB} to ${on.end.heapMB} MB with the back-button cache, ${off.start.heapMB} to ${off.end.heapMB} without: ${say}.` });
  }
  if (pics) {
    const all = [...new Map(pics.flatMap((x) => (x.images || []).filter((i) => i.width).map((i) => [i.file, i]))).values()], wide = all.filter((i) => Math.abs(i.width / i.height - 2) < 0.03).length;
    if (all.length) answers.push({ q: "article pictures", text: `Pictures in the articles: ${all.length} measured, ${wide} are 2 to 1, ${all.length - wide} another shape (sizes in results.json).` });
  }
  if (fv) {
    const m = fv.median, t = (s) => m[s] && m[s].tbt, f = t("first"), th = t("third"), re = t("restarted"), em = t("graphics cache emptied");
    if (num(f) && num(th)) {
      const whole = fv.rounds.filter((r) => ["first", "second", "third", "restarted", "graphics cache emptied"].every((s) => r.some((x) => x.step === s && num(x.tbt)))).length, top = fv.rounds.flat().find((x) => x.step === "first" && x.longest && x.longest[0]), where = top ? ` The longest task is in ${top.longest[0].from.split("?")[0].split("/").pop() || "the page"}.` : "";
      const mid = (f + th) / 2, emptied = fv.rounds.flat().some((x) => (x.emptied || []).length);
      const say = whole < 3 ? "too few rounds to say why" : f - th <= 200 ? "no real difference" : !num(re) || !num(em) || !emptied ? "slower first, cause not settled" : re > mid ? "slow again after each browser start" : em > mid ? "slow again once Chrome's graphics cache is emptied" : "slow on a new profile only; macOS keeps a shader cache of its own, so the cause is open";
      answers.push({ q: "first visit", text: `First visit, home phone: score ${m.first.performance}, then ${m.second.performance ?? "-"}, ${m.third.performance}; blocking ${f}, ${t("second") ?? "-"}, ${th} ms (${whole} full round${whole === 1 ? "" : "s"}): ${say}.${where}` });
    }
  }
  const st = safOk && live(safOk) && safOk.timeline.samples, seen = rc && rc.state.world === "live" && clean(rc.window), cs = seen ? rc.startRate : null, cr = seen ? rc.restRate : null;
  if (st) {
    const moved = st.filter((x) => x[0] >= 4900 && x[0] <= 55000).map((x) => x[5] || 0), mouse = moved.length && moved[moved.length - 1] > moved[0];
    const s1 = drawRate(st, 4900, 30100), s2 = drawRate(st, 29900, 55000);
    if (num(s1) && num(s2)) {
      const unfocused = st.some((x) => x[0] >= 4900 && x[0] <= 55000 && x[3] === 0);
      const say = unfocused ? "Safari was not the active window all the time, so not settled" : mouse ? "the mouse moved over the page, so not settled" : s2 <= 0.5 ? (s1 >= 1 ? "the opening camera move was counted, not rest" : "quiet from the start") : !num(cr) ? "redraws at rest, and no Chrome number to compare" : cr > 0.5 ? "both redraw at rest" : "Safari really redraws more at rest; see events in safari.json";
      answers.push({ q: "Safari redraws", text: `Safari redraws a second: ${s1} at 5 to 30 s, ${s2} after 30 s; Chrome ${cs ?? "-"} and ${cr ?? "-"}: ${say}.` });
    }
  }
  const loads = [["Mac", saf], ...Object.entries(sims).map(([n, s]) => [n + " SIM", s])].filter(([, s]) => s.cold && s.cold.result).map(([n, s]) => `${n} ${s.cold.result.kib} KiB ${s.cold.timeline.lcpMs ?? "?"} ms, warm ${s.warm && s.warm.result ? `${s.warm.result.kib} KiB ${s.warm.timeline.lcpMs ?? "?"} ms` : "-"}`);
  if (rc && rc.window && !rc.window.clean) notes.push(`Chrome redraws not counted: ${rc.window.window}, ${rc.window.tries} tries`);
  if (loads.length) answers.push({ q: "Safari loads", text: `Safari, bytes and largest paint, cold load: ${loads.join("; ")}.` });

  // ---- what the fixes need, in the same file: names, not only numbers
  const audits = {}, heaviest = {};
  for (const [name, e] of Object.entries(lh)) {
    // every run counts: some findings only show once the scene is up
    const a = {}, ls = e.runs.map((r) => r.file && gz(r.file)).filter(Boolean), items = (k) => ls.flatMap((l) => ((l.audits[k] || {}).details || {}).items || []), once = (x) => [...new Map(x.map((v) => [JSON.stringify(v), v])).values()];
    const old = once(items("deprecations").map((x) => `${String(x.value).slice(0, 200)} @ ${x.source ? `${String(x.source.url).replace(/^https?:\/\/[^/]+/, "").split("?")[0]}:${x.source.line + 1}` : "?"}`)), con = once(items("color-contrast").map((x) => ({ selector: String((x.node || {}).selector).slice(0, 160), why: String((x.node || {}).explanation).replace(/\s+/g, " ").slice(0, 260) }))).slice(0, 12);
    if (old.length) a.deprecations = old.slice(0, 12); if (con.length) a.contrast = con; if (Object.keys(a).length) audits[name] = a;
  }
  for (const t of TYPES) { const net = gz(`use-${t}-network.json.gz`); if (net) heaviest[t] = net.filter((x) => x.bytes).sort((a, b) => b.bytes - a.bytes).slice(0, 10).map((x) => `${r0(x.bytes / 1024)} KiB ${String(x.path).slice(0, 120)}`); }
  if (phone) heaviest["home phone"] = phone.network.filter((x) => x.bytes).sort((a, b) => b.bytes - a.bytes).slice(0, 10).map((x) => `${r0(x.bytes / 1024)} KiB ${String(x.path).slice(0, 120)}`);
  const pick = (v) => v && { window: v.window, startRate: v.startRate, restRate: v.restRate, perFiveSeconds: v.perFiveSeconds, pointerMoved: v.timeline.pointerMoved, pointerSame: v.timeline.pointerSame, bodySizeChanges: v.timeline.events.bodySize || 0 };
  const windows = { atRest: restWin, moving: moveWin, redraws: rc ? rc.window : undefined, safariCold: saf.cold && saf.cold.window, safariWarm: saf.warm && saf.warm.window, safariTries: saf.tries };
  const details = { windows, audits, heaviest, firstVisit: fv && { medians: fv.median, eachFirst: fv.rounds.flat().filter((x) => x.step === "first").map((x) => ({ performance: x.performance, tbt: x.tbt, lcp: x.lcp })), longTasks: fv.longTasksFirstVisit }, memory: mem && Object.fromEntries(["cacheOn", "cleanedEveryVisit", "cacheOff"].map((k) => [k, mem[k].map((m) => (m.failed ? m : { startMB: m.start.heapMB, endMB: m.end.heapMB, growthMB: rise(m), documents: m.end.documents, buffersMB: [m.start.buffersMB, m.end.buffersMB], restoredFromCache: m.restoredFromCache, ...(num((m.each[0] || {}).heapMB) ? { eachVisitMB: m.each.map((x) => x.heapMB) } : {}), heapByKind: m.heapByKind })) ])), phoneScrolls: ps, pictures: pics && { late: pics.map((x) => (x.failed ? x : { article: x.article, form: x.form, shift: x.shift, wholeVisit: x.wholeVisit })), sizes: [...new Map(pics.flatMap((x) => (x.images || []).map((i) => [i.file, `${i.width}x${i.height} ${i.file} (${x.article}, ${i.in})`]))).values()] }, safari: { cold: pick(saf.cold), warm: pick(saf.warm) }, chromeRedraws: rc && { window: rc.window, startRate: rc.startRate, restRate: rc.restRate }, weights: cs8 && cs8.weights.map((x) => (x.failed ? x : { ...x, files: x.files.slice(0, 6).map(([p, b]) => `${r0(b / 1024)} KiB ${p}`) })), presses: Object.fromEntries(Object.entries(use).map(([t, u]) => [t, u.interactionMs])) };

  // ---- home again with still pictures: only after a miss, and never part of the
  // table, its counts or the exit code
  const because = homeMissed(sum), s2 = json("stills/summary.json"); let homeStills = { ran: false, why: because.length ? "home missed, but the second measurement gave nothing" : lh["home mobile"] || use.home ? "home met its load and response time limits" : "home was not measured" };
  if (s2) {
    const e = (f) => (s2.lighthouse || {})["home " + f], u = (s2.use || {}).home, n = (f) => (e(f) ? e(f).runs.filter((r) => num(r.lcp)).length : 0), locked2 = !!((run.windows || {})["home-stills"] || {}).locked;
    const states = [...FORMS.flatMap(([f]) => (e(f) ? e(f).runs.map((r) => r.world && r.world.state) : [])), ...(u ? [u.world && u.world.state] : [])], shown = states.length > 0 && states.every((x) => x === "static");
    const got = { lcpMs: Object.fromEntries(FORMS.map(([f, l]) => [l, e(f) ? e(f).median.lcp : null])), performance: Object.fromEntries(FORMS.map(([f, l]) => [l, e(f) ? e(f).median.performance : null])), tbtMs: Object.fromEntries(FORMS.map(([f, l]) => [l, e(f) ? e(f).median.tbt : null])), runs: { phone: n("mobile"), desktop: n("desktop") }, interactionMs: Object.fromEntries(["phone", "desktop"].map((f) => [f, u && u.interactionMs && u.interactionMs[f] ? u.interactionMs[f].middle : null])), longestTaskMs: u ? u.longestTaskMs : null, weightKiB: u && u.weightKiB ? u.weightKiB.all : null };
    const check = because.map((b) => { const f = b.form === "phone" ? "mobile" : "desktop", v = b.id === "L5" ? (n(f) >= 5 ? got.lcpMs[b.form] : null) : u && !locked2 && clean(u.interactionMs && u.interactionMs.window) ? got.interactionMs[b.form] : null, bad = b.id === "L5" ? got.lcpMs[b.form] > 2500 : got.interactionMs[b.form] > 200; return { ...b, limit: b.id === "L5" ? 2500 : 200, withStills: b.id === "L5" ? got.lcpMs[b.form] : got.interactionMs[b.form], outcome: !shown ? "not settled" : bad ? "still missed" : num(v) ? "met" : "unmeasured" }; });
    homeStills = { ran: true, note: "separate measurement, not part of the table's pass or miss", setting: "sessionStorage terrain-tier 0, the site's own note for a device that is too slow", stillsShown: shown, why: because, check, ...got };
    const unit = (c, v) => (!num(v) ? "-" : c.id === "L5" ? sec(v) + " s" : v + " ms");
    answers.push({ q: "home with stills", text: `Stills on home (extra run, not in the table): ${check.map((c) => `${c.id} ${c.form} ${unit(c, c.value)} live, ${unit(c, c.withStills)} stills, ${c.outcome}`).join("; ")}${shown ? "" : " (the stills did not show in every run)"}.` });
  } else if (because.length) answers.push({ q: "home with stills", text: "Stills on home: home missed, but the second measurement gave nothing." });

  const same = crypto.createHash("sha256").update(fs.readFileSync(path.join(KIT, "limits.md"))).digest("hex") === LIMITS_SHA;
  if (!same) notes.unshift("limits.md differs from the one this table was written for");
  if (sum.failed) notes.push("Chrome run stopped early: " + String(sum.failed).split("\n")[0]);
  for (const [t, u] of Object.entries(use)) if (u.errors && u.errors.length) notes.push(`script errors on ${t}: ${u.errors[0]}`);
  const asked = run.parts || null, shown = asked ? rows.filter((r) => r.part.split(" ").some((p) => asked.includes(p)) || (r.status !== "unmeasured")) : rows;
  const must = shown.filter((r) => r.status === "miss" && !/\(info/.test(r.check)).length;
  const count = (s) => shown.filter((r) => r.status === s).length;
  const result = { kit: 2, commit: run.commit || null, ref: run.ref || null, at: run.at || null, minutes: run.minutes ?? null, complete: !!run.complete, parts: asked || "all", machine: sum.machine || run.machine || null, power: run.power || null, limits: same ? "unchanged" : "CHANGED", counts: { pass: count("pass"), miss: count("miss"), unmeasured: count("unmeasured") }, mustMisses: must, table: shown.map(({ part, ...x }) => x), answers, misses, homeStills, details, notes };
  // error texts can name a folder: the home folder never leaves this Mac
  const bare = (t) => t.split(process.env.HOME || "\0").join("~").replace(/\/(Users|home)\/[^\/\s"\\]+/g, "~");
  fs.writeFileSync(path.join(dir, "results.json"), bare(JSON.stringify(result, null, 1)));
  // The raw samples behind P2, U1 to U3, B3, R2, W1 and W2, so that anyone can work
  // the rows out again. Numbers, the site's own addresses and labels only: nothing
  // about this Mac beyond its model, and no window or program but Chrome and Safari.
  const load = (v) => v && { window: v.window, state: v.state, lcpMs: v.timeline.lcpMs, settledMs: v.timeline.settledMs, probeAtMs: v.timeline.probeAt, hiddenAt: v.timeline.hiddenAt, eachSecond: v.timeline.samples, before: v.result && v.result.before, after: v.result && v.result.after, scroll: v.result && v.result.scroll, explore: v.result && v.result.explore };
  const samples = { commit: result.commit, at: result.at, about: {
    rest: "every 5 s from about 30 s after load: [seconds, processor seconds of all Chrome processes, seconds the main thread was busy, redraws]. P2 = last processor seconds / last seconds; P1 the same with the main thread",
    frames: "scroll and pointer: every frame time in ms, and how often the scene drew meanwhile. U3 = the larger middle value",
    presses: "five new visits a form: [pressed, event, ms to the next picture, ms until the scripts were done]. U1 = middle of the five slowest",
    safari: "eachSecond: [ms since the page began, redraws so far, visible, focused, mode, pointer moves, pointer rests]. B3 = live in before and after; U3 = the larger middle value of scroll and explore",
    shifts: "[ms since the page began, shift]. U2 = their sum", memory: "MB at the start, after every visit where it was cleaned up then, and at the end" },
    chrome: json("samples-chrome.json"), safari: { cold: load(saf.cold), warm: load(saf.warm), tries: saf.tries }, reading: cs8 && cs8.reading, weights: cs8 && cs8.weights.map((x) => (x.failed ? x : { form: x.form, theme: x.theme, time: x.time, high: x.high, kib: x.kib, bytes: x.files })), memory: mem, phoneScrolls: ps, pictures: pics };
  fs.writeFileSync(path.join(dir, "samples.json"), bare(JSON.stringify(samples)));

  // ---- at most 40 lines
  const head = [`Mac check: ${(run.ref || "?")} ${String(run.commit || "").slice(0, 7)}, ${count("pass")} pass, ${count("miss")} miss, ${count("unmeasured")} unmeasured${run.complete ? "" : ", STOPPED EARLY"}${run.power ? ", on " + run.power : ""}`];
  const line = (a, b, c, d, e) => `${a.padEnd(4)}${cut(b, 40).padEnd(41)}${c.padEnd(17)}${(e || "").padEnd(11)}${d}`.trimEnd();
  const body = [line("id", "check", "limit", "result", "status"), ...shown.map((r) => line(r.id, r.check, r.limit, r.result, r.status))];
  const tail = [...answers.map((a) => a.text)], last = `files: ${dir}`;
  // what limits the numbers comes first; when the lines run out, the rest share the last one
  const heavy = /limits|network|locked|covered|front|stopped|killed|npm|used the page/, sorted = [...notes.filter((n) => heavy.test(n)), ...notes.filter((n) => !heavy.test(n))];
  const room = Math.max(1, LINES - head.length - body.length - tail.length - 1), extra = sorted.length > room ? [...sorted.slice(0, room - 1), sorted.slice(room - 1).join("; ")] : sorted;
  return { result, text: [...head, ...body, ...tail, ...extra.map((n) => "note: " + n), last].map((l) => cut(l, l === last ? 400 : l.startsWith("Memory") || l.startsWith("Pictures") || l.startsWith("First") || l.startsWith("Safari") || l.startsWith("Stills") || l.startsWith("note") ? 260 : WIDTH + 18)).slice(0, LINES).join("\n") };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2]; if (!dir || !fs.existsSync(dir)) { console.error("usage: node report.mjs <run folder>"); process.exit(2); }
  console.log(build(path.resolve(dir)).text);
}
