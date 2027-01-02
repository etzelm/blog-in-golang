import { describe, expect, it } from "vitest";
import { validFlow, validTemps, iceCm, snowAt, lakeState, flowLook, riverAttr, flowWord, waterScene, iceLine } from "../../../blog/public/js/terrain/flow.js";
import { decodeWater, riverMesh } from "../../../blog/public/js/terrain/water.js";
import { bin } from "./data.js";

const NOW = Date.parse("2026-12-27T00:47:00Z");
// flow.js: Stefan cm per root degree day, thaw cm per degree day, the cold pool (C), the water's exchange (m a day), the default depth (m), the thickest ice
const [STEFAN_CM, MELT_CM, COLD_POOL_C, EXCHANGE_M, DEPTH_M, MAX_ICE_CM] = [2.4, 0.35, 2, 0.15, 4, 100];
const gauge = (o = {}) => ({ id: "14064500", name: "Deschutes at Benham Falls", river: "Deschutes River", agency: "owrd", lat: 43.93, lon: -121.41, cfs: 464, median: 555, pct: 16, time: "2026-12-27T00:30:00Z", stale: false, ...o });
const temps = (c, o = {}) => ({ from: "2026-10-01", refM: 1500, c, depths: {}, ...o });
const days = (n, v) => new Array(n).fill(v);

describe("validFlow", () => {
  it("keeps good gauges and drops bad ones", () => {
    const bad = [null, gauge({ id: "" }), gauge({ name: 3 }), gauge({ river: "x".repeat(81) }), gauge({ agency: "x" }), gauge({ lat: 91 }), gauge({ lon: "1" }), gauge({ cfs: -1 }), gauge({ median: NaN }), gauge({ pct: 101 }), gauge({ time: 5 }), gauge({ time: "2026-12-27T09:00:00Z" }), gauge({ time: "2026-12-26T00:00:00Z" })];
    const v = validFlow({ gauges: [gauge(), gauge({ id: "2", agency: "usgs", stale: true }), ...bad] }, NOW);
    expect(v.gauges.map((g) => [g.id, g.stale])).toEqual([["14064500", false], ["2", true]]);
    // a recorded fixture keeps its age
    expect(validFlow({ gauges: [gauge({ time: "2026-12-26T00:00:00Z" })] }, NOW, true).gauges).toHaveLength(1);
  });
  it("is null without a usable gauge", () => {
    for (const raw of [null, [], {}, { gauges: {} }, { gauges: [] }, { gauges: days(65, gauge()) }]) expect(validFlow(raw, NOW)).toBeNull();
  });
});

describe("validTemps", () => {
  const good = temps(days(87, 1), { from: "2026-10-01", stale: true });
  it("keeps a whole recent season", () => {
    const v = validTemps(good, NOW);
    expect([v.c.length, v.stale, new Date(v.last).toISOString().slice(0, 10)]).toEqual([87, true, "2026-12-26"]);
    expect(validTemps(temps(days(40, 1)), NOW)).toBeNull();
    expect(validTemps(temps(days(40, 1)), NOW, true)).not.toBeNull();
  });
  it("keeps the lake depths, if any", () => {
    expect(validTemps({ ...good, depths: { "Elk Lake 1488": 3.7 } }, NOW).depths).toEqual({ "Elk Lake 1488": 3.7 });
    expect(validTemps({ ...good, depths: ["x"] }, NOW).depths).toEqual({});
  });
  it("refuses a broken, gappy or future record", () => {
    for (const raw of [null, {}, temps(days(87, 1), { from: "2026-10-02" }), temps(days(87, 1), { from: 1 }), temps(days(87, 1), { refM: -1 }), temps(null), temps([]), temps(days(367, 1)), temps([...days(86, 1), "1"]), temps([...days(86, 1), 99]), temps([...days(60, 1), ...days(27, null)]), temps(days(100, 1))]) expect(validTemps(raw, NOW)).toBeNull();
  });
});

describe("iceCm, water that cools and then freezes", () => {
  // a day's value that is t C at a lake at the reference height
  const at = (t) => t + COLD_POOL_C;
  // water this shallow takes the air's temperature in one day
  const thin = EXCHANGE_M;
  it("turns the cooling past 0 C into ice, then grows as Stefan's square root", () => {
    expect(iceCm(temps([at(-25)]), 1500, thin)).toBeCloseTo(STEFAN_CM * 5, 6);
    expect(iceCm(temps([at(-25), ...days(10, at(-10))]), 1500, thin)).toBeCloseTo(STEFAN_CM * Math.sqrt(25 + 100), 6);
    // a mild day keeps the water open
    expect(iceCm(temps([at(3)]), 1500, thin)).toBe(0);
  });
  it("melts by thawing degree days and freezes again quickly", () => {
    expect(iceCm(temps([at(-100), at(4)]), 1500, thin)).toBeCloseTo(STEFAN_CM * 10 - MELT_CM * 4, 6);
    expect(iceCm(temps([at(-1), at(20)]), 1500, thin)).toBe(0);
    expect(iceCm(temps([at(-1), at(20), at(-4)]), 1500, thin)).toBeCloseTo(STEFAN_CM * 2, 6);
  });
  it("freezes a deep lake late or not at all", () => {
    const t = temps(days(60, at(-8)));
    const [marsh, pond, caldera] = [iceCm(t, 1500, 1), iceCm(t, 1500, DEPTH_M), iceCm(t, 1500, 50)];
    expect(marsh).toBeGreaterThan(pond);
    expect(pond).toBeGreaterThan(0);
    expect(caldera).toBe(0);
  });
  it("is colder higher up and in the basins, capped, and skips gaps", () => {
    const t = temps(days(60, 1));
    expect(iceCm(t, 2500, DEPTH_M)).toBeGreaterThan(iceCm(t, 2000, DEPTH_M));
    expect(iceCm(t, 500, DEPTH_M)).toBe(0);
    // 1 C at the stations' lapse is -1 C in the basin
    expect(iceCm(temps([1]), 1500, thin)).toBeCloseTo(STEFAN_CM * Math.sqrt(COLD_POOL_C - 1), 6);
    expect(iceCm(temps(days(366, -40)), 2000, thin)).toBe(MAX_ICE_CM);
    expect(iceCm(temps([null, at(-25), null]), 1500, thin)).toBeCloseTo(STEFAN_CM * 5, 6);
  });
});

describe("snowAt", () => {
  it("reads the model grid, the station fit, or nothing", () => {
    expect(snowAt(null)(44, -121, 1500)).toBe(0);
    const grid = snowAt({ source: "snodas", rows: 1, cols: 2, step: 1, north: 45, west: -122, depth: btoa(String.fromCharCode(5, 255)) });
    expect([grid(44.5, -121.5), grid(44.5, -120.5), grid(46, -121.5), grid(43, -121.5), grid(44.5, -123), grid(44.5, -119)]).toEqual([50, 0, 0, 0, 0, 0]);
    const fit = snowAt({ source: "snotel", fit: { zeroKm: 1, mmPerKm: 500 } });
    expect([fit(44, -122, 2000), fit(44, -122, 500)]).toEqual([500, 0]);
    // east of the crest the same height has far less
    expect(fit(44, -121.3, 2000)).toBeLessThan(50);
  });
});

describe("lakeState", () => {
  const water = { xy: new Float32Array([0, 0, 100, 0, 0, 100, 5000, 0, 5100, 0, 5000, 100]), lakes: [{ heightM: 2500, areaHa: 10, v0: 0, nv: 3 }, { heightM: 0, areaHa: 10, v0: 3, nv: 3 }, { heightM: 2500, areaHa: 10, v0: 6, nv: 0 }] };
  it("freezes the high lake, leaves the low one, and marks snow on the ice", () => {
    const s = lakeState(water, temps(days(87, -5)), () => 100, -121.4, 44.1);
    expect([s.frozen, s.snowy, s.total]).toEqual([1, 1, 3]);
    expect(Array.from(s.attr)).toEqual([1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
    const bare = lakeState(water, temps(days(87, -5)), () => 0, -121.4, 44.1);
    expect([bare.frozen, bare.snowy]).toEqual([1, 0]);
  });
  it("shows a skin of ice without calling it frozen", () => {
    const thin = { ...water, lakes: water.lakes.map((l) => ({ ...l, name: "Pond" })) };
    // a bad depth is the default depth
    const s = lakeState(thin, temps([COLD_POOL_C - 0.2], { refM: 2500, depths: { "Pond 2500": EXCHANGE_M, "Pond 0": "deep" } }), () => 100, -121.4, 44.1);
    expect(s.frozen).toBe(0);
    expect(s.attr[0]).toBeGreaterThan(0);
    expect(s.attr[0]).toBeLessThan(0.5);
  });
});

describe("flow looks", () => {
  it("sets width by the flow over the median, bounded, and brightness by percentile", () => {
    expect(flowLook({ cfs: 100, median: 100, pct: 50 })).toEqual([1, 0]);
    expect(flowLook({ cfs: 200, median: 100, pct: 100 })[0]).toBeCloseTo(Math.pow(2, 0.26), 9);
    expect(flowLook({ cfs: 200, median: 100, pct: 100 })[1]).toBe(0.25);
    expect(flowLook({ cfs: 1e5, median: 1, pct: 0 })).toEqual([1.6, -0.25]);
    expect(flowLook({ cfs: 0, median: 100, pct: 0 })[0]).toBe(0.6);
    expect(flowLook({ cfs: 5, median: 0, pct: 50 })[0]).toBe(1);
  });
  it("gives each segment the nearest gauge of its river", () => {
    const water = { rivers: [{ name: "A" }, { name: "B" }] };
    const segs = [{ r: 0, x: 0, n: 0 }, { r: 0, x: 0, n: 20 }, { r: 1, x: 0, n: 0 }];
    const g = (river, lat, cfs) => ({ river, lat, lon: -121, cfs, median: 100, pct: 50 });
    const a = riverAttr(water, segs, [g("A", 44, 0), g("A", 44.18, 1e6), g("C", 44, 9)], -121, 44);
    expect(a).toHaveLength(24);
    expect([a[0], a[8], a[16]].map((v) => +v.toFixed(2))).toEqual([0.6, 1.6, 1]);
  });
  it("matches the river mesh: a look per vertex", () => {
    const w = decodeWater(bin("water.bin"));
    const m = riverMesh(w, () => 0);
    expect(m.segs.length * 4 * 7).toBe(m.verts.length);
    const a = riverAttr(w, m.segs, [gauge({ cfs: 1110, median: 555, pct: 90 })], -121.4, 44.1);
    expect(a.length).toBe(m.segs.length * 8);
    const named = (name) => m.segs.findIndex((s) => w.rivers[s.r].name === name);
    expect(a[8 * named("Deschutes River")]).toBeGreaterThan(1.1);
    expect(a[8 * named("McKenzie River")]).toBe(1);
  });
  it("names the classes", () => {
    expect([0, 10, 25, 75, 76, 90, 91].map(flowWord)).toEqual(["much below normal", "below normal", "normal", "normal", "above normal", "above normal", "much above normal"]);
  });
});

describe("waterScene and lines", () => {
  const snap = { flow: validFlow({ gauges: [gauge({ id: "1", name: "Other", agency: "usgs" }), gauge()] }, NOW), lakeTemp: validTemps(temps(days(87, 1)), NOW) };
  const on = { flow: true, ice: true, mode: "now" };
  it("says the flow at Benham Falls with its class and agencies, as provisional", () => {
    const s = waterScene(snap, on);
    expect([s.flowState, s.iceState]).toEqual(["on", "on"]);
    expect(s.line).toBe("river flow: Deschutes at Benham Falls 464 cfs, below normal (OWRD and USGS, provisional)");
    const first = waterScene({ flow: { gauges: [{ ...snap.flow.gauges[0], stale: true }] } }, on);
    expect(first.line).toBe("river flow: Other 464 cfs, below normal (USGS, provisional) (stale)");
  });
  it("is off, low, another moment or missing as the case is", () => {
    for (const [opts, state] of [[{ flow: false, ice: false }, "off"], [{ ...on, low: true }, "low"], [{ ...on, mode: "day" }, "moment"]]) {
      expect(waterScene(snap, opts)).toEqual({ flowState: state, iceState: state, gauges: null, temps: null, line: "" });
    }
    expect(waterScene(null, on).flowState).toBe("missing");
    expect(waterScene({}, { flow: true, ice: true }).iceState).toBe("missing");
  });
  it("says frozen lakes or open water, as an estimate", () => {
    expect(iceLine({ frozen: 12, total: 117 }, {})).toBe("lake ice: 12 of 117 lakes frozen (estimated from air temperatures)");
    expect(iceLine({ frozen: 0, total: 117 }, { stale: true })).toBe("lakes: open water (estimated from air temperatures) (stale)");
  });
});
