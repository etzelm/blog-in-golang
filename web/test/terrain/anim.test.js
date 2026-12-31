import { describe, it, expect } from "vitest";
import { animPlan, paceMs, tickIn, same, due, moveScale, sweepFrom, sweepSkip, easeStart, STILL_MS, WX_FPS, IDLE_MS, TICK_MS, TICK_LATE_MS, MOVE_DPR, SWEEP_BY_MS } from "../../../blog/public/js/terrain/anim.js";
import { skyState } from "../../../blog/public/js/terrain/astro.js";

describe("paceMs", () => {
  it("draws a picture without weather every five seconds: the sky turns less than a pixel meanwhile", () => {
    expect(paceMs(null)).toBe(STILL_MS);
    // the sky turns once a day; a 4K screen across 60 degrees
    const pxPerRad = 3840 / (Math.PI / 3);
    expect(((2 * Math.PI) / 86164) * pxPerRad * (STILL_MS / 1000)).toBeLessThan(1.5);
  });
  it("follows the wind, between one frame a second and WX_FPS", () => {
    expect(paceMs([0, 0])).toBe(1000);
    expect(paceMs([0.006, 0.008])).toBeCloseTo(500, 9);
    expect(paceMs([0, -0.2])).toBeCloseTo(1000 / WX_FPS, 9);
  });
});

describe("animPlan", () => {
  const base = { enabled: true, paused: false, hidden: false, reducedMotion: false, saveData: false, weak: false, focused: true, idleMs: 0, pace: 500 };
  it("stops when paused, hidden, off or asked to save", () => {
    for (const k of ["paused", "hidden", "reducedMotion", "saveData", "weak"]) expect(animPlan({ ...base, [k]: true })).toEqual({ mode: "stop", every: 0 });
    expect(animPlan({ ...base, enabled: false })).toEqual({ mode: "stop", every: 0 });
  });
  it("takes the pace while in use and only the clock's next minute when nobody looks", () => {
    expect(animPlan({ ...base, idleMs: IDLE_MS, tick: 7000 })).toEqual({ mode: "run", every: 500 });
    expect(animPlan({ ...base, idleMs: IDLE_MS + 1, tick: 7000 })).toEqual({ mode: "slow", every: 7000 });
    expect(animPlan({ ...base, focused: false, pace: STILL_MS, tick: 59000 })).toEqual({ mode: "slow", every: 59000 });
  });
});

describe("tickIn", () => {
  it("waits for the clock's next minute, a little past it", () => {
    const min = Date.UTC(2026, 11, 31, 21, 4);
    expect(tickIn(min)).toBe(TICK_MS + TICK_LATE_MS);
    expect(tickIn(min + 30000)).toBe(30000 + TICK_LATE_MS);
    expect(tickIn(min + 59999)).toBe(1 + TICK_LATE_MS);
    expect([TICK_MS, TICK_LATE_MS]).toEqual([60000, 200]);
  });
});

describe("same", () => {
  it("compares inputs value by value, objects by identity", () => {
    const o = {};
    expect(same([], [])).toBe(true);
    expect(same([1, "a", o, null], [1, "a", o, null])).toBe(true);
    expect(same([1, "a", o], [1, "a", {}])).toBe(false);
    expect(same([1, 2], [1, 2, 3])).toBe(false);
    expect(same([1, 2, 3], [1, 2])).toBe(false);
    expect(same([0.1 + 0.2], [0.3])).toBe(false);
  });
});

describe("due", () => {
  // frames drawn in one second of moving, on a screen of hz refreshes a second
  const drawn = (hz, hand) => {
    let n = 0, last = -1e9;
    for (let i = 0; i < hz; i++) if (due((i * 1000) / hz, last, hand)) { n++; last = (i * 1000) / hz; }
    return n;
  };
  it("draws about 60 frames a second under the hand and about 30 while easing, on any screen", () => {
    for (const hz of [60, 75, 120, 144, 165, 240]) {
      expect([hz, drawn(hz, true) >= 55 && drawn(hz, true) <= 83, drawn(hz, false) >= 28 && drawn(hz, false) <= 41]).toEqual([hz, true, true]);
    }
    expect([drawn(60, true), drawn(60, false)]).toEqual([60, 30]);
  });
  it("never holds back a frame at an unknown time", () => {
    expect(due(NaN, 0, true)).toBe(true);
  });
});

describe("moveScale", () => {
  it("cuts the pixels of a dense screen only", () => {
    expect([moveScale(1), moveScale(MOVE_DPR)]).toEqual([1, 1]);
    expect(moveScale(2)).toBeCloseTo(0.7, 9);
  });
});

describe("the opening", () => {
  const utc = (s) => Date.parse(s + "Z");
  const HOUR = 3600000;
  it("runs from the last sunrise, before dawn from the day before", () => {
    // sunrise in Bend on 28 December 2026 is at 7:39 AM
    const rise = sweepFrom(utc("2026-12-28T22:14:00"));
    expect(Math.abs(rise - utc("2026-12-28T15:39:00"))).toBeLessThan(2 * 60000);
    // the disc's upper edge on the horizon, the bending of the air included
    expect(skyState(rise).sun.alt).toBeCloseTo(-0.833, 2);
    // late evening is the next day in UTC and still the same day in Bend
    expect(sweepFrom(utc("2026-12-29T06:00:00"))).toBe(rise);
    // 5 AM: yesterday's
    expect(Math.abs(sweepFrom(utc("2026-12-28T13:00:00")) - (rise - 24 * HOUR))).toBeLessThan(2 * 60000);
    // never in the future and never more than a day back, at any hour
    for (let h = 0; h < 48; h++) {
      const now = utc("2026-06-20T00:00:00") + h * HOUR;
      expect(now - sweepFrom(now)).toBeGreaterThanOrEqual(0);
      expect(now - sweepFrom(now)).toBeLessThan(24.1 * HOUR);
    }
  });

  const may = { pinned: false, seen: false, paused: false, hidden: false, touched: false, scrollY: 0, hash: "", sinceLoad: 1500, now: utc("2026-12-28T22:14:00") };
  it("may play on a page nobody has touched yet", () => {
    expect(sweepSkip(may)).toBe("");
    expect(sweepSkip({ ...may, scrollY: 4, sinceLoad: SWEEP_BY_MS })).toBe("");
  });
  it.each([
    ["pinned", { pinned: true }], ["seen", { seen: true }], ["paused", { paused: true }], ["hidden", { hidden: true }],
    ["reading", { touched: true }], ["reading", { scrollY: 5 }], ["reading", { hash: "#experience" }],
    ["late", { sinceLoad: SWEEP_BY_MS + 1 }], ["sunrise", { now: utc("2026-12-28T16:30:00") }],
  ])("does not play: %s %o", (why, o) => {
    expect(sweepSkip({ ...may, ...o })).toBe(why);
  });
});

describe("easeStart", () => {
  const HOUR = 3600000, DAY = 24 * HOUR;
  it("starts at the sky's own time of day, at most half a day from the target", () => {
    const target = Date.parse("2024-05-11T06:45:00Z");
    for (const from of [target + 3 * HOUR, target - 5 * HOUR, target + 2.5 * 365 * DAY + 7 * HOUR, target - 900 * DAY - HOUR]) {
      const s = easeStart(from, target);
      expect(Math.abs(s - target)).toBeLessThanOrEqual(DAY / 2);
      expect((((s - from) % DAY) + DAY) % DAY).toBe(0);
    }
    expect(easeStart(target, target)).toBe(target);
    expect(easeStart(target + 12 * HOUR, target)).toBe(target + 12 * HOUR);
    expect(easeStart(target + 13 * HOUR, target)).toBe(target - 11 * HOUR);
  });
});
