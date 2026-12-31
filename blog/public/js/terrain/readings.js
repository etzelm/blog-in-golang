// "Bend now": the few live readings named in one quiet line, each with where it
// comes from and when it was read. Pure, but for renderReadings (its DOM).
// A reading that is missing is left out; an old one carries its time in the
// line itself, so it never passes for the present moment.

import { toKm } from "./wx.js";
import { THRESHOLD_MM, CREST_LON } from "./snow.js";
import { flowWord } from "./flow.js";

const MIN = 60000;
// airport reports come every 20 to 60 minutes, the gauges send hourly, the
// snow model runs once a day
export const OLD_MS = { obs: 75 * MIN, flow: 3 * 60 * MIN, snow: 50 * 60 * MIN };
export const FT = 1 / 0.3048;
const STEP_M = 50;
// a snow line under this lies in Bend itself (1,100 m)
const BEND_M = 1150;

const formats = new Map();
function say(ms, kind, zone = "America/Los_Angeles") {
  if (!formats.has(zone + kind)) formats.set(zone + kind, new Intl.DateTimeFormat("en-US", { timeZone: zone, ...(kind === "day" ? { month: "short", day: "numeric" } : { hour: "numeric", minute: "2-digit" }) }));
  return formats.get(zone + kind).format(ms);
}

// snowLineM: the height that best parts bare ground from snow, east of the
// crest (the side seen from Bend), from the snow model's cells and our own
// ground heights. 0 when snow lies everywhere, null when there is none, or
// when the station fit is all there is and it has no snow.
const lines = new WeakMap();
export function snowLineM(s, heightAt, lon0, lat0) {
  if (!s) return null;
  if (s.source !== "snodas") return s.fit.mmPerKm > 0 ? Math.max(0, 1000 * s.fit.zeroKm + (1000 * THRESHOLD_MM) / s.fit.mmPerKm) : null;
  if (lines.has(s)) return lines.get(s);
  const depth = atob(s.depth);
  const bare = [];
  const white = [];
  for (let r = 0; r < s.rows; r++) {
    for (let c = 0; c < s.cols; c++) {
      const code = depth.charCodeAt(r * s.cols + c);
      const lon = s.west + (c + 0.5) * s.step;
      if (code === 255 || lon < CREST_LON) continue;
      const h = heightAt(...toKm(lon, s.north - (r + 0.5) * s.step, lon0, lat0));
      if (h === null || !Number.isFinite(h)) continue;
      const b = Math.max(0, Math.round(h / STEP_M));
      const to = code * 10 >= THRESHOLD_MM ? white : bare;
      to[b] = (to[b] || 0) + 1;
    }
  }
  const top = Math.max(bare.length, white.length);
  const sum = (a, from, to) => { let n = 0; for (let i = from; i < to; i++) n += a[i] || 0; return n; };
  let best = null;
  let least = Infinity;
  if (sum(white, 0, top)) {
    for (let b = 0; b <= top; b++) {
      const wrong = sum(white, 0, b) + sum(bare, b, top);
      if (wrong < least) [best, least] = [b * STEP_M, wrong];
    }
    if (best >= top * STEP_M) best = null;
  }
  lines.set(s, best);
  return best;
}

// the airport's words come in capitals: "Freezing Fog"
const lower = (s) => s.toLowerCase();

// readings(snap, opts): [{ id, text, more, detail }]. text is always shown,
// more only where there is room. opts: { now (ms), line (snow line in m, or
// null), extra (a line about lights, fires, smoke or fog, with the time it was
// read where that says how old it is, or null), denied (the sky in our own
// words where the satellite denies the airport's, else "") }
export function readings(snap, opts) {
  const out = [];
  const now = opts.now - (snap.skewMs || 0);
  // the hour, with the day when that was not today
  const when = (t) => say(t, "time") + (say(t, "day") === say(now, "day") ? "" : ` on ${say(t, "day")}`);
  // an old reading in the line says its age plainly, beside a clock that runs
  const ago = (t) => {
    const m = Math.max(1, Math.round((now - t) / MIN));
    return m < 120 ? ` ${m} min ago` : say(t, "day") === say(now, "day") ? ` ${Math.floor(m / 60)} hours ago` : ` on ${say(t, "day")}`;
  };
  const b = snap.bend;
  if (b && b.tempF != null) {
    const t = Date.parse(b.time);
    const old = b.stale || now - t > OLD_MS.obs;
    out.push({ id: "temp", text: `${b.tempF}°F${b.name === "Bend" ? "" : ` in ${b.name}`}${old ? ago(t) : ""}`, more: lower(opts.denied || b.text || ""), detail: `Measured at ${b.name} airport (${b.station}) at ${when(t)}. From the National Weather Service.` });
  }
  const s = snap.snow;
  if (s && opts.line !== null && opts.line !== undefined) {
    const t = Date.parse(s.time);
    const old = s.stale || now - t > OLD_MS.snow;
    const ft = `${(Math.round((opts.line * FT) / 100) * 100).toLocaleString("en-US")} ft`;
    out.push({
      id: "snow",
      text: `snow ${opts.line > BEND_M ? `line ${ft}` : "down to Bend"}${old ? ` on ${say(t, "day")}` : ""}`,
      more: "",
      detail: s.source === "snodas" ? `Estimated from NOAA's daily snow model (SNODAS) for ${say(t, "day")}: above this height most ground east of the crest has snow.` : `Estimated from ${s.fit.n} mountain snow stations (USDA SNOTEL) read at ${when(t)}.`,
    });
  }
  const g = snap.flow && (snap.flow.gauges.find((x) => x.id === "14064500") || snap.flow.gauges.find((x) => x.river === "Deschutes River"));
  if (g) {
    const old = g.stale || now - g.time > OLD_MS.flow;
    out.push({ id: "river", text: `Deschutes ${Math.round(g.cfs).toLocaleString("en-US")} cfs${old ? ago(g.time) : ""}`, more: "", detail: `${g.name}, measured at ${when(g.time)}: ${flowWord(g.pct)} for the month. ${g.agency === "usgs" ? "From the U.S. Geological Survey" : "From the Oregon Water Resources Department"}, provisional.` });
  }
  if (opts.extra) {
    const { text, detail, time } = opts.extra;
    const t = time ? Date.parse(time) : now;
    out.push({ id: "extra", text: `${text}${now - t > OLD_MS.obs ? ago(t) : ""}`, more: "", detail: !time || detail.includes(say(t, "time")) ? detail : `${detail} Read at ${when(t)}.` });
  }
  return out;
}

// draws the line into el, one button per reading. Texts change in place, so an open
// detail and the keyboard's place survive a refresh
export function renderReadings(el, list, label) {
  const doc = el.ownerDocument;
  const ids = list.map((r) => r.id).join();
  el.hidden = !list.length;
  if (el.dataset.ids !== ids) {
    const held = doc.activeElement && el.contains(doc.activeElement) ? doc.activeElement.dataset.reading : "";
    const open = el.dataset.open || "";
    el.dataset.ids = ids;
    el.innerHTML = '<p class="now-line"><span class="now-place"></span></p><p class="now-detail" id="now-detail" hidden></p>';
    for (const r of list) {
      const b = doc.createElement("button");
      b.type = "button";
      b.dataset.reading = r.id;
      b.setAttribute("aria-controls", "now-detail");
      b.innerHTML = '<span class="now-text"></span><span class="now-more"></span>';
      el.firstChild.append(b);
      if (held === r.id) b.focus();
    }
    el.dataset.open = list.some((r) => r.id === open) ? open : "";
  }
  el.querySelector(".now-place").textContent = label;
  for (const r of list) {
    const b = el.querySelector(`[data-reading="${r.id}"]`);
    b.querySelector(".now-text").textContent = r.text;
    b.querySelector(".now-more").textContent = r.more ? `, ${r.more}` : "";
    b.dataset.detail = r.detail;
  }
  show(el);
  fitReadings(el);
}

// one row: where the readings need two, on a phone, the remark about the valley, the
// smoke or the lights goes first, then the airport's words. The box would grow
// over the mountains
export function fitReadings(el) {
  const line = el.firstElementChild;
  if (!line || el.hidden) return;
  const high = () => line.offsetHeight > 1.5 * line.firstElementChild.offsetHeight;
  line.classList.remove("is-short", "is-shortest");
  if (high()) line.classList.add("is-short");
  if (high()) line.classList.add("is-shortest");
}

// a press on a reading shows its detail under the line, a second one hides it.
// Not a listener on each button: those would outlive the scene and keep all of
// it in memory with a page that the browser holds for the back button
export function pressReading(el, target) {
  const b = target.closest("[data-reading]");
  if (!b) return;
  el.dataset.open = el.dataset.open === b.dataset.reading ? "" : b.dataset.reading;
  show(el);
}

function show(el) {
  const on = el.dataset.open;
  const d = el.querySelector(".now-detail");
  let text = "";
  el.querySelectorAll("button").forEach((b) => {
    const is = b.dataset.reading === on;
    b.setAttribute("aria-expanded", String(is));
    if (is) text = b.dataset.detail;
  });
  d.textContent = text;
  d.hidden = !text;
}
