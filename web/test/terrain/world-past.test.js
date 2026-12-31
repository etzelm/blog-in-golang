// The time machine in the world: how the scene goes to another moment and comes
// back, what it shows of it, and where the camera stands. Most tests drive the
// scene through a stand-in for moments.js; the last ones use the real one.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { VIEWS, layer, fronts } from "../../../blog/public/js/terrain/moments.js";
import { decode, heightAt } from "../../../blog/public/js/terrain/format.js";
import { toKm } from "../../../blog/public/js/terrain/wx.js";
import { bin } from "./data.js";
import { gridBody } from "./cloudgrid.js";
import { build, fakePast, withPast, MARKUP, start } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse("2026-12-28T22:14:00Z"); // 2:14 PM in Bend
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const live = (o = {}) => ({ v: 1, status: "live", now: iso(NOW), bend: { name: "Bend", station: "KBDN", time: iso(NOW - 9 * MIN), text: "Clear", tempF: 31, stale: false }, clouds: { cover: 0, baseM: null, source: "KBDN" }, precipSource: "none", localPrecip: [], fixture: "", ...o });
const HTML = withPast(MARKUP).replace('data-world-animate="0"', 'data-world-animate="1" data-world-weather="1"')
  .replace("<p data-world-hud></p>", '<p data-world-time></p><p data-world-hud></p><p data-world-wx-text hidden></p><button data-world-time-mode hidden>Time machine</button><button data-world-quality hidden>Auto</button>');
const PHONE = { width: 390, height: 844, media: { "(pointer: coarse)": true, "(pointer: fine)": false } };

async function boot(o = {}) {
  const snap = "snap" in o ? o.snap : live();
  const t = build({ html: HTML, ...o, fetchOver: { "/api/weather": () => (snap ? Promise.resolve({ ok: true, json: async () => snap }) : Promise.reject(new Error("offline"))), ...o.fetchOver } });
  t.win.Date = { now: () => o.now ?? NOW };
  t.win.AbortController = AbortController;
  t.win.localStorage.setItem = () => {};
  const short = t.win.setTimeout;
  t.win.setTimeout = (f, ms) => (ms < (o.patience || 60000) ? short(f, ms) : 0);
  t.win.clearTimeout = () => {};
  const past = fakePast();
  const w = await start(t.root, t.win, ...("load" in o ? [o.load].filter(Boolean) : [past.load]));
  t.frame(700);
  t.run(9);
  await t.settle();
  t.run(300, 30);
  return { ...t, w, st: w.state, past };
}
const q = (t, sel) => t.doc.querySelector(sel);
const btn = (t) => q(t, "[data-world-time-mode]");
const ds = (t) => t.root.dataset;
const nowLine = (t) => (q(t, "[data-world-now]").hidden ? null : [...q(t, "[data-world-now]").querySelectorAll("button")].map((b) => b.textContent));
const near = (a, b) => expect(Math.abs(a - b)).toBeLessThan(10001);
const sent = (t, fn, name) => t.calls(fn).filter((c) => c[1] && c[1].name === name).map((c) => c[2]);
// where the camera stands (km from the grid's origin), from what the GPU gets
const eye = (t) => { const e = sent(t, "uniform3fv", "uEye").at(-1); return [e[0], -e[2], e[1] / 1.25]; };
const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const STORM_AT = Date.parse("2024-05-11T06:45:00Z");
const storm = (o = {}) => ({ v: 1, now: iso(STORM_AT), aurora: { source: "swpc", kp: 8.33, visible: true, probability: 46, edgeLat: 43.7, time: "2024-05-11T06:00:00Z" }, ...o });

describe("travel", () => {
  it("shows a recorded moment as what it is: its sky, its record, dated, and nothing of now", async () => {
    const t = await boot();
    expect([ds(t).worldClock, ds(t).worldWx, nowLine(t)]).toEqual(["now", "live", ["31°F, clear"]]);
    expect(q(t, "[data-world-wx-text]").hidden).toBe(false);
    const o = await t.past.open(t);
    // the panel takes the place of both lines of now
    expect([nowLine(t), q(t, "[data-world-wx-text]").hidden, ds(t).worldClock]).toEqual([null, true, "now"]);
    o.travel(STORM_AT, storm());
    t.run(2, 300);
    expect([ds(t).worldClock, ds(t).worldWx, ds(t).worldSky]).toEqual(["recorded", "recorded", "night"]);
    near(t.st.skyMs, STORM_AT);
    expect(q(t, "p[data-world-time]").textContent).toMatch(/^Bend May 10, 2024, 11:45 PM, sun 25° below/);
    expect(nowLine(t)).toBeNull();
    // the lights of a storm that passed overhead
    expect(ds(t).worldAurora).toBe("visible");
    expect(sent(t, "uniform1f", "uSouth").at(-1)).toBeCloseTo((44.0582 - 43.7) * 111.2, 0);
    btn(t).click();
    t.run(200, 30);
    expect([ds(t).worldClock, ds(t).worldWx, ds(t).worldPast, ds(t).worldAurora]).toEqual(["now", "live", "", "missing"]);
    expect(nowLine(t)).toEqual(["31°F, clear"]);
    expect(q(t, "p[data-world-time]").textContent).toMatch(/^Bend 2:14 PM/);
    near(t.st.skyMs, NOW);
  });

  it("draws the satellite's clouds only for now, and has them still on the way back", async () => {
    const t = await boot({ patience: 9000, snap: live({ clouds: { cover: 1, baseM: 3000, source: "KBDN" } }), store: { "terrain-quality": "high" }, fetchOver: { "/api/clouds": () => Promise.resolve({ ok: true, status: 200, arrayBuffer: async () => gridBody({ time: iso(NOW - 6 * MIN), low: [3, 4.5, 30] }) }) } });
    const shaded = () => sent(t, "uniform1f", "uShadeOn").at(-1);
    await vi.waitFor(async () => { t.run(4); await t.settle(); expect([ds(t).worldCloudVolumes, shaded()]).toEqual(["live", 1]); });
    const o = await t.past.open(t);
    o.travel(STORM_AT, storm());
    t.run(4, 300);
    expect(shaded()).toBe(0);
    btn(t).click();
    // the sun is still on its way back from the night
    t.run(2, 30);
    expect(Math.abs(t.st.skyMs - NOW)).toBeGreaterThan(3 * HOUR);
    expect(shaded()).toBe(1);
    t.run(200, 30);
    expect([ds(t).worldCloudVolumes, shaded()]).toEqual(["live", 1]);
  });

  it("keeps the record while only the clock moves on, and drops it for a moment of today", async () => {
    const t = await boot();
    const o = await t.past.open(t);
    o.travel(STORM_AT, storm());
    const snap = t.st.trip.snap;
    o.travel(STORM_AT + HOUR, undefined);
    expect([t.st.trip.snap, t.st.trip.ms, ds(t).worldClock]).toEqual([snap, STORM_AT + HOUR, "recorded"]);
    o.travel(NOW - 2 * HOUR, null);
    expect([t.st.trip.snap, ds(t).worldClock, ds(t).worldWx]).toEqual([null, "moment", "moment"]);
  });

  it("takes a record it cannot read, or none at all, for a moment without one", async () => {
    const t = await boot();
    const o = await t.past.open(t);
    o.travel(STORM_AT, undefined);
    expect(ds(t).worldClock).toBe("moment");
    o.travel(STORM_AT, { v: 2, now: iso(STORM_AT) });
    expect([t.st.trip.snap, ds(t).worldClock]).toEqual([null, "moment"]);
    // a broken field is left out, the rest stays
    o.travel(STORM_AT, storm({ aurora: { source: "swpc", kp: 99 }, bend: { name: "Bend", station: "KBDN", time: iso(STORM_AT), tempF: 50 } }));
    expect([t.st.trip.snap.aurora, t.st.trip.snap.bend.tempF, t.st.wxBroken]).toEqual([undefined, 50, undefined]);
  });

  it("lays a recorded radar picture where that record has it, whatever the live one says", async () => {
    const radar = (at, west) => ({ rows: 4, cols: 5, step: 0.01, west, north: 44.2, echo: 3, time: iso(at), dbz: btoa(String.fromCharCode(...new Array(20).fill(60))) });
    const box = (t) => Array.from(sent(t, "uniform4fv", "uWxGeo").at(-1));
    const rec = (west) => storm({ bend: { name: "Bend", station: "KBDN", time: iso(STORM_AT), tempF: 50 }, precipSource: "radar", radar: radar(STORM_AT, west) });
    const at = async (snap, west) => {
      const t = await boot({ snap });
      const o = await t.past.open(t);
      o.travel(STORM_AT, rec(west));
      t.run(2, 300);
      expect([ds(t).worldWx, t.st.wxBroken]).toEqual(["recorded", undefined]);
      return t;
    };
    const none = box(await at(null, -121.5));
    expect(box(await at(live({ precipSource: "radar", radar: radar(NOW, -121.9) }), -121.5))).toEqual(none);
    expect(box(await at(live(), -121.4))[0]).toBeGreaterThan(none[0] + 5);
  });

  it("shows a record without live weather too, and has it unavailable again afterwards", async () => {
    const t = await boot({ snap: null });
    expect(ds(t).worldWx).toBe("unavailable");
    const o = await t.past.open(t);
    o.travel(STORM_AT, storm());
    t.run(2, 300);
    expect([ds(t).worldWx, ds(t).worldAurora]).toEqual(["recorded", "visible"]);
    btn(t).click();
    expect([ds(t).worldWx, nowLine(t)]).toEqual(["unavailable", null]);
  });

  it("turns the sky once at most, however many years away the day is", async () => {
    const t = await boot();
    const o = await t.past.open(t);
    o.travel(STORM_AT, storm(), 900);
    const from = t.st.timeFrom;
    expect(Math.abs(from - STORM_AT)).toBeLessThanOrEqual(DAY / 2);
    expect(Math.abs((from - NOW) / DAY - Math.round((from - NOW) / DAY))).toBeLessThan(0.001);
    t.run(1, 30);
    expect(Math.abs(t.st.skyMs - from)).toBeLessThan(5 * MIN);
    t.run(40, 30);
    near(t.st.skyMs, STORM_AT);
    btn(t).click();
    expect(Math.abs(t.st.timeFrom - NOW)).toBeLessThanOrEqual(DAY / 2);
    expect(t.st.timeEase).toBe(1500);
  });

  it("moves at once under the slider and on a pinned page", async () => {
    const t = await boot();
    const o = await t.past.open(t);
    o.travel(NOW - 5 * HOUR, null);
    t.run(1, 30);
    near(t.st.skyMs, NOW - 5 * HOUR);
    const p = await boot({ store: { "terrain-freeze": JSON.stringify({ y: 1, time: iso(NOW) }) } });
    const po = await p.past.open(p);
    po.travel(STORM_AT, storm(), 900, VIEWS["2024-09-10"]);
    p.fire("scroll");
    p.run(1, 30);
    near(p.st.skyMs, STORM_AT);
    const there = eye(p);
    btn(p).click();
    p.fire("scroll");
    p.run(1, 30);
    near(p.st.skyMs, NOW);
    expect(dist(eye(p), there)).toBeGreaterThan(5);
    expect(p.st.view).toBeNull();
  });

  it("does nothing to the picture when the panel is only opened and closed", async () => {
    const t = await boot();
    const was = [t.st.timeFrom, t.st.timeAt, t.st.view];
    await t.past.open(t);
    btn(t).click();
    expect([t.st.timeFrom, t.st.timeAt, t.st.view]).toEqual(was);
    expect([ds(t).worldPast, nowLine(t)]).toEqual(["", ["31°F, clear"]]);
  });

  it("draws a recorded storm at the lowest quality too, with fewer curtains", async () => {
    const t = await boot();
    const o = await t.past.open(t);
    expect([o.now(), o.index]).toEqual([NOW, "/t/moments/index.json"]);
    o.travel(STORM_AT, storm());
    t.run(2, 300);
    expect(sent(t, "uniform1f", "uLow").at(-1)).toBe(0);
    t.st.setTier(1, "choice-low", false);
    t.run(2, 300);
    expect([sent(t, "uniform1f", "uLow").at(-1), ds(t).worldAurora]).toEqual([1, "visible"]);
  });
});

describe("the place to stand", () => {
  const V = VIEWS["2024-09-10"];
  const { lon0, lat0 } = decode(bin("terrain-wide-small.bin"));
  const AT = [...toKm(V.at[1], V.at[0], lon0, lat0), V.at[2]];

  it("is reached from the hero in VIEW_MS, and left again", async () => {
    const t = await boot();
    // the page exactly on the hero's own shot
    t.scrollTo(-400);
    t.run(80, 30);
    const home = eye(t);
    const o = await t.past.open(t);
    o.travel(STORM_AT, storm(), 900, V);
    const path = [];
    for (let i = 0; i < 50; i++) { t.run(1, 30); path.push(dist(eye(t), home)); }
    const there = eye(t);
    expect(dist(there, AT)).toBeLessThan(0.3);
    expect(path.at(-1)).toBeGreaterThan(5);
    // a smooth way: no frame is a jump
    const steps = path.map((d, i) => d - (path[i - 1] || 0));
    expect(Math.min(...steps)).toBeGreaterThan(-0.01);
    expect(Math.max(...steps)).toBeLessThan(path.at(-1) / 8);
    // sliding along the day leaves the camera alone
    o.travel(STORM_AT + HOUR, undefined);
    t.run(5, 30);
    expect(dist(eye(t), there)).toBeLessThan(0.05);
    btn(t).click();
    t.run(1, 30);
    expect(dist(eye(t), there)).toBeLessThan(1);
    t.run(60, 30);
    expect(dist(eye(t), home)).toBeLessThan(0.05);
    expect(t.st.view).toBeNull();
  });

  it("starts straight ahead, however far the last place was turned", async () => {
    const t = await boot();
    const o = await t.past.open(t);
    o.travel(STORM_AT, storm(), 900, VIEWS["2024-05-10"]);
    const still = { ...t.st.orbit };
    Object.assign(t.st.orbit, { yaw: 0.6, panX: 5 });
    t.run(1, 30);
    // turned, but never carried off
    expect([t.st.orbit.yaw, t.st.orbit.panX]).toEqual([0.6, 0]);
    o.travel(STORM_AT, storm(), 900, V);
    expect(t.st.orbit.yaw).toBe(still.yaw);
  });

  it("is taken from any section, which is back in place with the present", async () => {
    const t = await boot();
    t.scrollTo(1600);
    t.run(80, 30);
    const was = eye(t);
    const o = await t.past.open(t);
    o.travel(STORM_AT, storm(), 900, V);
    t.run(80, 30);
    expect(dist(eye(t), AT)).toBeLessThan(0.3);
    btn(t).click();
    t.run(80, 30);
    expect(dist(eye(t), was)).toBeLessThan(0.05);
  });

  it("is taken in explore from any section", async () => {
    const t = await boot();
    t.scrollTo(1600);
    q(t, "button[data-explore]").click();
    t.run(80, 30);
    const was = eye(t);
    const o = await t.past.open(t);
    o.travel(STORM_AT, storm(), 900, V);
    t.run(80, 30);
    expect(dist(eye(t), was)).toBeGreaterThan(5);
    expect(dist(eye(t), AT)).toBeLessThan(0.3);
  });

  it("stays the page's own for a day without one", async () => {
    const t = await boot();
    const was = eye(t);
    const o = await t.past.open(t);
    o.travel(STORM_AT, storm(), 900, null);
    expect(t.st.view).toBeNull();
    t.run(60, 30);
    expect(dist(eye(t), was)).toBeLessThan(0.3);
    // a second null on the way back does not start it again
    o.travel(STORM_AT, undefined, 900, V);
    t.run(60, 30);
    o.travel(STORM_AT, undefined, 900, null);
    const from = t.st.viewAt;
    t.run(5, 30);
    o.travel(STORM_AT, undefined, 900, null);
    expect(t.st.viewAt).toBe(from);
  });
});

describe("on a large screen", () => {
  it("the hero card steps aside for a recorded day only, and comes back with today and with the present", async () => {
    const t = await boot();
    const o = await t.past.open(t);
    const now = () => [ds(t).worldPast, ds(t).explore, t.st.mode];
    expect(now()).toEqual(["open", undefined, "story"]);
    o.travel(NOW - HOUR, null);
    expect(now()).toEqual(["open", undefined, "story"]);
    o.travel(STORM_AT, storm());
    expect(now()).toEqual(["alone", "1", "explore"]);
    o.travel(STORM_AT + HOUR, undefined);
    expect(now()).toEqual(["alone", "1", "explore"]);
    o.travel(NOW - HOUR, null);
    expect([...now(), !!t.st.pastOpen]).toEqual(["open", "0", "story", true]);
    o.travel(STORM_AT, storm());
    btn(t).click();
    expect([...now(), t.st.pastOpen, t.st.trip]).toEqual(["", "0", "story", null, null]);
    await t.past.open(t);
    expect(now()).toEqual(["open", "0", "story"]);
  });

  it("its slider and its list are not the view's: no turn, no reset, and the arrows scroll", async () => {
    const t = await boot({ html: HTML.replace("<h1", '<div class="world-ui"><i class="ui"></i></div><h1') });
    const o = await t.past.open(t);
    o.travel(STORM_AT, storm());
    expect(t.st.mode).toBe("explore");
    const drag = (target) => { t.fire("pointerdown", t.ptr({ target })); t.fire("pointermove", t.ptr({ target, clientX: 300, timeStamp: 50 })); t.fire("pointerup", t.ptr({ target })); };
    const turn = () => JSON.stringify([t.st.orbit.yaw, t.st.orbit.pitch]);
    const was = turn();
    drag(q(t, ".ui"));
    expect([turn(), t.st.orbit.dragging]).toEqual([was, false]);
    drag(t.doc.body);
    expect(turn()).not.toBe(was);
    const turned = turn();
    t.fire("dblclick", { target: q(t, ".ui") });
    expect(turn()).toBe(turned);
    const list = q(t, ".world-past").appendChild(t.doc.createElement("div"));
    const arrow = (el) => { const e = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented; };
    expect([arrow(list), arrow(t.doc.body)]).toEqual([false, true]);
  });

  it("Escape on the page brings it back with the present", async () => {
    const t = await boot();
    (await t.past.open(t)).travel(STORM_AT, storm());
    const focus = vi.spyOn(btn(t), "focus");
    t.doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect([ds(t).worldPast, t.st.mode, t.st.pastOpen, t.st.trip]).toEqual(["", "story", null, null]);
    expect(focus).toHaveBeenCalledOnce();
  });

  it("builds the fires again when a mark burns out, though the record is the same", async () => {
    const t = await boot();
    const o = await t.past.open(t);
    const from = Date.parse("2024-09-10T10:20:00Z");
    const fire = (age) => ({ v: 1, now: iso(from + age * 60000), fires: { source: "firms", asOf: iso(from + age * 60000), d: [[44.05, -121.6, 0.4, 0.4, age, 375, 80]] } });
    o.travel(from + 700 * 60000, fire(700));
    t.run(2, 300);
    expect(t.st.front.front.length).toBeGreaterThan(0);
    o.travel(from + 721 * 60000, fire(721));
    t.run(2, 300);
    expect([t.st.front.front.length, t.st.alight]).toEqual([0, 0]);
  });

  it("ends the view at the sight the airport reported, where the visitor stands in that air", async () => {
    const t = await boot();
    const o = await t.past.open(t);
    const at = Date.parse("2024-09-10T19:40:00Z");
    const snap = (visMi) => ({ v: 1, now: iso(at), bend: { name: "Bend", station: "KBDN", time: iso(at), tempF: 60, visMi } });
    const view = { at: [43.918, -121.356, 1.545], to: [43.9, -121.68, 3.4], fov: 32 };
    const see = (visMi, v) => { o.travel(at, snap(visMi), 0, v); t.run(4, 300); return [t.st.sight, sent(t, "uniform2fv", "uFogK").at(-1)]; };
    const [km, fog] = see(4, { ...view, sight: true });
    expect(km).toBeCloseTo(6.437, 3);
    expect([fog[0], Math.exp(-0.85 * fog[1] * km)]).toEqual([0, expect.closeTo(0.05, 3)]);
    // a lookout is not left: the camera looks at a point close by, straight ahead
    const { eye, look } = (o.travel(at, snap(4), 0, { ...view, stand: true }), t.st.view), aim = (o.travel(at, snap(4), 0, view), t.st.view.look);
    const d = look.map((v, i) => v - eye[i]), e = aim.map((v, i) => v - eye[i]);
    expect(Math.hypot(...d)).toBeCloseTo(0.2, 6);
    expect(d.reduce((s, v, i) => s + v * e[i], 0) / 0.2 / Math.hypot(...e)).toBeCloseTo(1, 9);
    // ten miles is as far as the station counts, and other views keep their haze
    expect(see(10, { ...view, sight: true })[0]).toBe(Infinity);
    expect(see(4, view)[1][0]).toBeGreaterThan(0);
    // under mapped smoke those ten miles are not a clear day
    const heavy = { source: "hms", time: iso(at), coverage: 1, density: "heavy", bend: "heavy" };
    o.travel(at, { ...snap(10), smoke: heavy }, 0, { ...view, sight: true });
    t.run(4, 300);
    expect([t.st.sight, sent(t, "uniform2fv", "uFogK").at(-1)[1]]).toEqual([Infinity, expect.closeTo(2.996 / 0.85 / 48, 6)]);
  });

  it("draws a recorded day's fires as fronts, at a steady slow pace, and the live ones as before", async () => {
    const fire = (at) => ({ source: "firms", asOf: iso(at), d: [[44.05, -121.6, 0.4, 0.4, 30, 375, 80]] });
    const t = await boot({ snap: live({ fires: fire(NOW) }) });
    expect(sent(t, "uniform1f", "uFireNight").at(-1)).toBe(0);
    const o = await t.past.open(t);
    expect(t.st.front).toBeFalsy();
    const at = Date.parse("2024-09-10T10:20:00Z");
    o.travel(at, { v: 1, now: iso(at), fires: fire(at), bend: { name: "Bend", station: "KBDN", time: iso(at), tempF: 50 }, wind: { kmh: 40, fromDeg: 270, source: "KBDN" } });
    t.run(2, 300);
    expect(t.st.front.front.length).toBeGreaterThan(0);
    expect(sent(t, "uniform1f", "uFireNight").at(-1)).toBeCloseTo(0.1, 5);
    expect(sent(t, "uniform2fv", "uWind").at(-1)[0]).toBeCloseTo(1, 5);
    btn(t).click();
    t.run(200, 30);
    expect(t.st.front).toBeNull();
  });
});

describe("on a phone", () => {
  it("the hero card steps aside, and comes back with the present", async () => {
    const t = await boot(PHONE);
    const o = await t.past.open(t);
    expect(o.alone()).toBe(true);
    expect([ds(t).worldPast, ds(t).explore, t.st.mode]).toEqual(["alone", "1", "explore"]);
    btn(t).click();
    expect([ds(t).worldPast, ds(t).explore, t.st.mode]).toEqual(["", "0", "story"]);
  });

  it("does so on a low screen, and not on a large one", async () => {
    const low = await boot({ width: 900, height: 420 });
    await low.past.open(low);
    expect(ds(low).worldPast).toBe("alone");
    const wide = await boot();
    await wide.past.open(wide);
    expect([ds(wide).worldPast, ds(wide).explore]).toEqual(["open", undefined]);
  });

  it("Escape on the page leaves both together", async () => {
    const t = await boot(PHONE);
    await t.past.open(t);
    t.doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect([ds(t).worldPast, ds(t).explore, t.st.mode, t.st.pastOpen]).toEqual(["", "0", "story", null]);
  });

  it("stays in explore when it was opened from there, until the visitor leaves it", async () => {
    const t = await boot(PHONE);
    q(t, "button[data-explore]").click();
    const o = await t.past.open(t);
    expect([ds(t).worldPast, t.st.mode, o.alone()]).toEqual(["open", "explore", false]);
    btn(t).click();
    expect([ds(t).worldPast, t.st.mode]).toEqual(["", "explore"]);
    // leaving explore with the panel open takes one press, not two
    await t.past.open(t);
    q(t, "button[data-explore]").click();
    expect([ds(t).worldPast, t.st.pastOpen, t.st.mode, ds(t).explore]).toEqual(["", null, "story", "0"]);
  });

  it("on a large screen explore can be left with the panel open", async () => {
    const t = await boot();
    q(t, "button[data-explore]").click();
    await t.past.open(t);
    q(t, "button[data-explore]").click();
    expect([ds(t).worldPast, t.st.mode]).toEqual(["open", "story"]);
    // with a recorded day in it, the present comes back too
    q(t, "button[data-explore]").click();
    btn(t).click();
    (await t.past.open(t)).travel(STORM_AT, storm());
    q(t, "button[data-explore]").click();
    expect([ds(t).worldPast, t.st.mode, t.st.trip]).toEqual(["", "story", null]);
  });
});

describe("the button", () => {
  it("is shown only with a panel and an address to load", async () => {
    expect(btn(await boot()).hidden).toBe(false);
    expect(btn(await boot({ html: HTML.replace(' data-world-moments-src="/t/moments.js"', "") })).hidden).toBe(true);
    expect(btn(await boot({ html: HTML.replace(/<div class="world-past"[^]*?<\/div>/, "") })).hidden).toBe(true);
    expect(btn(await boot({ html: HTML.replace('data-world-animate="1"', 'data-world-animate="0"') })).hidden).toBe(true);
  });

  it("loads once for presses in a row, is busy meanwhile, and opens and closes", async () => {
    let done;
    const load = vi.fn(() => new Promise((r) => (done = r)));
    const close = vi.fn();
    const t = await boot({ load });
    btn(t).click();
    btn(t).click();
    expect([load.mock.calls, btn(t).getAttribute("aria-busy")]).toEqual([[["/t/moments.js"]], "true"]);
    done({ layer, fronts, open: () => ({ close }) });
    await t.settle();
    expect(btn(t).hasAttribute("aria-busy")).toBe(false);
    btn(t).click();
    expect(close).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("can be pressed again after a failure, which leaves the scene as it was", async () => {
    let n = 0;
    const past = fakePast();
    const t = await boot({ load: (u) => (n++ ? past.load(u) : Promise.reject(new Error("offline"))) });
    btn(t).click();
    await t.settle();
    expect([btn(t).title, btn(t).hasAttribute("aria-busy"), ds(t).worldPast, ds(t).worldClock, ds(t).worldWx, ds(t).world]).toEqual(["The time machine could not be loaded", false, undefined, "now", "live", "live"]);
    expect(nowLine(t)).toEqual(["31°F, clear"]);
    btn(t).click();
    await t.settle();
    expect([ds(t).worldPast, past.o !== null]).toEqual(["open", true]);
  });

  it.each([
    ["scrolled on", (t) => t.win.scrollY += 400],
    ["went to another control", (t) => Object.defineProperty(t.doc, "activeElement", { value: q(t, "[data-world-quality]"), configurable: true })],
  ])("leaves a visitor alone who %s while it loaded, and opens at the next press", async (_, move) => {
    const past = fakePast();
    let done;
    const t = await boot({ ...PHONE, load: (u) => new Promise((r) => (done = () => past.load(u).then(r))) });
    btn(t).click();
    // slow (the harness runs short timers at once): the button says so
    expect(btn(t).textContent).toBe("Loading…");
    move(t);
    done();
    await t.settle();
    expect([past.o, btn(t).textContent, btn(t).hasAttribute("aria-busy"), ds(t).worldPast, ds(t).explore]).toEqual([null, "Time machine", false, undefined, undefined]);
    btn(t).click();
    done();
    await t.settle();
    expect(past.o).not.toBeNull();
  });

  // the module's load ends with the frame that asked for it, so nothing after it runs
  it("a page left while it loads has its button back when it is shown again", async () => {
    let asked = 0;
    const t = await boot({ load: () => { asked++; return new Promise(() => {}); } });
    btn(t).click();
    expect([btn(t).textContent, btn(t).getAttribute("aria-busy")]).toEqual(["Loading…", "true"]);
    t.fire("pagehide", { persisted: true });
    expect([asked, btn(t).textContent, btn(t).hasAttribute("aria-busy")]).toEqual([1, "Time machine", false]);
  });

  it("opens nothing when the scene ended while it loaded", async () => {
    let done;
    const open = vi.fn();
    const t = await boot({ load: () => new Promise((r) => (done = r)) });
    btn(t).click();
    t.w.stop("context-lost");
    done({ open });
    await t.settle();
    expect(open).not.toHaveBeenCalled();
    expect(btn(t).hasAttribute("aria-busy")).toBe(false);
  });
});

describe("a scene that ends with the panel open", () => {
  it("takes the panel along", async () => {
    const t = await boot();
    await t.past.open(t);
    t.w.stop("context-lost");
    expect([t.st.pastOpen, ds(t).worldPast, q(t, ".world-past").hidden, q(t, ".world-past").children.length]).toEqual([null, "", true, 0]);
  });

  // <html> carries data-world-past from the first scene; the second one must not
  // take it for the panel
  it("opens again in the scene that starts when the back button shows the page", async () => {
    const t = await boot();
    await t.past.open(t);
    t.fire("pagehide", { persisted: true });
    t.fire("pageshow", { persisted: true });
    await vi.waitFor(() => expect(t.root.__world).toBeTruthy(), { timeout: 5000 });
    await t.settle();
    expect(q(t, ".world-past").hidden).toBe(true);
    await t.past.open(t);
    expect(btn(t).textContent).toBe("Time machine");
    expect([ds(t).worldPast, t.past.o.panel === q(t, ".world-past"), q(t, "[data-hero]") === t.root]).toEqual(["open", true, true]);
  });
});

describe("the line of live readings", () => {
  const extra = (o) => live({ bend: { ...live().bend, text: undefined }, ...o });
  it.each([
    ["northern lights possible", { now: iso(NOW + 8 * HOUR), bend: { ...live().bend, text: undefined, time: iso(NOW + 8 * HOUR) }, aurora: { source: "swpc", kp: 7, visible: true, probability: 40, edgeLat: 47, time: iso(NOW + 8 * HOUR + 30 * MIN) }, smoke: { source: "hms", density: "light", bend: "light", coverage: 1, time: iso(NOW - HOUR) } }, /^Northern lights possible low in the north .*\.$/],
    ["fires on the map", { fires: { source: "firms", asOf: iso(NOW), d: [[43.9, -121.7, 0.4, 0.4, 60, 375, 12]] } }, /^Fires: 1 satellite detection in 24 h, .*\.$/],
    ["smoke aloft", { smoke: { source: "hms", density: "light", bend: "light", coverage: 1, time: iso(NOW - HOUR) } }, /^Smoke aloft: light \(NOAA HMS, .*\.$/],
  ])("adds %s", async (text, o, detail) => {
    const t = await boot({ snap: extra(o), now: o.now && Date.parse(o.now) });
    expect(nowLine(t)).toEqual(["31°F", text]);
    q(t, '[data-reading="extra"]').click();
    expect(q(t, "#now-detail").textContent).toMatch(detail);
  });

  it("does not speak of northern lights by day or under clouds", async () => {
    const lights = (at) => ({ now: iso(at), bend: { ...live().bend, text: undefined, time: iso(at) }, aurora: { source: "swpc", kp: 7, visible: true, probability: 40, edgeLat: 47, time: iso(at) } });
    expect(nowLine(await boot({ snap: extra(lights(NOW)) }))).toEqual(["31°F"]);
    const night = NOW + 8 * HOUR;
    expect(nowLine(await boot({ now: night, snap: extra({ ...lights(night), clouds: { cover: 1, baseM: 6000, source: "KBDN" } }) }))).toEqual(["31°F"]);
  });

  it("says when old smoke was seen", async () => {
    const t = await boot({ snap: extra({ smoke: { source: "hms", density: "light", bend: "light", coverage: 1, time: iso(NOW - 5 * HOUR) } }) });
    expect(nowLine(t)).toEqual(["31°F", "smoke aloft 5 hours ago"]);
  });

  // a listener that stays holds the scene it belongs to: with the browser keeping
  // the last pages for the back button that was 0.4 MB a page
  it("leaves no listener on the page when the scene goes, whatever was opened", async () => {
    const held = new Map(), key = (el, type, f) => [...held.keys()].find((k) => k[0] === el && k[1] === type && k[2] === f);
    const P = EventTarget.prototype, { addEventListener: add, removeEventListener: del } = P;
    vi.spyOn(P, "addEventListener").mockImplementation(function (type, f, o) { held.set([this, type, f], 1); return add.call(this, type, f, o); });
    vi.spyOn(P, "removeEventListener").mockImplementation(function (type, f, o) { held.delete(key(this, type, f)); return del.call(this, type, f, o); });
    const t = await boot({ snap: extra({ fires: { source: "firms", asOf: iso(NOW), d: [[43.9, -121.7, 0.4, 0.4, 60, 375, 12]] } }), load: null });
    const onPage = () => [...held.keys()].filter(([el]) => el === t.doc || (el instanceof Node && t.doc.contains(el))).map(([el, type]) => `${el.className || el.nodeName} ${type}`);
    q(t, '[data-reading="extra"]').click();
    expect(q(t, "#now-detail").hidden).toBe(false);
    expect(onPage().length).toBeGreaterThan(5);
    t.fire("pagehide", { persisted: true });
    expect(q(t, '[data-reading="extra"]')).not.toBeNull();
    expect(onPage()).toEqual([]);
  });

  it("names the snow line from the station fit", async () => {
    const t = await boot({ snap: extra({ snow: { source: "snotel", time: iso(NOW - HOUR), fit: { n: 7, mmPerM: 0.5, zeroM: 1500 } } }) });
    expect(nowLine(t)).toEqual(["31°F", "snow line 5,100 ft"]);
  });

  it("finds the snow line in the model's cells with the scene's own heights", async () => {
    // the grid of a day with snow above 1,700 m, 44.4 N 121.9 W to 43.8 N 121.1 W
    const T = decode(bin("terrain-wide-small.bin"));
    const g = { rows: 60, cols: 80, step: 0.01, north: 44.4, west: -121.9 };
    const depth = Array.from({ length: g.rows * g.cols }, (_, i) => {
      const h = heightAt(T, ...toKm(g.west + ((i % g.cols) + 0.5) * g.step, g.north - (Math.floor(i / g.cols) + 0.5) * g.step, T.lon0, T.lat0));
      return h > 1700 ? 40 : 0;
    });
    expect(depth.filter(Boolean).length).toBeGreaterThan(100);
    const snow = { source: "snodas", date: "2026-12-28", time: "2026-12-28T05:00:00Z", ...g, depth: btoa(String.fromCharCode(...depth)) };
    // 1,700 m is 5,577 ft
    expect(nowLine(await boot({ snap: extra({ snow }) }))).toEqual(["31°F", "snow line 5,600 ft"]);
  });

  it("calls recorded test data by its name", async () => {
    const t = await boot({ snap: live({ status: "fixture", fixture: "rain" }) });
    expect(q(t, ".now-place").textContent).toBe("Test data");
    expect(q(await boot(), ".now-place").textContent).toBe("Bend now");
  });

  it("gives the row its place in the same frame as the text", async () => {
    const t = await boot({ html: HTML.replace("<h1", '<div class="hero-text"></div><div class="world-ui"></div><h1') });
    const top = () => t.doc.documentElement.style.getPropertyValue("--world-ui-top");
    const row = q(t, ".world-ui"), now = q(t, "[data-world-now]");
    const h = { ui: 44, now: 28 };
    Object.defineProperty(row, "offsetHeight", { get: () => h.ui });
    Object.defineProperty(now, "offsetHeight", { get: () => (now.hidden ? 0 : h.now) });
    const was = top();
    h.ui = 100;
    await t.past.open(t);
    expect([was !== "", top() !== was]).toEqual([true, true]);
  });

  it("is not there without weather, and a page without its place carries on", async () => {
    expect(nowLine(await boot({ snap: null }))).toBeNull();
    const t = await boot({ html: HTML.replace("<div data-world-now hidden></div>", "") });
    expect(ds(t).worldWx).toBe("live");
  });
});

describe("with the real panel", () => {
  const dir = "../blog/public/terrain/moments/";
  const page = (o = {}) => {
    const day = (u) => () => Promise.resolve({ ok: true, json: async () => JSON.parse(readFileSync(dir + u, "utf8")) });
    const index = JSON.parse(readFileSync(dir + "index.json", "utf8"));
    const base = "http://x.test/t/moments/";
    const src = resolve("../blog/public/js/terrain/moments.js");
    return boot({
      load: null, ...o,
      html: HTML.replace('data-world-moments-src="/t/moments.js" data-world-moments="/t/moments/index.json"', `data-world-moments-src="${src}" data-world-moments="${base}index.json"`),
      fetchOver: { [base + "index.json"]: day("index.json"), ...Object.fromEntries(index.days.map((d) => [base + d.file, day(d.file.split("?")[0])])) },
    });
  };
  const until = async (t, f) => { for (let i = 0; i < 200 && !f(); i++) await t.settle(); expect(f()).toBeTruthy(); };
  const pick = async (t, id, clock) => { q(t, `input[value="${id}"]`).click(); await until(t, () => ds(t).worldClock === clock && t.st.trip && t.st.trip.ms === t.st.trip.ms); t.run(80, 30); await t.settle(); };

  it("goes through the recorded days that ship and back to now", async () => {
    const t = await page();
    btn(t).click();
    await until(t, () => q(t, 'input[value="2026-12-20"]'));
    const panel = q(t, "div[data-world-past]");
    expect([panel.hidden, btn(t).textContent, ds(t).worldPast, ds(t).worldClock]).toEqual([false, "Back to now", "open", "now"]);

    await pick(t, "2024-05-10", "recorded");
    await until(t, () => t.st.trip.snap.aurora);
    t.run(80, 30);
    near(t.st.skyMs, STORM_AT);
    expect([ds(t).worldAurora, ds(t).worldFires]).toEqual(["visible", "missing"]);

    await pick(t, "2024-09-10", "recorded");
    await until(t, () => t.st.trip.snap.fires);
    t.run(80, 30);
    expect([ds(t).worldFires, Number(ds(t).worldFireCount) > 40, ds(t).worldAurora]).toEqual(["active", true, "missing"]);
    expect(panel.querySelector("[role=status]").textContent).toBe(`September 9, 2024. Satellites had marked ${ds(t).worldFireCount} hot spots by now. Seen from Lava Butte, south of Bend.`);

    await pick(t, "2026-12-20", "recorded");
    await until(t, () => t.st.trip.snap.inversion);
    t.run(80, 30);
    expect([ds(t).worldInversionState, ds(t).worldFires, ds(t).worldFireCount]).toEqual(["fog", "missing", "0"]);

    await pick(t, "today", "moment");
    expect([ds(t).worldWx, ds(t).worldFires, ds(t).worldAurora, t.st.inv.sigma]).toEqual(["moment", "moment", "moment", 0]);
    btn(t).click();
    t.run(80, 30);
    expect([panel.hidden, btn(t).textContent, ds(t).worldClock, ds(t).worldWx, t.st.wxBroken]).toEqual([true, "Time machine", "now", "live", undefined]);
    near(t.st.skyMs, NOW);
  });
});
