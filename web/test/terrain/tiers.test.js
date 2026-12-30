import { describe, it, expect } from "vitest";
import { TIERS, HEADROOM, FLOOR, SAMPLE_EVERY, WINDOW_MS, LATE_K, DOWN_SHARE, UP_SHARE, UP_HOLD_MS, MIN_SAMPLES, CHOICES, initialTier, megapixels, budgetMs, tierFromProbe, adapt, choiceTier, readSession, writeSession, readChoice } from "../../../blog/public/js/terrain/tiers.js";

describe("tier table and constants", () => {
  it("has three live tiers that grow in cost", () => {
    expect(Object.keys(TIERS)).toEqual(["1", "2", "3"]);
    expect(TIERS[1].name).toBe("low");
    expect(TIERS[3].name).toBe("high");
    expect(TIERS[1].dpr).toBeLessThan(TIERS[2].dpr);
    expect(TIERS[2].dpr).toBeLessThan(TIERS[3].dpr);
    expect(TIERS[1].rainMax).toBeLessThan(TIERS[3].rainMax);
    expect(TIERS[3].fineCore).toBe(true);
    expect([HEADROOM, FLOOR, SAMPLE_EVERY, WINDOW_MS, LATE_K, DOWN_SHARE, UP_SHARE, UP_HOLD_MS, MIN_SAMPLES]).toEqual([0.5, 0.85, 10, 8000, 1, 0.4, 0.05, 20000, 8]);
  });
});

describe("initialTier", () => {
  it("small devices start low", () => {
    expect(initialTier({ deviceMemory: 4, cores: 8, width: 1200 })).toEqual({ tier: 1, reason: "hint-small-device" });
    expect(initialTier({ deviceMemory: 2 })).toEqual({ tier: 1, reason: "hint-small-device" });
    expect(initialTier({ cores: 4, width: 1200 })).toEqual({ tier: 1, reason: "hint-small-device" });
    expect(initialTier({ deviceMemory: 8, cores: 2 })).toEqual({ tier: 1, reason: "hint-small-device" });
  });

  it("a coarse pointer on a narrow viewport is a phone", () => {
    expect(initialTier({ deviceMemory: 8, cores: 8, coarse: true, width: 390 })).toEqual({ tier: 1, reason: "hint-phone" });
  });

  it("everything else starts at medium, never above", () => {
    expect(initialTier({ deviceMemory: 8, cores: 8, coarse: true, width: 820 })).toEqual({ tier: 2, reason: "hint-default" });
    expect(initialTier({ deviceMemory: 8, cores: 8, coarse: false, width: 400 })).toEqual({ tier: 2, reason: "hint-default" });
    expect(initialTier({ width: 1200 })).toEqual({ tier: 2, reason: "hint-default" });
    expect(initialTier({ deviceMemory: 16, cores: 16, width: 2000 })).toEqual({ tier: 2, reason: "hint-default" });
  });
});

describe("megapixels and budget", () => {
  it("counts pixels at the lower of the tier dpr and the device dpr", () => {
    expect(megapixels({ w: 1000, h: 1000, dpr: 2 }, 1.5)).toBeCloseTo(2.25, 9);
    expect(megapixels({ w: 1000, h: 1000, dpr: 1 }, 2)).toBeCloseTo(1, 9);
    expect(megapixels({ w: 1000, h: 500 }, 2)).toBeCloseTo(0.5, 9);
  });

  it("budget is the frame time of the tier, phone rates when coarse", () => {
    expect(budgetMs(1, false)).toBeCloseTo(1000 / 24, 9);
    expect(budgetMs(1, true)).toBe(50);
    expect(budgetMs(2, false)).toBeCloseTo(1000 / 30, 9);
    expect(budgetMs(2, true)).toBeCloseTo(1000 / 24, 9);
    expect(budgetMs(3, true)).toBeCloseTo(1000 / 30, 9);
  });
});

describe("tierFromProbe", () => {
  const view = { w: 1000, h: 1000, dpr: 2 };

  it("rejects an unusable probe and keeps the starting tier", () => {
    for (const [ms, v] of [[NaN, view], [-1, view], [undefined, view], [5, null], [5, undefined], [5, { w: 0, h: 10, dpr: 1 }]]) {
      expect(tierFromProbe(ms, 2, v)).toEqual({ tier: 2, reason: "probe-invalid", predict: {} });
    }
  });

  it("predicts each tier from the cost per megapixel", () => {
    const r = tierFromProbe(10, 2, view);
    expect(r.predict).toEqual({ 1: 4.44, 2: 10, 3: 17.78 });
  });

  it("picks the highest tier that fits half its frame budget", () => {
    expect(tierFromProbe(1, 2, view)).toMatchObject({ tier: 3, reason: "probe" });
    expect(tierFromProbe(10, 2, view)).toMatchObject({ tier: 2, reason: "probe" });
    expect(tierFromProbe(20, 2, view)).toMatchObject({ tier: 1, reason: "probe" });
  });

  it("a zero ms probe is valid and gives the top tier", () => {
    expect(tierFromProbe(0, 2, view)).toMatchObject({ tier: 3, reason: "probe" });
  });

  it("uses tier 1 when it only fits its budget tightly", () => {
    const r = tierFromProbe(60, 2, view);
    expect(r).toMatchObject({ tier: 1, reason: "probe-tight" });
    expect(r.predict[1]).toBeGreaterThan(HEADROOM * budgetMs(1, false));
    expect(r.predict[1]).toBeLessThanOrEqual(FLOOR * budgetMs(1, false));
  });

  it("falls back to the stills when even tier 1 is too slow", () => {
    expect(tierFromProbe(100, 2, view)).toMatchObject({ tier: 0, reason: "probe-too-slow" });
  });

  it("works from a tier 1 start and with phone budgets", () => {
    expect(tierFromProbe(2, 1, view)).toMatchObject({ tier: 3, reason: "probe" });
    const phone = { w: 390, h: 844, dpr: 3, coarse: true };
    expect(tierFromProbe(3, 1, phone).tier).toBeGreaterThan(0);
    expect(tierFromProbe(500, 1, phone)).toMatchObject({ tier: 0, reason: "probe-too-slow" });
  });
});

describe("adapt", () => {
  const fresh = (over = {}) => ({ tier: 2, samples: [], upAt: 0, raised: false, ...over });
  const B = 33;
  // feed n samples spaced `gap` ms from t0 with the given frame time; return the last result
  function feed(s, n, ms, { t0 = 0, gap = 1000 } = {}) {
    let r = { state: s, changed: false };
    for (let i = 0; i < n; i++) {
      r = adapt(r.state, t0 + i * gap, ms, B);
      if (r.changed) break;
    }
    return r;
  }

  it("needs MIN_SAMPLES before it decides", () => {
    const r = feed(fresh(), MIN_SAMPLES - 1, 100);
    expect(r.changed).toBe(false);
    expect(r.state.samples).toHaveLength(MIN_SAMPLES - 1);
    expect(r.state.tier).toBe(2);
  });

  it("steps down at once when too many frames are late", () => {
    const r = feed(fresh(), MIN_SAMPLES, 100);
    expect(r.changed).toBe(true);
    expect(r.state).toMatchObject({ tier: 1, samples: [], upAt: 0, raised: true, reason: "adapt-down" });
  });

  it("from tier 1 a late window means the stills", () => {
    const r = feed(fresh({ tier: 1 }), MIN_SAMPLES, 100);
    expect(r.changed).toBe(true);
    expect(r.state).toMatchObject({ tier: 0, samples: [], reason: "adapt-too-slow" });
  });

  it("a frame exactly on budget is not late", () => {
    const r = feed(fresh(), 12, B);
    expect(r.changed).toBe(false);
    expect(r.state.samples.every((x) => !x.late)).toBe(true);
  });

  it("holds when the late share is between the up and down limits and cancels a pending up", () => {
    let s = fresh({ upAt: 99999 });
    let r = { state: s };
    for (let i = 0; i < 10; i++) r = adapt(r.state, i * 500, i === 3 ? 100 : 5, B);
    expect(r.changed).toBe(false);
    expect(r.state.tier).toBe(2);
    expect(r.state.upAt).toBe(0);
  });

  it("steps up once after a calm hold, then not again", () => {
    let r = { state: fresh() };
    let upT = null;
    for (let t = 0; t <= 40000 && upT === null; t += 1000) {
      r = adapt(r.state, t, 5, B);
      if (r.changed) upT = t;
      else if (t === MIN_SAMPLES * 1000 - 1000) expect(r.state.upAt).toBe(t + UP_HOLD_MS);
    }
    expect(upT).toBe(7000 + UP_HOLD_MS);
    expect(r.state).toMatchObject({ tier: 3, raised: true, upAt: 0, samples: [], reason: "adapt-up" });
    // raised: calm frames never step up again
    const again = feed(r.state, 60, 5, { t0: 50000 });
    expect(again.changed).toBe(false);
    expect(again.state.tier).toBe(3);
  });

  it("waits for the hold before stepping up", () => {
    let r = feed(fresh(), 8, 5);
    expect(r.state.upAt).toBe(7000 + UP_HOLD_MS);
    r = adapt(r.state, 12000, 5, B);
    expect(r.changed).toBe(false);
    expect(r.state.upAt).toBe(7000 + UP_HOLD_MS);
  });

  it("does not step up past the top or the ceiling, and a raised state stays put", () => {
    expect(feed(fresh({ tier: 3 }), 40, 5).state.tier).toBe(3);
    const capped = feed(fresh({ tier: 2, ceiling: 2 }), 40, 5);
    expect(capped.changed).toBe(false);
    expect(capped.state.tier).toBe(2);
    const raised = feed(fresh({ raised: true }), 40, 5);
    expect(raised.changed).toBe(false);
    expect(raised.state.tier).toBe(2);
  });

  it("a ceiling of 3 allows 2 to 3", () => {
    let r = { state: fresh({ ceiling: 3 }) };
    for (let t = 0; t <= 30000 && !r.changed; t += 1000) r = adapt(r.state, t, 5, B);
    expect(r.state.tier).toBe(3);
  });

  it("forgets samples older than the window, but for the last few", () => {
    let r = { state: fresh() };
    for (let i = 0; i < 20; i++) r = adapt(r.state, i * 100, 5, B);
    r = adapt(r.state, 20000, 5, B);
    expect(r.state.samples).toHaveLength(MIN_SAMPLES);
  });

  // frames of the given cost, timed as the page times them: one in
  // SAMPLE_EVERY, and every frame after a very slow one
  const play = (costs, state = fresh()) => {
    let r = { state, changed: false }, t = 0, changes = 0, n = 0;
    for (const [i, ms] of costs.entries()) {
      t += Math.max(ms, 1000 / 30);
      const regular = (i + 1) % SAMPLE_EVERY === 0;
      if (!regular && r.state.every !== 1) continue;
      r = adapt(r.state, t, ms, B, regular);
      if (r.changed) { changes++; n = n || i + 1; }
    }
    return { state: r.state, changes, first: n };
  };
  const frames = (n, ms) => new Array(n).fill(ms);

  it("steps down after three very slow frames in a row", () => {
    const r = play([...frames(20, 15), ...frames(12, 900)]);
    expect(r.changes).toBeGreaterThan(0);
    expect(r.first).toBeLessThanOrEqual(32);
    expect(play(frames(12, 900)).first).toBe(12);
  });

  it("steps down a device at five frames a second, whose samples are far apart", () => {
    const r = play(frames(100, 200));
    expect(r.changes).toBe(1);
    expect(r.first).toBe(SAMPLE_EVERY * MIN_SAMPLES);
  });

  it("leaves a healthy device alone after a stall or a second or two of late frames", () => {
    for (let phase = 0; phase < 10; phase++) {
      for (const burst of [[1450, 40, 40], [2000], frames(15, 40), frames(30, 40), [400, 400]]) {
        const r = play([...frames(phase, 15), ...burst, ...frames(300, 15)]);
        expect([phase, burst.length, r.changes]).toEqual([phase, burst.length, 0]);
      }
    }
  });

  it("does not mutate the previous state", () => {
    const s = fresh();
    const frozen = JSON.stringify(s);
    adapt(s, 0, 100, B);
    expect(JSON.stringify(s)).toBe(frozen);
  });
});

describe("choice and storage", () => {
  const store = (items) => ({ getItem: (k) => (k in items ? items[k] : null), setItem: (k, v) => (items[k] = String(v)) });
  const throwing = () => {
    throw new Error("blocked");
  };

  it("choiceTier maps Auto, Low and High", () => {
    expect(CHOICES).toEqual(["auto", "low", "high"]);
    expect(choiceTier("low")).toBe(1);
    expect(choiceTier("high")).toBe(3);
    expect(choiceTier("auto")).toBe(0);
    expect(choiceTier("bogus")).toBe(0);
    expect(choiceTier(undefined)).toBe(0);
  });

  it("readChoice returns a known choice or auto", () => {
    expect(readChoice({ localStorage: store({ "terrain-quality": "low" }) })).toBe("low");
    expect(readChoice({ localStorage: store({ "terrain-quality": "high" }) })).toBe("high");
    expect(readChoice({ localStorage: store({ "terrain-quality": "auto" }) })).toBe("auto");
    expect(readChoice({ localStorage: store({ "terrain-quality": "ultra" }) })).toBe("auto");
    expect(readChoice({ localStorage: store({}) })).toBe("auto");
  });

  it("readChoice survives blocked storage", () => {
    expect(readChoice({ localStorage: { getItem: throwing } })).toBe("auto");
    expect(readChoice({})).toBe("auto");
  });

  it("writeSession keeps the tier and reason, readSession returns them", () => {
    const items = {};
    const win = { sessionStorage: store(items) };
    writeSession(win, { tier: 2, reason: "probe", extra: "dropped" });
    expect(JSON.parse(items["terrain-tier"])).toEqual({ tier: 2, reason: "probe" });
    expect(readSession(win)).toEqual({ tier: 2, reason: "probe" });
    writeSession(win, { tier: 0, reason: "probe-too-slow" });
    expect(readSession(win)).toEqual({ tier: 0, reason: "probe-too-slow" });
  });

  it("readSession rejects bad values", () => {
    const of = (v) => readSession({ sessionStorage: store(v === undefined ? {} : { "terrain-tier": v }) });
    expect(of(undefined)).toBeNull();
    expect(of("null")).toBeNull();
    expect(of("not json")).toBeNull();
    expect(of(JSON.stringify({ tier: 4 }))).toBeNull();
    expect(of(JSON.stringify({ tier: -1 }))).toBeNull();
    expect(of(JSON.stringify({ reason: "x" }))).toBeNull();
    expect(of(JSON.stringify({ tier: 3, reason: "x" }))).toEqual({ tier: 3, reason: "x" });
  });

  it("storage that throws is tolerated both ways", () => {
    const win = { sessionStorage: { getItem: throwing, setItem: throwing } };
    expect(readSession(win)).toBeNull();
    expect(() => writeSession(win, { tier: 1, reason: "x" })).not.toThrow();
    expect(readSession({})).toBeNull();
    expect(() => writeSession({}, { tier: 1, reason: "x" })).not.toThrow();
  });
});
