import { describe, expect, it } from "vitest";
import { validSnow, snowTexture, snowGeo, snowScene, MM_PER_CODE, NO_DATA, THRESHOLD_MM, MAX_CELLS, MAX_GRID_MS, MAX_FIT_MS, NONE_KM, rainShadow, SHADOW_KM } from "../../../blog/public/js/terrain/snow.js";

const NOW = Date.parse("2026-12-27T00:47:00Z");
const H = 3600000;
const iso = (ms) => new Date(ms).toISOString();
const enc = (arr) => btoa(String.fromCharCode(...arr));
const grid = (o = {}) => ({ source: "snodas", date: "2026-12-26", time: iso(NOW - 20 * H), rows: 2, cols: 3, north: 44.45, west: -122.4, step: 1 / 120, depth: enc([0, 3, 50, 254, NO_DATA, 1]), stale: false, ...o });
const fit = (o = {}) => ({ source: "snotel", time: iso(NOW - H), fit: { zeroM: 900, mmPerM: 1.2, n: 9, ...o.fit }, stale: false, ...o, ...(o.fit ? { fit: { zeroM: 900, mmPerM: 1.2, n: 9, ...o.fit } } : {}) });

describe("constants", () => {
  it("match the server encoding and limits", () => {
    expect([MM_PER_CODE, NO_DATA, THRESHOLD_MM, MAX_CELLS, MAX_GRID_MS, MAX_FIT_MS, NONE_KM]).toEqual([10, 255, 25, 262144, 80 * H, 6 * H, 99]);
  });
});

describe("validSnow", () => {
  it("keeps a good SNODAS grid, cut to what the scene reads", () => {
    const v = validSnow({ ...grid(), extra: 1 }, NOW, false);
    expect(v).toEqual({ source: "snodas", time: iso(NOW - 20 * H), date: "2026-12-26", rows: 2, cols: 3, step: 1 / 120, north: 44.45, west: -122.4, depth: grid().depth, stale: false });
    expect(validSnow(grid({ stale: true }), NOW, false).stale).toBe(true);
  });
  it("takes the date from the time when the date field is bad", () => {
    expect(validSnow(grid({ date: "Dec 26" }), NOW, false).date).toBe("2026-12-26");
    expect(validSnow(grid({ date: 5 }), NOW, false).date).toBe("2026-12-26");
  });
  it("drops anything that is not an object, has no time, or comes from the future", () => {
    expect(validSnow(null, NOW, false)).toBeNull();
    expect(validSnow([], NOW, false)).toBeNull();
    expect(validSnow(grid({ time: "x" }), NOW, false)).toBeNull();
    expect(validSnow(grid({ time: 5 }), NOW, false)).toBeNull();
    expect(validSnow(grid({ time: iso(NOW + 6 * 60000) }), NOW, false)).toBeNull();
    expect(validSnow(grid({ time: iso(NOW + 4 * 60000) }), NOW, false)).not.toBeNull();
    expect(validSnow({ ...grid(), source: "radar" }, NOW, false)).toBeNull();
  });
  it("drops a model day older than 80 hours, except recorded fixtures", () => {
    expect(validSnow(grid({ time: iso(NOW - 81 * H) }), NOW, false)).toBeNull();
    expect(validSnow(grid({ time: iso(NOW - 81 * H) }), NOW, true)).not.toBeNull();
  });
  it("drops a grid whose size, place or cells do not add up", () => {
    for (const o of [{ rows: 0 }, { cols: 1.5 }, { rows: "2" }, { cols: 0 }, { rows: 1024, cols: 1024 }, { step: 0 }, { step: 2 }, { north: 91 }, { west: -181 }, { depth: enc([1, 2]) }, { depth: "%%%" }, { depth: 7 }]) {
      expect(validSnow(grid(o), NOW, false), JSON.stringify(o)).toBeNull();
    }
  });
  it("keeps a good SNOTEL fit in km, and a no-snow fit as a line above every peak", () => {
    expect(validSnow(fit(), NOW, false)).toEqual({ source: "snotel", time: iso(NOW - H), fit: { zeroKm: 0.9, mmPerKm: 1200, n: 9 }, stale: false });
    expect(validSnow(fit({ fit: { none: true, zeroM: 0, mmPerM: 0 } }), NOW, false).fit).toEqual({ zeroKm: NONE_KM, mmPerKm: 0, n: 9 });
    expect(validSnow(fit({ stale: true }), NOW, false).stale).toBe(true);
    expect(validSnow(fit({ fit: { none: true }, stale: true }), NOW, false).stale).toBe(true);
  });
  it("drops an old or broken fit", () => {
    expect(validSnow(fit({ time: iso(NOW - 7 * H) }), NOW, false)).toBeNull();
    expect(validSnow(fit({ time: iso(NOW - 7 * H) }), NOW, true)).not.toBeNull();
    expect(validSnow({ source: "snotel", time: iso(NOW), fit: null }, NOW, false)).toBeNull();
    for (const f of [{ n: 0 }, { n: 1.5 }, { mmPerM: 0 }, { mmPerM: 11 }, { zeroM: -2000 }, { zeroM: 10000 }, { zeroM: "1" }]) {
      expect(validSnow(fit({ fit: f }), NOW, false), JSON.stringify(f)).toBeNull();
    }
  });
});

describe("snowTexture and snowGeo", () => {
  it("puts the depth code in R and has-data in G", () => {
    const t = snowTexture(validSnow(grid(), NOW, false));
    expect(t.w).toBe(3);
    expect(t.h).toBe(2);
    expect(Array.from(t.px.slice(0, 8))).toEqual([0, 255, 255, 255, 3, 255, 255, 255]);
    // no data: R 0, G 0
    expect(Array.from(t.px.slice(16, 20))).toEqual([0, 0, 255, 255]);
    expect(t.px[12]).toBe(254);
  });
  it("has nothing for a fit or no snow", () => {
    expect(snowTexture(null)).toBeNull();
    expect(snowTexture(validSnow(fit(), NOW, false))).toBeNull();
  });
  it("places the grid in grid km like the radar box", () => {
    const g = snowGeo(validSnow(grid(), NOW, false), -122.4, 44.45);
    expect(g[0]).toBeCloseTo(0, 9);
    expect(g[1]).toBeCloseTo(0, 9);
    // 1/120 degree: about 0.66 km east-west and 0.93 km north-south here
    expect(g[2]).toBeCloseTo(0.662, 2);
    expect(g[3]).toBeCloseTo(0.927, 2);
    expect(snowGeo(null, 0, 0)).toBeNull();
    expect(snowGeo(validSnow(fit(), NOW, false), 0, 0)).toBeNull();
    expect(snowGeo(validSnow(grid(), NOW, false), NaN, 0)).toBeNull();
    expect(snowGeo(validSnow(grid(), NOW, false), 0, Infinity)).toBeNull();
  });
});

describe("snowScene", () => {
  const on = { enabled: true, mode: "now" };
  it("is the fixed line when off, at another moment, or without snow data", () => {
    expect(snowScene({ snow: validSnow(grid(), NOW, false) }, { enabled: false })).toEqual({ mode: 0, tex: null, fit: null, line: "", state: "off" });
    expect(snowScene({ snow: validSnow(grid(), NOW, false) }, { enabled: true, mode: "dusk" }).state).toBe("moment");
    expect(snowScene(null, on)).toEqual({ mode: 0, tex: null, fit: null, line: "", state: "line" });
    expect(snowScene({}, { enabled: true }).state).toBe("line");
  });
  it("draws the SNODAS grid and says it is the model, with its day", () => {
    const s = { snow: validSnow(grid(), NOW, false) };
    const a = snowScene(s, on);
    expect(a).toMatchObject({ mode: 1, fit: null, state: "snodas", line: "snow: NOAA SNODAS model, Dec 26" });
    // the same grid again, even in a new answer: the same texture (no new upload)
    expect(snowScene(s, on).tex).toBe(a.tex);
    expect(snowScene({ snow: validSnow(grid(), NOW, false) }, on).tex).toBe(a.tex);
    // a changed grid: a new texture
    expect(snowScene({ snow: validSnow(grid({ depth: enc([9, 9, 9, 9, 9, 9]) }), NOW, false) }, on).tex).not.toBe(a.tex);
    expect(snowScene({ snow: validSnow(grid({ stale: true, date: "2027-01-05" }), NOW, false) }, on).line).toBe("snow: NOAA SNODAS model, Jan 5 (stale)");
  });
  it("uses the station fit and says it is provisional", () => {
    expect(snowScene({ snow: validSnow(fit(), NOW, false) }, on)).toEqual({ mode: 2, tex: null, fit: [0.9, 1200], state: "snotel", line: "snow: 9 NRCS SNOTEL stations (provisional), fitted to elevation" });
    expect(snowScene({ snow: validSnow(fit({ stale: true }), NOW, false) }, on).line).toMatch(/\(stale\)$/);
  });
});

describe("the rain shadow in the station fit", () => {
  it("leaves the crest and the west alone and thins the snow eastward", () => {
    expect([-40, 0].map(rainShadow)).toEqual([1, 1]);
    expect(rainShadow(SHADOW_KM)).toBe(0.5);
    expect(rainShadow(30)).toBeGreaterThan(0.08);
    expect(rainShadow(30)).toBeLessThan(0.12);
  });
});
