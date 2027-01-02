// The time machine's panel: driven as a visitor drives it, with stand-ins for
// the network and the scene.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { open, at, caption, factList, midnight, EASE_MS, VIEWS } from "../../../blog/public/js/terrain/moments.js";
import { precipTexture, validSnapshot } from "../../../blog/public/js/terrain/wx.js";
import { validSmoke } from "../../../blog/public/js/terrain/smoke.js";

const utc = (s) => Date.parse(s + "Z");
const MIN = 60000, HOUR = 60 * MIN;
const NOW = utc("2026-12-28T22:14:00"); // 2:14 PM in Bend
const tick = () => new Promise((r) => setTimeout(r, 0));
const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

const FACTS = [{ kind: "recorded", text: "Bend airport reported 40 degrees F.", source: "Iowa Environmental Mesonet", url: "https://mesonet.agron.iastate.edu/" }];
const storm = (kp) => ({ source: "swpc", kp, visible: true, probability: 60, edgeLat: 42.3 });
const LIGHTS = { from: "2024-05-11T01:00:00Z", to: "2024-05-11T13:00:00Z", facts: FACTS, frames: [
  { v: 1, now: "2024-05-11T01:00:00Z", aurora: storm(9) },
  { v: 1, now: "2024-05-11T03:00:00Z", aurora: storm(8.33) },
] };
const FIRES = { from: "2024-09-09T22:00:00Z", to: "2024-09-10T22:00:00Z", facts: FACTS, frames: [{ v: 1, now: "2024-09-09T22:00:00Z" }], fires: { rows: [[43.9, -121.7, 0.4, 0.4, 420, 375, 12], [43.8, -121.8, 0.4, 0.4, 733, 375, 30], [43.8, -121.9, 1, 1, 733, 1000, 8]] } };
const INDEX = { v: 1, days: [
  { id: "2024-05-10", title: "Northern lights", label: "May 10, 2024", from: LIGHTS.from, to: LIGHTS.to, at: "2024-05-11T06:45:00Z", file: "2024-05-10.json?v=aa" },
  { id: "2024-09-10", title: "Wildfires", label: "September 10, 2024", from: FIRES.from, to: FIRES.to, at: "2024-09-10T10:20:00Z", file: "2024-09-10.json?v=bb" },
] };
const BASE = "http://localhost:3000/public/terrain/moments/";
const LIGHTS_URL = BASE + "2024-05-10.json?v=aa", FIRES_URL = BASE + "2024-09-10.json?v=bb";

let p; // the open page
function page(o = {}) {
  document.body.innerHTML = '<div data-panel hidden></div><button data-b>Time machine</button><button data-other>other</button>';
  const panel = document.querySelector("[data-panel]"), button = document.querySelector("[data-b]");
  const answers = { "/public/terrain/moments/index.json?v=1": async () => INDEX, [LIGHTS_URL]: async () => LIGHTS, [FIRES_URL]: async () => FIRES, ...o.answers };
  const s = { panel, button, asked: [], went: [], closed: vi.fn() };
  s.m = open({
    panel, button, index: "/public/terrain/moments/index.json?v=1", now: () => NOW, closed: s.closed, alone: () => !!o.alone && s.went.length > 0,
    get: (u) => { s.asked.push(u); return answers[u](); },
    travel: (ms, raw, ease, view) => s.went.push({ ms, raw, ease, view }),
  });
  s.range = panel.querySelector("input[type=range]");
  s.radio = (id) => panel.querySelector(`input[value="${id}"]`);
  s.note = () => panel.querySelector("[role=status]").textContent;
  s.slide = (ms) => { s.range.value = String(ms); s.range.dispatchEvent(new Event("input", { bubbles: true })); };
  s.last = () => s.went.at(-1);
  s.key = (key, el = document.activeElement) => { const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };
  return s;
}
const ready = async (o) => { p = page(o); await tick(); return p; };
const pick = async (id) => { p.radio(id).click(); await tick(); };

afterEach(() => { document.body.innerHTML = ""; });

describe("opening the panel", () => {
  it("changes nothing in the picture, and says so", async () => {
    await ready();
    expect(p.went).toEqual([]);
    expect(p.panel.hidden).toBe(false);
    expect(p.note()).toBe("Pick a recorded day, or slide through today.");
    expect(p.button.textContent).toBe("Back to now");
    expect(document.activeElement).toBe(p.range);
    expect([p.range.getAttribute("aria-label"), p.range.getAttribute("aria-valuetext")]).toEqual(["Time in Bend", "Today, 2:14 PM"]);
    expect(p.panel.querySelector(".past-when").textContent).toBe("2:14 PM");
    // 14 h 14 min of 23 h 59 min
    expect(Number(p.range.style.getPropertyValue("--k"))).toBeCloseTo(854 / 1439, 6);
  });

  it("offers today and the recorded days as one group of radios with names", async () => {
    await ready();
    const group = p.panel.querySelector("[role=radiogroup]");
    expect(group.getAttribute("aria-label")).toBe("Day");
    const radios = [...group.querySelectorAll("input")];
    expect(radios.map((r) => [r.type, r.name, r.value, r.checked, r.labels[0].textContent])).toEqual([
      ["radio", "past-day", "today", true, "Today"],
      ["radio", "past-day", "2024-05-10", false, "Northern lights, May 10, 2024"],
      ["radio", "past-day", "2024-09-10", false, "Wildfires, September 10, 2024"],
    ]);
    // the days themselves are asked for when they are picked
    expect(p.asked).toEqual(["/public/terrain/moments/index.json?v=1"]);
  });

  it("spans Bend's own day, midnight to the last minute", async () => {
    await ready();
    expect([Number(p.range.min), Number(p.range.max)]).toEqual([utc("2026-12-28T08:00:00"), utc("2026-12-29T07:59:00")]);
  });

  it("still has today when the list of days does not come", async () => {
    await ready({ answers: { "/public/terrain/moments/index.json?v=1": async () => { throw new Error("offline"); } } });
    expect(p.note()).toBe("The recorded days could not be loaded. Today still works.");
    p.slide(NOW - HOUR);
    expect(p.last().raw).toBeNull();
  });

  it("does not touch the page when the list, or its failure, comes after closing", async () => {
    for (const how of ["resolve", "reject"]) {
      const d = deferred();
      p = page({ answers: { "/public/terrain/moments/index.json?v=1": () => d.p } });
      p.m.close();
      d[how](how === "resolve" ? INDEX : new Error("late"));
      await tick();
      expect([p.panel.hidden, p.panel.childElementCount]).toEqual([true, 0]);
    }
  });
});

describe("another hour of today", () => {
  it("follows the slider at once, without weather", async () => {
    await ready();
    p.slide(utc("2026-12-29T02:00:00"));
    expect(p.last()).toEqual({ ms: utc("2026-12-29T02:00:00"), raw: null, ease: 0, view: undefined });
    expect(p.note()).toBe("Today's sky at this hour, worked out, without weather.");
    expect(p.range.getAttribute("aria-valuetext")).toBe("Today, 6:00 PM");
    expect(p.panel.querySelector(".past-when").textContent).toBe("6:00 PM");
  });

  it("goes back to it, eased, from a recorded day, giving up that day's place", async () => {
    await ready();
    await pick("2024-09-10");
    await pick("today");
    expect(p.last()).toEqual({ ms: NOW, raw: null, ease: EASE_MS, view: null });
    expect(p.note()).toBe("Today's sky at this hour, worked out, without weather.");
    expect(p.panel.querySelector("details").hidden).toBe(true);
  });
});

describe("a recorded day", () => {
  it("opens at its own moment, with its record, its place to stand and its facts", async () => {
    await ready();
    await pick("2024-09-10");
    expect(p.asked.at(-1)).toBe(FIRES_URL);
    const w = p.last();
    expect([w.ms, w.ease, w.view]).toEqual([utc("2024-09-10T10:20:00"), EASE_MS, VIEWS["2024-09-10"]]);
    expect(w.raw.fires.d).toHaveLength(3);
    expect([Number(p.range.min), Number(p.range.max)]).toEqual([Date.parse(FIRES.from), Date.parse(FIRES.to)]);
    expect(p.range.getAttribute("aria-valuetext")).toBe("September 10, 2024, 3:20 AM");
    expect(p.note()).toBe("September 10, 2024. Satellites had marked 3 hot spots by now. Seen from Lava Butte, south of Bend.");
    expect([...p.panel.querySelectorAll("details h3")].map((h) => h.textContent)).toEqual(["Recorded"]);
    await pick("2024-05-10");
    expect(p.last().view).toBe(VIEWS["2024-05-10"]);
    // a day without a place of its own is seen from the page's
    await ready({ answers: { "/public/terrain/moments/index.json?v=1": async () => ({ v: 1, days: [{ ...INDEX.days[0], id: "other" }] }) } });
    await pick("other");
    expect(p.last().view).toBeNull();
  });

  it("tells those who cannot see it that the page has gone, and only while it has", async () => {
    const said = () => p.panel.querySelector("p.visually-hidden").textContent;
    await ready();
    await pick("2024-05-10");
    expect(said()).toBe("");
    await ready({ alone: true });
    expect(said()).toBe("");
    await pick("2024-05-10");
    expect(said()).toBe("The rest of the page is hidden. Back to now brings it back.");
    const node = p.panel.querySelector("p.visually-hidden").firstChild;
    await pick("2024-09-10");
    expect(p.panel.querySelector("p.visually-hidden").firstChild).toBe(node);
  });

  it("sends the record again only when it changes along the slider", async () => {
    await ready();
    await pick("2024-05-10");
    p.slide(utc("2024-05-11T07:00:00"));
    // same three hours: only the clock moves, and the camera is left alone
    expect(p.last()).toEqual({ ms: utc("2024-05-11T07:00:00"), raw: undefined, ease: 0, view: undefined });
    p.slide(utc("2024-05-11T02:50:00"));
    expect(p.last().raw.aurora.kp).toBe(9);
  });

  it("says when the lights cannot be seen for the twilight", async () => {
    await ready();
    await pick("2024-05-10");
    expect(p.note()).toBe("May 10, 2024. Storm strength Kp 8.3 of 9. Drawn as faint as the eye saw it, from Pilot Butte.");
    p.slide(utc("2024-05-11T03:20:00")); // 8:20 PM: the sun has just set
    expect(p.note()).toBe("May 10, 2024. Storm strength Kp 8.3 of 9, but the sky is still too bright to see the lights.");
  });

  it("does not write the same sentence again, which a screen reader would repeat", async () => {
    await ready();
    await pick("2024-05-10");
    const text = p.panel.querySelector("[role=status]").firstChild;
    p.slide(utc("2024-05-11T06:50:00"));
    expect(p.panel.querySelector("[role=status]").firstChild).toBe(text);
  });

  it("is asked for once however often it is picked", async () => {
    await ready();
    await pick("2024-05-10");
    await pick("2024-09-10");
    await pick("2024-05-10");
    expect(p.asked.filter((u) => u === LIGHTS_URL)).toHaveLength(1);
    // picked again it is sent whole: the scene has shown another day since
    expect(p.last().raw.aurora.kp).toBe(8.33);
  });
});

describe("a day with one recorded moment", () => {
  it("has no slider, and gets it back for another day", async () => {
    await ready({ answers: { "/public/terrain/moments/index.json?v=1": async () => ({ ...INDEX, days: INDEX.days.map((d) => (d.id === "2024-05-10" ? { ...d, from: "2024-05-11T06:42:00Z", to: "2024-05-11T06:48:00Z" } : d)) }) } });
    await pick("2024-05-10");
    expect(p.range.hidden).toBe(true);
    expect(p.panel.querySelector(".past-when").textContent).toBe("11:45 PM");
    await pick("2024-09-10");
    expect(p.range.hidden).toBe(false);
  });
});

describe("a slow or failing network", () => {
  it("says that it loads, and leaves the picture alone meanwhile", async () => {
    const d = deferred();
    await ready({ answers: { [LIGHTS_URL]: () => d.p } });
    await pick("2024-05-10");
    expect([p.note(), p.went]).toEqual(["Loading the record…", []]);
    d.resolve(LIGHTS);
    await tick();
    expect(p.went).toHaveLength(1);
  });

  it("ignores an answer, or a failure, that comes after another pick", async () => {
    for (const how of ["resolve", "reject"]) {
      const d = deferred();
      await ready({ answers: { [LIGHTS_URL]: () => d.p } });
      await pick("2024-05-10");
      await pick("2024-09-10");
      const n = p.went.length, note = p.note();
      d[how](how === "resolve" ? LIGHTS : new Error("late"));
      await tick();
      expect([p.went.length, p.note(), p.radio("2024-09-10").checked]).toEqual([n, note, true]);
    }
  });

  it("ignores an answer, or a failure, that comes after closing", async () => {
    for (const how of ["resolve", "reject"]) {
      const d = deferred();
      await ready({ answers: { [LIGHTS_URL]: () => d.p } });
      await pick("2024-05-10");
      p.m.close();
      d[how](how === "resolve" ? LIGHTS : new Error("late"));
      await tick();
      expect([p.went, p.panel.childElementCount, p.panel.hidden]).toEqual([[], 0, true]);
    }
  });

  it("can be tried again on the same day after a failure", async () => {
    let n = 0;
    await ready({ answers: { [LIGHTS_URL]: async () => { if (!n++) throw new Error("offline"); return LIGHTS; } } });
    p.radio("2024-05-10").focus();
    await pick("2024-05-10");
    expect(p.note()).toBe("This day could not be loaded. Pick it again to retry.");
    expect(p.went).toEqual([]);
    // the same radio, pressed again by the same visitor
    await pick("2024-05-10");
    expect(n).toBe(2);
    expect(p.last().raw.aurora.kp).toBe(8.33);
    expect(p.radio("2024-05-10").checked).toBe(true);
  });

  it("keeps the day that is shown marked, and its slider working, when another fails", async () => {
    await ready({ answers: { [LIGHTS_URL]: async () => { throw new Error("offline"); } } });
    await pick("2024-09-10");
    await pick("2024-05-10");
    expect(p.radio("2024-09-10").checked).toBe(true);
    p.slide(utc("2024-09-10T06:00:00"));
    expect(p.last().raw.fires.d).toHaveLength(1);
  });
});

describe("closing", () => {
  it("goes away with Escape and gives the keyboard back to the button", async () => {
    await ready();
    const outer = vi.fn();
    document.body.addEventListener("keydown", outer);
    p.key("ArrowRight");
    expect(p.closed).not.toHaveBeenCalled();
    expect(outer).toHaveBeenCalledTimes(1);
    p.key("Escape");
    document.body.removeEventListener("keydown", outer);
    // the page's own Escape (leaving explore) does not run as well
    expect(outer).toHaveBeenCalledTimes(1);
    expect(p.closed).toHaveBeenCalledTimes(1);
    expect([p.panel.hidden, p.panel.childElementCount, p.button.textContent]).toEqual([true, 0, "Time machine"]);
    expect(document.activeElement).toBe(p.button);
  });

  it("happens once, and leaves the keyboard where it is when that is elsewhere", async () => {
    await ready();
    document.querySelector("[data-other]").focus();
    p.m.close();
    p.m.close();
    expect(p.closed).toHaveBeenCalledTimes(1);
    expect(document.activeElement.hasAttribute("data-other")).toBe(true);
    // and Escape in the empty panel does nothing more
    p.key("Escape", p.panel);
    expect(p.closed).toHaveBeenCalledTimes(1);
  });

  it("can be cleared for a scene that has ended, with nothing left behind", async () => {
    await ready();
    p.slide(NOW - HOUR);
    p.m.drop();
    p.key("Escape", p.panel);
    expect([p.panel.hidden, p.panel.childElementCount, p.panel.dataset.moved, p.button.textContent]).toEqual([true, 0, undefined, "Time machine"]);
    expect(p.closed).not.toHaveBeenCalled();
  });

  it("starts afresh the next time", async () => {
    await ready();
    p.slide(NOW - HOUR);
    p.m.close();
    expect(p.panel.dataset.moved).toBeUndefined();
  });
});

describe("midnight in Bend", () => {
  it.each([
    ["an ordinary winter day", "2026-12-28T22:14:00", "2026-12-28T08:00:00"],
    ["an ordinary summer day", "2026-07-01T06:59:00", "2026-06-30T07:00:00"],
    ["the day the clocks go forward, before", "2026-03-08T09:30:00", "2026-03-08T08:00:00"],
    ["the day the clocks go forward, after", "2026-03-08T20:00:00", "2026-03-08T08:00:00"],
    ["the day after", "2026-03-09T20:00:00", "2026-03-09T07:00:00"],
    ["the day the clocks go back, before", "2026-11-01T08:30:00", "2026-11-01T07:00:00"],
    ["the day the clocks go back, after", "2026-11-01T20:00:00", "2026-11-01T07:00:00"],
    ["the day after", "2026-11-02T20:00:00", "2026-11-02T08:00:00"],
    ["the last minute of a year", "2027-01-01T07:59:00", "2026-12-31T08:00:00"],
    ["midnight itself", "2026-12-28T08:00:00", "2026-12-28T08:00:00"],
  ])("%s", (_, now, want) => {
    expect(new Date(midnight(utc(now))).toISOString()).toBe(new Date(utc(want)).toISOString());
  });

  it("gives the slider 23 hours on one of those days and 25 on the other", async () => {
    for (const [now, hours] of [["2026-03-08T20:00:00", 23], ["2026-11-01T20:00:00", 25]]) {
      document.body.innerHTML = '<div data-panel></div><button data-b>x</button>';
      const panel = document.querySelector("[data-panel]");
      open({ panel, button: document.querySelector("[data-b]"), index: "/i", now: () => utc(now), get: async () => ({ days: [] }), travel() {}, closed() {}, alone: () => false });
      const r = panel.querySelector("input[type=range]");
      expect(Number(r.max) - Number(r.min)).toBe(hours * HOUR - MIN);
    }
  });
});

describe("the snapshot of a moment", () => {
  it("is the last record up to then, at the moment's own time", () => {
    const x = at(LIGHTS, utc("2024-05-11T02:59:00"));
    expect(x.raw).toEqual({ v: 1, now: "2024-05-11T02:59:00.000Z", aurora: storm(9) });
    expect(at(LIGHTS, utc("2024-05-11T03:00:00")).raw.aurora.kp).toBe(8.33);
    expect(at(LIGHTS, utc("2024-05-11T03:00:00")).key).not.toBe(x.key);
    // before the first one nothing is known
    expect(at(LIGHTS, utc("2024-05-11T00:59:00")).raw).toEqual({ v: 1, now: "2024-05-11T00:59:00.000Z" });
  });

  it("holds the fires marked by then, for 24 hours, aged to the moment", () => {
    const f = (min) => at(FIRES, Date.parse(FIRES.from) + min * MIN);
    expect(f(419).raw.fires).toEqual({ source: "firms", asOf: "2024-09-10T04:59:00.000Z", d: [] });
    expect([f(420).fires, f(732).fires, f(733).fires, f(1860).fires, f(1861).fires]).toEqual([1, 1, 3, 3, 2]);
    expect(f(733).raw.fires.d[0]).toEqual([43.9, -121.7, 0.4, 0.4, 313, 375, 12]);
    expect(f(420).key).not.toBe(f(733).key);
  });

  it("gives reported clouds and rain a place to be drawn, and says that nothing was measured there", () => {
    const day = (f, o) => ({ id: "2024-09-10", from: "2024-09-10T00:00:00Z", frames: [{ v: 1, now: "2024-09-10T00:00:00Z", ...f }], ...o });
    const deck = (baseM, cover = 1) => ({ clouds: { source: "KBDN", amount: "OVC", cover, baseM } });
    const radar = (d) => at(d, utc("2024-09-10T01:00:00")).raw.radar;
    const rain = [{ lat: 44.09, lon: -121.2, station: "KBDN", intensity: "light", kind: "rain" }];
    const box = radar(day(deck(1600)));
    expect(validSnapshot({ ...at(day(deck(1600)), utc("2024-09-10T01:00:00")).raw, status: "fixture" }, utc("2024-09-10T01:00:00")).radar).toMatchObject({ rows: 75, cols: 145, echo: 0 });
    expect(precipTexture({ radar: box }).px.every((v, i) => (i % 4 === 3 ? v === 255 : v === 0))).toBe(true);
    expect(precipTexture({ radar: radar(day({ localPrecip: rain })), localPrecip: rain }).px.some((v, i) => i % 4 === 0 && v > 0)).toBe(true);
    expect([radar(day({})), radar(day(deck(1600, 0)))]).toEqual([undefined, undefined]);
    expect(radar(day(deck(1600), { fires: { rows: [] } }))).toBeTruthy();
  });

  it("keeps the last smoke map through the hours no satellite image maps it", () => {
    const hms = (density, time) => ({ source: "hms", density, bend: density, coverage: 1, time });
    const day = { ...FIRES, frames: [
      { v: 1, now: "2024-09-10T00:00:00Z", smoke: hms("medium", "2024-09-10T00:00:00Z") },
      { v: 1, now: "2024-09-10T02:00:00Z" },
      { v: 1, now: "2024-09-10T13:00:00Z", smoke: hms("heavy", "2024-09-10T13:00:00Z") },
      { v: 1, now: "2024-09-10T16:00:00Z" },
    ] };
    const s = (t) => at(day, utc(t)).raw.smoke;
    expect(s("2024-09-10T12:59:00")).toEqual(hms("medium", "2024-09-10T00:00:00Z"));
    expect(s("2024-09-10T18:00:00").density).toBe("heavy");
    expect(validSmoke(s("2024-09-10T12:59:00"), utc("2024-09-10T12:59:00"), true).density).toBe("medium");
    // nothing is made up before the first map
    expect(at({ ...day, frames: day.frames.slice(1) }, utc("2024-09-10T03:00:00")).raw.smoke).toBeUndefined();
  });

  it("carries the day's snow, and does not change the day it was read from", () => {
    const day = { ...LIGHTS, snow: { source: "snotel" } };
    const before = JSON.stringify(day);
    expect(at(day, utc("2024-05-11T02:00:00")).raw.snow).toBe(day.snow);
    expect(JSON.stringify(day)).toBe(before);
  });
});

describe("the sentence under the slider", () => {
  const say = (day, raw, fires = 0) => caption(day, { raw, fires });
  it("speaks of the fires, the storm, the airport, or of nothing", () => {
    expect(say({ fires: {} }, {}, 1234)).toBe("Satellites had marked 1,234 hot spots by now. Seen from Lava Butte, south of Bend.");
    expect(say({ fires: {} }, {})).toBe("No satellite pass in this record yet. The fires were already burning. Seen from Lava Butte, south of Bend.");
    expect(say({ fires: {} }, { bend: { visMi: 4 } }, 2)).toBe("Satellites had marked 2 hot spots by now. Bend airport saw 4 mi, and the view is drawn no farther than that.");
    // ten miles is as far as the station counts, and no report says nothing
    for (const visMi of [10, null]) expect(say({ fires: {} }, { bend: { visMi } }, 2)).toContain("Seen from Lava Butte");
    expect(say({}, { aurora: storm(9) })).toBe("Storm strength Kp 9.0 of 9. Drawn as faint as the eye saw it, from Pilot Butte.");
    expect(say({}, { bend: { time: "2026-12-20T18:55:00Z", tempF: 34, visMi: 0.25 } })).toBe("Bend airport at 10:55 AM: 34°F, sight 0.25 mi.");
    expect(say({}, { bend: { time: "2026-12-20T18:55:00Z", tempF: 34 } })).toBe("Bend airport at 10:55 AM: 34°F.");
    expect(say({}, { bend: {} })).toBe("No airport report here for this hour.");
    expect(say({}, {})).toBe("No airport report here for this hour.");
  });
});

describe("what is real", () => {
  const list = (facts) => factList(document, facts);
  const items = (box) => [...box.querySelectorAll("li")].map((l) => l.textContent);
  const fact = (o) => ({ kind: "recorded", text: "A.", source: "NOAA", url: "https://www.noaa.gov/", ...o });

  it("is grouped by how it is known, leaving out empty groups", () => {
    const box = list([fact({ kind: "computed", text: "C.", source: "", url: "" }), fact(), fact({ kind: "modelled", text: "M." })]);
    expect([...box.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["Recorded", "From a weather model", "Calculated"]);
    expect(items(box)).toEqual(["A. NOAA", "M. NOAA", "C."]);
  });

  it("links a source only over https, in a tab that cannot reach back", () => {
    const a = list([fact()]).querySelector("a");
    expect([a.href, a.target, a.rel, a.textContent]).toEqual(["https://www.noaa.gov/", "_blank", "noopener noreferrer", "NOAA"]);
    for (const url of ["http://www.noaa.gov/", "javascript:alert(1)", " https://x.org", "//x.org", "", undefined, "JAVASCRIPT:https://"]) {
      const box = list([fact({ url })]);
      expect(box.querySelector("a")).toBeNull();
      expect(items(box)).toEqual(["A. NOAA"]);
    }
  });

  it("writes texts as text, never as markup", () => {
    const x = '<img src=x onerror="alert(1)">';
    const box = list([fact({ text: x, source: x })]);
    expect(box.querySelector("img")).toBeNull();
    expect(items(box)).toEqual([`${x} ${x}`]);
  });

  it("names the gaps in one line, and what is drawn in their place for clouds and snow", () => {
    const gap = (w) => fact({ kind: "unknown", text: `${w}: no record here yet.`, source: "", url: "" });
    expect(items(list([gap("Air temperature"), gap("Wind")]))).toEqual(["Air temperature, wind."]);
    for (const g of [[gap("Clouds"), gap("Wind")], [gap("Wind"), gap("Clouds")]]) {
      const li = items(list(g));
      expect(li).toHaveLength(2);
      expect(li[1]).toMatch(/^Without a record of clouds the sky is drawn clear/);
    }
    expect(items(list([gap("Clouds at other times of this day")]))[1]).toMatch(/^Without a record of clouds/);
    expect(items(list([gap("Snow on the ground")]))[1]).toMatch(/^Without a record of snow the snow line is only drawn/);
  });

  it("covers every fact of the days that ship, each source with its link", () => {
    const dir = "../blog/public/terrain/moments/";
    for (const d of JSON.parse(readFileSync(dir + "index.json", "utf8")).days) {
      const { facts } = JSON.parse(readFileSync(dir + d.file.split("?")[0], "utf8"));
      const box = list(facts);
      expect([...box.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["recorded", "modelled", "computed", "drawn", "unknown"].flatMap((k) => facts.filter((f) => f.kind === k && f.source).map((f) => f.source)));
      for (const f of facts) {
        const known = f.text.replace(/: no record here yet\.$/, "");
        expect(box.textContent.toLowerCase()).toContain(known.toLowerCase());
      }
    }
  });
});
