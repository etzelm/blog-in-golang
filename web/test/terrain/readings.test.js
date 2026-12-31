// The line of live readings ("Bend now"): what it says, when it says nothing,
// and that an old reading never passes for the present.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readings, renderReadings, pressReading, snowLineM, OLD_MS } from "../../../blog/public/js/terrain/readings.js";
import { CREST_LON } from "../../../blog/public/js/terrain/snow.js";
import { toKm } from "../../../blog/public/js/terrain/wx.js";

const NOW = Date.parse("2026-12-28T22:14:00Z"); // 2:14 PM in Bend
const MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
const bend = (o = {}) => ({ name: "Bend", station: "KBDN", time: iso(NOW - 9 * MIN), text: "Light Snow", tempF: 31, stale: false, ...o });
const gauge = (o = {}) => ({ id: "14064500", name: "Deschutes at Benham Falls", river: "Deschutes River", agency: "owrd", cfs: 1204.4, pct: 92, time: NOW - 60 * MIN, stale: false, ...o });
const snodas = (o = {}) => ({ source: "snodas", time: "2026-12-28T05:00:00.000Z", stale: false, ...o });
const read = (snap, o = {}) => readings(snap, { now: NOW, line: null, extra: null, ...o });
const texts = (snap, o) => read(snap, o).map((r) => r.text);

describe("the readings", () => {
  it("names temperature, snow line and river, each with its source and time", () => {
    const list = read({ bend: bend(), snow: snodas(), flow: { gauges: [gauge()] } }, { line: 1400 });
    expect(list).toEqual([
      { id: "temp", text: "31°F", more: "light snow", detail: "Measured at Bend airport (KBDN) at 2:05 PM. From the National Weather Service." },
      { id: "snow", text: "snow line 4,600 ft", more: "", detail: "Estimated from NOAA's daily snow model (SNODAS) for Dec 27: above this height most ground east of the crest has snow." },
      { id: "river", text: "Deschutes 1,204 cfs", more: "", detail: "Deschutes at Benham Falls, measured at 1:14 PM: much above normal for the month. From the Oregon Water Resources Department, provisional." },
    ]);
  });

  it("leaves out what is missing instead of guessing", () => {
    expect(read({})).toEqual([]);
    expect(read({ bend: bend({ tempF: undefined }) })).toEqual([]);
    expect(read({ bend: bend({ text: undefined, tempF: 0 }) })).toMatchObject([{ text: "0°F", more: "" }]);
    // the airport's sky, denied by a newer satellite picture (wx.js)
    expect(readings({ bend: bend() }, { now: NOW, denied: "High cloud" })).toMatchObject([{ text: "31°F", more: "high cloud" }]);
    // snow without a line, a line without snow, and no gauge on the Deschutes
    expect(read({ snow: snodas() })).toEqual([]);
    expect(readings({ snow: snodas() }, { now: NOW })).toEqual([]);
    expect(read({}, { line: 1400 })).toEqual([]);
    expect(read({ flow: { gauges: [gauge({ id: "1", river: "Tumalo Creek" })] } })).toEqual([]);
  });

  it("says in the line how old a reading is once it is old, or marked stale", () => {
    const at = (ms, o) => texts({ bend: bend({ time: iso(NOW - ms), ...o }) })[0];
    expect(at(OLD_MS.obs)).toBe("31°F");
    expect(at(OLD_MS.obs + MIN)).toBe("31°F 76 min ago");
    expect(at(9 * MIN, { stale: true })).toBe("31°F 9 min ago");
    // never "0 min ago", and in hours from two on
    expect(at(0, { stale: true })).toBe("31°F 1 min ago");
    expect(at(119 * MIN)).toBe("31°F 119 min ago");
    expect(at(150 * MIN)).toBe("31°F 2 hours ago");
    expect(at(14 * 60 * MIN)).toBe("31°F 14 hours ago");
    const river = (ms, o) => texts({ flow: { gauges: [gauge({ time: NOW - ms, ...o })] } })[0];
    expect(river(OLD_MS.flow)).toBe("Deschutes 1,204 cfs");
    expect(river(OLD_MS.flow + MIN)).toBe("Deschutes 1,204 cfs 3 hours ago");
    expect(river(60 * MIN, { stale: true })).toBe("Deschutes 1,204 cfs 60 min ago");
    // the evening before is not this afternoon
    expect(river(17 * 60 * MIN)).toBe("Deschutes 1,204 cfs on Dec 27");
    const snow = (ms, o) => texts({ snow: snodas({ time: iso(NOW - ms), ...o }) }, { line: 1400 })[0];
    expect(snow(OLD_MS.snow)).toBe("snow line 4,600 ft");
    expect(snow(OLD_MS.snow + MIN)).toBe("snow line 4,600 ft on Dec 26");
    expect(snow(60 * MIN, { stale: true })).toBe("snow line 4,600 ft on Dec 28");
  });

  it("counts ages on the server's clock, whatever this device says", () => {
    // the device is three hours ahead: the reading is 9 minutes old all the same
    const ahead = 3 * 60 * MIN;
    expect(readings({ skewMs: ahead, bend: bend() }, { now: NOW + ahead, line: null })[0].text).toBe("31°F");
    // and one that is behind does not make an old reading new
    expect(readings({ skewMs: -ahead, bend: bend({ time: iso(NOW - 2 * 60 * MIN) }) }, { now: NOW - ahead, line: null })[0].text).toBe("31°F 2 hours ago");
  });

  it("says where it was read when that is not Bend", () => {
    const [r] = read({ bend: bend({ name: "Redmond", station: "KRDM" }) });
    expect(r.text).toBe("31°F in Redmond");
    expect(r.detail).toContain("Measured at Redmond airport (KRDM)");
  });

  it("says snow lies down to Bend when the line is at the town or below", () => {
    const at = (line) => texts({ snow: snodas() }, { line })[0];
    expect(at(1151)).toBe("snow line 3,800 ft");
    expect(at(1150)).toBe("snow down to Bend");
    expect(at(0)).toBe("snow down to Bend");
  });

  it("names the stations when the line is fitted to them", () => {
    const s = { source: "snotel", time: iso(NOW - 30 * MIN), fit: { n: 7, zeroKm: 1.2, mmPerKm: 500 } };
    expect(read({ snow: s }, { line: 1250 })[0].detail).toBe("Estimated from 7 mountain snow stations (USDA SNOTEL) read at 1:44 PM.");
  });

  it("prefers the gauge at Benham Falls and names the agency of another", () => {
    const other = gauge({ id: "14070500", name: "Deschutes below Bend", agency: "usgs", cfs: 480, pct: 50 });
    expect(texts({ flow: { gauges: [other, gauge()] } })).toEqual(["Deschutes 1,204 cfs"]);
    expect(read({ flow: { gauges: [gauge({ id: "x", river: "Tumalo Creek" }), other] } })[0].detail).toBe("Deschutes below Bend, measured at 1:14 PM: normal for the month. From the U.S. Geological Survey, provisional.");
  });

  it("adds what else can be seen now, last", () => {
    const list = read({ bend: bend() }, { extra: { text: "smoke aloft", detail: "Smoke aloft: light." } });
    expect(list[1]).toEqual({ id: "extra", more: "", text: "smoke aloft", detail: "Smoke aloft: light." });
  });

  it("an old one says its age, and its detail names the time once", () => {
    const one = (min, detail) => read({}, { extra: { text: "cold air in the valley", detail, time: new Date(NOW - min * 60000).toISOString() } })[0];
    expect(one(30, "Valley inversion.").text).toBe("cold air in the valley");
    const old = one(120, "Valley inversion.");
    expect(old.text).toBe("cold air in the valley 2 hours ago");
    const at = "12:14 PM";
    expect(old.detail).toBe(`Valley inversion. Read at ${at}.`);
    expect(one(120, `Smoke (NOAA HMS, ${at}).`).detail).toBe(`Smoke (NOAA HMS, ${at}).`);
  });
});

describe("the snow line", () => {
  const LON0 = -121.3, LAT0 = 44;
  // one row of cells, 0.01 degree apart, from west; the ground rises 50 m a cell
  // from 1,000 m, but for cells the map does not have (null)
  const grid = (codes, o = {}) => ({ source: "snodas", rows: 1, cols: codes.length, step: 0.01, north: 44.005, west: -121.6, depth: btoa(String.fromCharCode(...codes)), ...o });
  const ground = (west = -121.6, hole = -1) => (x) => {
    const [x0] = toKm(west, LAT0, LON0, LAT0), [x1] = toKm(west + 0.01, LAT0, LON0, LAT0);
    const c = Math.floor((x - x0) / (x1 - x0));
    return c === hole ? null : 1000 + 50 * c;
  };
  const line = (s, h = ground()) => snowLineM(s, h, LON0, LAT0);

  it("lies where bare ground turns white", () => {
    // code 3 is 30 mm, code 2 is 20: under the 25 that counts as cover
    expect(line(grid([0, 0, 2, 2, 3, 9, 9, 9]))).toBe(1200);
    // a bare patch above and a white one below do not move it
    expect(line(grid([0, 0, 9, 0, 0, 0, 9, 9, 0, 9, 9, 9]))).toBe(1300);
  });

  it("is the lowest ground of all when snow lies everywhere, and null without any", () => {
    expect(line(grid([9, 9, 9]))).toBe(0);
    expect(line(grid([0, 0, 0]))).toBeNull();
    // a single white cell under bare heights is no line
    expect(line(grid([9, 0, 0, 0]))).toBeNull();
  });

  it("does not read cells without a value, off the map or west of the crest", () => {
    // taken for snow, either would pull the line down to 1,050 m
    expect(line(grid([0, 255, 255, 0, 9]))).toBe(1200);
    expect(line(grid([0, 9, 0, 9]), ground(-121.6, 1))).toBe(1150);
    expect(line(grid([0, 9, 0, 9]))).toBe(1050);
    expect(line(grid([0, 9]), () => NaN)).toBeNull();
    // the same cells, white, on the far side: nothing seen from Bend has snow
    const west = CREST_LON - 0.1;
    expect(line(grid([9, 9, 9], { west }), ground(west))).toBeNull();
  });

  it("is worked out once for each grid", () => {
    const s = grid([0, 0, 9, 9]);
    let n = 0;
    const h = (x) => { n++; return ground()(x); };
    expect(line(s, h)).toBe(1100);
    expect(n).toBe(4);
    expect(line(s, h)).toBe(1100);
    expect(n).toBe(4);
  });

  it("comes from the station fit when there is no grid, never below the sea", () => {
    const fit = (zeroKm, mmPerKm) => line({ source: "snotel", fit: { zeroKm, mmPerKm, n: 5 } });
    expect(fit(1.2, 500)).toBeCloseTo(1250, 6);
    expect(fit(-1, 500)).toBe(0);
    expect(fit(99, 0)).toBeNull();
    expect(line(undefined)).toBeNull();
  });
});

describe("the line on the page", () => {
  afterEach(() => { document.body.innerHTML = ""; });
  const box = () => {
    document.body.innerHTML = '<div data-now hidden></div><button id="other">x</button>';
    const el = document.querySelector("[data-now]");
    el.addEventListener("click", (e) => pressReading(el, e.target));
    return el;
  };
  const A = { id: "temp", text: "31°F", more: "light snow", detail: "Measured at Bend airport." };
  const B = { id: "river", text: "Deschutes 1,204 cfs", more: "", detail: "Measured at Benham Falls." };
  const btn = (el, id) => el.querySelector(`[data-reading="${id}"]`);
  const detail = (el) => el.querySelector("#now-detail");

  // "cold air in the valley" went to a second row: a big pale box over the mountains
  it("keeps to one row: first the remark goes, then the airport's words", () => {
    const X = { id: "extra", text: "cold air in the valley", more: "", detail: "Below 1,200 m." };
    let room = 0;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function () {
      if (!this.classList.contains("now-line")) return 20;
      const gone = [this.matches(".is-short") && "[data-reading=extra]", this.matches(".is-shortest") && ".now-more"].filter(Boolean).join();
      const n = [...this.querySelectorAll("span")].filter((e) => !gone || !e.closest(gone)).reduce((s, e) => s + e.textContent.length, 0);
      return n > room ? 40 : 20;
    });
    const el = box(), line = () => el.querySelector(".now-line").className;
    for (const [r, want] of [[80, "now-line"], [40, "now-line is-short"], [15, "now-line is-short is-shortest"], [80, "now-line"]]) {
      room = r;
      renderReadings(el, [A, X], "Bend now");
      expect(line()).toBe(want);
    }
    vi.restoreAllMocks();
  });

  it("stays hidden with nothing to say, and shows one button a reading", () => {
    const el = box();
    renderReadings(el, [], "Bend now");
    expect(el.hidden).toBe(true);
    renderReadings(el, [A, B], "Bend now");
    expect(el.hidden).toBe(false);
    expect(el.querySelector(".now-place").textContent).toBe("Bend now");
    expect([...el.querySelectorAll("button")].map((b) => [b.type, b.textContent, b.getAttribute("aria-expanded"), b.getAttribute("aria-controls")])).toEqual([
      ["button", "31°F, light snow", "false", "now-detail"],
      ["button", "Deschutes 1,204 cfs", "false", "now-detail"],
    ]);
    expect(detail(el).hidden).toBe(true);
  });

  it("opens one detail at a time and closes it with a second press", () => {
    const el = box();
    renderReadings(el, [A, B], "Bend now");
    btn(el, "temp").click();
    expect([detail(el).hidden, detail(el).textContent, btn(el, "temp").getAttribute("aria-expanded")]).toEqual([false, A.detail, "true"]);
    btn(el, "river").click();
    expect([detail(el).textContent, btn(el, "temp").getAttribute("aria-expanded"), btn(el, "river").getAttribute("aria-expanded")]).toEqual([B.detail, "false", "true"]);
    btn(el, "river").click();
    expect([detail(el).hidden, detail(el).textContent]).toEqual([true, ""]);
    // beside the buttons nothing happens
    el.querySelector(".now-place").click();
    expect(detail(el).hidden).toBe(true);
  });

  it("changes the texts in place, so an open detail and the keyboard's place survive a refresh", () => {
    const el = box();
    renderReadings(el, [A, B], "Bend now");
    const b = btn(el, "temp");
    b.focus();
    b.click();
    renderReadings(el, [{ ...A, text: "30°F", more: "", detail: "Later." }, B], "Bend now");
    expect(btn(el, "temp")).toBe(b);
    expect([b.textContent, detail(el).textContent, document.activeElement]).toEqual(["30°F", "Later.", b]);
  });

  it("keeps both through a change of which readings there are, but not for one that went away", () => {
    const el = box();
    renderReadings(el, [A], "Bend now");
    btn(el, "temp").focus();
    btn(el, "temp").click();
    renderReadings(el, [A, B], "Bend now");
    expect(document.activeElement).toBe(btn(el, "temp"));
    expect(detail(el).textContent).toBe(A.detail);
    renderReadings(el, [B], "Bend now");
    expect([detail(el).hidden, btn(el, "river").getAttribute("aria-expanded")]).toEqual([true, "false"]);
    expect(document.activeElement).toBe(document.body);
  });

  it("does not take the keyboard from elsewhere", () => {
    const el = box();
    document.querySelector("#other").focus();
    renderReadings(el, [A, B], "Bend now");
    renderReadings(el, [B], "Bend now");
    expect(document.activeElement.id).toBe("other");
  });

  it("writes texts as text, never as markup", () => {
    const el = box();
    const x = '<img src=x onerror="alert(1)">';
    renderReadings(el, [{ id: "temp", text: x, more: x, detail: x }], x);
    btn(el, "temp").click();
    expect(el.querySelector("img")).toBeNull();
    expect(detail(el).textContent).toBe(x);
  });
});
