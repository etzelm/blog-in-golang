// The time machine: a slim panel that sets the scene to another hour of today
// or to a day that was recorded over Bend. Loaded only when it is opened, with
// the days in public/terrain/moments (built by blog/dev/cmd/moments, sources
// in blog/src/weather/DATA-SOURCES.md). It draws nothing itself: world.js
// shows the moment it is given. What was recorded, what is worked out and what
// nobody has on record is said in the panel, from the day's own list.

import { skyState } from "./astro.js";
export { layer, fronts, ACTIVE_MIN } from "./record.js";

const DAY = 86400000;
const STEP = 10 * 60000;
export const EASE_MS = 900;
// the lights drown in the twilight until the sun is this far down (aurora.js)
const DARK_DEG = -8;
// where to stand for a day that the view from Bend does not show: at and to are
// [latitude, longitude, km above the sea]
export const VIEWS = {
  "2024-05-10": { at: [43.9, -121.17, 1.9], to: [44.16, -121.75, 13], fov: 52 },
  "2024-09-10": { at: [43.83, -121.42, 2.6], to: [43.91, -121.68, 4.4], fov: 32 },
  "2026-12-20": { at: [44.03, -121.02, 2.1], to: [44.07, -121.72, 10.5], fov: 28 },
};

const formats = new Map();
const fmt = (kind, ms, zone = "America/Los_Angeles") => {
  if (!formats.has(kind)) formats.set(kind, new Intl.DateTimeFormat("en-US", { timeZone: zone, ...(kind === "time" ? { hour: "numeric", minute: "2-digit" } : { month: "long", day: "numeric", year: "numeric" }) }));
  return formats.get(kind).format(ms);
};

// the first minute of ms's calendar day in Bend, also when the clocks change
export function midnight(ms, zone = "America/Los_Angeles") {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const read = (t) => Object.fromEntries(f.formatToParts(t).map((p) => [p.type, Number(p.value)]));
  const d = read(ms);
  const want = Date.UTC(d.year, d.month - 1, d.day);
  let t = want + 8 * 3600000;
  for (let i = 0; i < 2; i++) {
    const p = read(t);
    t += want - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return t;
}

// the map box of the live radar with no measurement in it (code 255), so that
// the rain and the clouds a station reported have a place: a recorded day has
// no radar picture
const NO_RADAR = { rows: 75, cols: 145, step: 0.01, north: 44.45, west: -122.4, echo: 0, dbz: "/".repeat(14500) };
// clouds under the view of a fire day would hide the fires
const hides = (day, f) => !!day.fires && !!f.clouds && f.clouds.cover > 0 && f.clouds.baseM < ((VIEWS[day.id] || { at: [0, 0, 0] }).at[2]) * 1000;

// the snapshot of a recorded day at a moment: the last frame up to then, the
// fires a satellite had marked in the 24 hours before, the day's snow. key says
// when it differs from another moment's
export function at(day, ms) {
  let f = null;
  let i = -1;
  while (i + 1 < day.frames.length && Date.parse(day.frames[i + 1].now) <= ms) f = day.frames[++i];
  const raw = { v: 1, ...f, now: new Date(ms).toISOString() };
  if (day.snow) raw.snow = day.snow;
  if (raw.localPrecip || (raw.clouds && raw.clouds.cover > 0 && !hides(day, raw))) raw.radar = { ...NO_RADAR, time: raw.now };
  let n = 0;
  if (day.fires) {
    const m = (ms - Date.parse(day.from)) / 60000;
    const d = day.fires.rows.filter((r) => r[4] <= m && m - r[4] <= 1440).map((r) => [r[0], r[1], r[2], r[3], m - r[4], r[5], r[6]]);
    n = d.length;
    raw.fires = { source: "firms", asOf: raw.now, d };
  }
  return { raw, fires: n, key: `${i} ${n}` };
}

// one sentence on what is seen at this moment
export function caption(day, x, o = {}) {
  const r = x.raw;
  if (day.fires) return x.fires ? `Satellites had marked ${x.fires.toLocaleString("en-US")} hot spots by now.` : "No satellite pass in this record yet. The fires were already burning.";
  if (r.aurora) {
    if (o.low) return `Storm strength Kp ${r.aurora.kp.toFixed(1)} of 9. The lights are not drawn at low quality.`;
    if (o.bright) return `Storm strength Kp ${r.aurora.kp.toFixed(1)} of 9, but the sky is still too bright to see the lights.`;
    return `Storm strength Kp ${r.aurora.kp.toFixed(1)} of 9. Drawn as strong as a camera catches it.`;
  }
  if (r.bend && r.bend.tempF != null) return `Bend airport at ${fmt("time", Date.parse(r.bend.time))}: ${r.bend.tempF}°F${r.bend.visMi != null ? `, sight ${r.bend.visMi} mi` : ""}.`;
  return "No airport report here for this hour.";
}

const GROUPS = [["recorded", "Recorded"], ["modelled", "From a weather model"], ["computed", "Calculated"], ["drawn", "Drawn by us"], ["unknown", "Not on record"]];

function el(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

// facts drawn as short lists, each source a link to its own page
export function factList(doc, facts) {
  const box = el(doc, "div", "past-facts");
  for (const [kind, title] of GROUPS) {
    const some = facts.filter((f) => f.kind === kind);
    if (!some.length) continue;
    box.append(el(doc, "h3", "", title));
    const ul = el(doc, "ul");
    const gaps = [];
    for (const f of some) {
      const gap = /^(.*): no record here yet\.$/.exec(f.text);
      if (gap) {
        gaps.push(gaps.length ? gap[1].charAt(0).toLowerCase() + gap[1].slice(1) : gap[1]);
        continue;
      }
      const li = el(doc, "li", "", f.text + (f.source ? " " : ""));
      if (f.source && /^https:\/\//.test(f.url)) {
        const a = el(doc, "a", "", f.source);
        a.href = f.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        li.append(a);
      } else if (f.source) li.append(f.source);
      ul.append(li);
    }
    if (gaps.length) {
      ul.append(el(doc, "li", "", `${gaps.join(", ")}.`));
      if (gaps.some((g) => /^clouds/i.test(g))) ul.append(el(doc, "li", "", "Without a record of clouds the sky is drawn clear."));
      if (gaps.some((g) => /^snow/i.test(g))) ul.append(el(doc, "li", "", "Without a record of snow the snow line is only drawn, always at the same height."));
    }
    box.append(ul);
  }
  return box;
}

const TODAY = [
  { kind: "computed", text: "The sun, the moon and the stars are worked out for each minute.", source: "", url: "" },
  { kind: "unknown", text: "Weather is measured only for now, so another hour of today shows a clear sky.", source: "", url: "" },
];

const LEFT_OUT = { kind: "drawn", text: "The view stands about as high as the low clouds that the airport reported. They are left out, because they would hide the fires.", source: "", url: "" };

// open(o) fills o.panel and returns { close }. o: { panel, button, index
// (address of the list of days), get (address -> JSON), now(), travel(ms,
// snapshot, ease), low(), closed() }, and drop(), which only clears the panel:
// for a scene that has ended
export function open(o) {
  const { panel, button } = o;
  const doc = panel.ownerDocument;
  const from = midnight(o.now());
  const today = { id: "today", label: "Today", from: new Date(from).toISOString(), to: new Date(midnight(from + 1.5 * DAY) - 60000).toISOString(), today: true };
  let day = today;
  let key = "";
  let shut = false;
  let turn = 0;

  panel.replaceChildren();
  const head = el(doc, "div", "past-head");
  const days = el(doc, "div", "past-days");
  days.setAttribute("role", "radiogroup");
  days.setAttribute("aria-label", "Day");
  const label = button.textContent;
  head.append(days);
  const row = el(doc, "div", "past-row");
  const range = el(doc, "input", "past-range");
  range.type = "range";
  range.setAttribute("aria-label", "Time in Bend");
  const when = el(doc, "span", "past-when");
  when.setAttribute("aria-hidden", "true");
  row.append(range, when);
  const note = el(doc, "p", "past-note");
  note.setAttribute("role", "status");
  const more = el(doc, "details", "past-more");
  more.append(el(doc, "summary", "", "What is real here"));
  // for those who cannot see the card go
  const aside = el(doc, "p", "visually-hidden");
  aside.setAttribute("role", "status");
  panel.append(head, row, note, more, aside);

  const say = (d, ms) => `${d.today ? "Today" : fmt("date", ms)}, ${fmt("time", ms)}`;
  function put(ms, ease) {
    const t = fmt("time", ms);
    when.textContent = t;
    range.setAttribute("aria-valuetext", say(day, ms));
    range.style.setProperty("--k", String((ms - Number(range.min)) / (Number(range.max) - Number(range.min))));
    if (day.today) {
      o.travel(ms, null, ease, ease ? null : undefined);
      note.textContent = "Today's sky at this hour, without weather.";
      return;
    }
    const x = at(day.data, ms);
    o.travel(ms, x.key === key ? undefined : x.raw, ease, ease ? VIEWS[day.id] || null : undefined);
    key = x.key;
    const text = `${fmt("date", ms)}. ${caption(day.data, x, { low: o.low(), bright: skyState(ms).sun.alt > DARK_DEG })}`;
    if (note.textContent !== text) note.textContent = text;
  }
  function facts(list) {
    more.replaceChildren(more.firstChild, factList(doc, list));
  }
  async function pick(d) {
    const mine = ++turn;
    if (!d.today && !d.data) {
      note.textContent = "Loading the record…";
      try {
        d.data = await o.get(new URL(d.file, new URL(o.index, doc.baseURI)).href);
      } catch (e) {
        if (shut || mine !== turn) return;
        // the day still shown is marked again: a marked radio cannot be picked twice
        days.querySelector(`[value="${day.id}"]`).checked = true;
        note.textContent = "This day could not be loaded. Pick it again to retry.";
        return;
      }
      if (shut || mine !== turn) return;
    }
    day = d;
    key = "";
    range.min = String(Date.parse(d.from));
    range.max = String(Date.parse(d.to));
    range.step = String(STEP);
    // one recorded moment has no hours to slide through
    range.hidden = range.max - range.min < STEP;
    const ms = d.today ? o.now() : Date.parse(d.at);
    range.value = String(ms);
    aside.textContent = d.today ? "" : "The rest of the page is hidden while a recorded day is shown. Back to now brings it back.";
    facts(d.today ? TODAY : d.data.frames.some((f) => hides(d.data, f)) ? [...d.data.facts, LEFT_OUT] : d.data.facts);
    if (d.today && !panel.dataset.moved) {
      // opening the panel changes nothing in the picture
      when.textContent = fmt("time", ms);
      range.setAttribute("aria-valuetext", say(d, ms));
      range.style.setProperty("--k", String((ms - Number(range.min)) / (Number(range.max) - Number(range.min))));
      note.textContent = "Pick a recorded day, or slide through today.";
      return;
    }
    put(ms, EASE_MS);
  }
  function add(d) {
    const l = el(doc, "label", "past-day");
    const i = el(doc, "input", "visually-hidden");
    i.type = "radio";
    i.name = "past-day";
    i.value = d.id;
    i.checked = d.today === true;
    i.addEventListener("change", () => {
      panel.dataset.moved = "1";
      pick(d);
    });
    l.append(i, el(doc, "span", "", d.today ? d.label : d.title));
    if (!d.today) l.append(el(doc, "span", "visually-hidden", `, ${d.label}`));
    days.append(l);
  }
  function drop() {
    shut = true;
    panel.hidden = true;
    panel.replaceChildren();
    delete panel.dataset.moved;
    panel.removeEventListener("keydown", onKey);
    button.textContent = label;
  }
  function close() {
    if (shut) return;
    const held = panel.contains(doc.activeElement);
    drop();
    if (held) button.focus();
    o.closed();
  }
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  range.addEventListener("input", () => {
    panel.dataset.moved = "1";
    put(Number(range.value), 0);
  });
  panel.addEventListener("keydown", onKey);
  add(today);
  pick(today);
  panel.hidden = false;
  button.textContent = "Back to now";
  range.focus({ preventScroll: true });
  o.get(o.index).then((list) => {
    if (!shut) for (const d of list.days) add({ ...d });
  }).catch(() => {
    if (!shut) note.textContent = "The recorded days could not be loaded. Today still works.";
  });
  return { close, drop };
}
