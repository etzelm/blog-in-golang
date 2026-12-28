import { describe, expect, it } from "vitest";
import { BOX, MARGIN_KM, MAX_FIRES, SHARE_MAX, TEXEL_KM, burning, fireGeo, fireScene, fireTexture, radiusKm, validFires } from "../../../blog/public/js/terrain/fires.js";
import { toKm } from "../../../blog/public/js/terrain/wx.js";

const NOW = Date.parse("2026-08-20T22:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const LON0 = -121.68, LAT0 = 44.08;
// Bend, 40 minutes old, a nadir VIIRS pixel
const ONE = [44.0582, -121.3153, 0.375, 0.375, 40, 375, 16];
const MODIS = [44.2, -121.8, 1, 1, 200, 1000, 60];
const raw = (o = {}) => ({ source: "firms", asOf: iso(NOW), d: [ONE], stale: false, ...o });
const snap = (d = [ONE], o = {}) => ({ status: "live", skewMs: 0, fires: { asOf: iso(NOW), d, stale: false }, ...o });
const opts = (o = {}) => ({ enabled: true, mode: "now", now: NOW, lon0: LON0, lat0: LAT0, tier: 2, ...o });

describe("validFires", () => {
  it("keeps good detections and drops bad ones", () => {
    const bad = [null, [1], [91, 0, 1, 1, 0, 375, 1], [0, 181, 1, 1, 0, 375, 1], [0, 0, 0, 1, 0, 375, 1], [0, 0, 1, 11, 0, 375, 1], [0, 0, 1, 1, -1, 375, 1], [0, 0, 1, 1, 1441, 375, 1], [0, 0, 1, 1, 0, 500, 1], [0, 0, 1, "1", 0, 375, 1], [0, 0, 1, 1, 0, 375], [0, 0, 1, 1, 0, 375, -1]];
    const v = validFires(raw({ d: [ONE, ...bad, MODIS] }), NOW, false);
    expect(v.d).toEqual([ONE, MODIS]);
    expect(v.stale).toBe(false);
    expect(validFires(raw({ d: Array(MAX_FIRES + 3).fill(ONE), stale: true }), NOW, false).d).toHaveLength(MAX_FIRES);
  });
  it("rejects the wrong shape, the future and an old live moment, but keeps a recorded one", () => {
    for (const r of [null, [], raw({ source: "x" }), raw({ d: "no" }), raw({ asOf: 5 }), raw({ asOf: "x".repeat(50) }), raw({ asOf: iso(NOW + 3600000) }), raw({ asOf: iso(NOW - 3600000) })]) {
      expect(validFires(r, NOW, false)).toBeNull();
    }
    expect(validFires(raw({ asOf: "2024-09-10T22:00:00Z" }), NOW, true).asOf).toBe("2024-09-10T22:00:00.000Z");
  });
});

describe("the footprint texture", () => {
  it("has the pixel's area", () => {
    expect(Math.PI * radiusKm(0.375, 0.375) ** 2).toBeCloseTo(0.375 * 0.375, 9);
    expect(radiusKm(1, 1)).toBeCloseTo(0.5642, 4);
  });
  it("covers the box with a margin", () => {
    const { geo, w, h } = fireGeo(LON0, LAT0, 0.125);
    const [x0, n0] = toKm(BOX.west, BOX.north, LON0, LAT0);
    expect(geo[0]).toBeCloseTo(x0 - MARGIN_KM, 9);
    expect(geo[1]).toBeCloseTo(n0 + MARGIN_KM, 9);
    expect(geo[2]).toBeCloseTo(w * 0.125, 9);
    expect(geo[3]).toBeCloseTo(h * 0.125, 9);
  });
  it("covers the real area of each pixel and nothing outside it", () => {
    for (const [det, texel] of [[ONE, TEXEL_KM.fine], [MODIS, TEXEL_KM.fine], [MODIS, TEXEL_KM.low]]) {
      const t = fireTexture([det], LON0, LAT0, texel);
      let core = 0, far = 0;
      const [x, n] = toKm(det[1], det[0], LON0, LAT0);
      for (let j = 0; j < t.h; j++) {
        for (let i = 0; i < t.w; i++) {
          const k = (j * t.w + i) * 2;
          core += t.px[k] / 255;
          const q = Math.hypot(t.geo[0] + (i + 0.5) * texel - x, t.geo[1] - (j + 0.5) * texel - n);
          if (t.px[k] || t.px[k + 1]) far = Math.max(far, q);
        }
      }
      // the lit area is the satellite pixel's area (antialiasing within 20 %)
      expect((core * texel * texel) / (det[2] * det[3])).toBeGreaterThan(0.85);
      expect((core * texel * texel) / (det[2] * det[3])).toBeLessThan(1.2);
      expect(far).toBeLessThanOrEqual(radiusKm(det[2], det[3]) + texel);
    }
  });
  it("lights as many patches as the measured power accounts for", () => {
    // 16 MW at 57 kW per square metre is 281 m2 of flame: 3 of the 156 patches
    expect(burning(0.375, 0.375, 16) * ((0.375 * 0.375) / 0.0009)).toBeCloseTo(3.12, 2);
    expect(burning(0.375, 0.375, 0)).toBe(0);
    expect(burning(0.375, 0.375, 1e5)).toBe(SHARE_MAX);
    const most = (mw) => { const t = fireTexture([[...ONE.slice(0, 6), mw]], LON0, LAT0, 0.125); return t.px.reduce((m, v, i) => (i % 2 ? Math.max(m, v) : m), 0); };
    expect(most(16)).toBe(Math.round(255 * (burning(0.375, 0.375, 16) / SHARE_MAX)));
    expect(most(1e5)).toBe(255);
  });
  it("takes the larger value where footprints overlap, clips at the edge and needs data", () => {
    const a = fireTexture([ONE], LON0, LAT0, 0.25), b = fireTexture([ONE, ONE], LON0, LAT0, 0.25);
    expect(b.px).toEqual(a.px);
    expect(fireTexture([[60, -100, 1, 1, 0, 1000, 9], [30, -140, 1, 1, 0, 1000, 9]], LON0, LAT0, 0.25).px.some((v) => v)).toBe(false);
    expect(fireTexture([], LON0, LAT0, 0.25)).toBeNull();
    expect(fireTexture(null, LON0, LAT0, 0.25)).toBeNull();
    expect(fireTexture([ONE], NaN, LAT0, 0.25)).toBeNull();
    expect(fireTexture([ONE], LON0, undefined, 0.25)).toBeNull();
  });
});

describe("fireScene", () => {
  it("says nothing when off, at another moment, without data or without fire", () => {
    for (const [s, o, state] of [[snap(), { enabled: false }, "off"], [snap(), { mode: "night" }, "moment"], [null, {}, "missing"], [{}, {}, "missing"], [snap([]), {}, "none"]]) {
      expect(fireScene(s, opts(o))).toEqual({ tex: null, count: 0, line: "", state });
    }
  });
  it("names the count, age, source and sensors", () => {
    const one = fireScene(snap(), opts({ mode: undefined }));
    expect(one.state).toBe("active");
    expect(one.line).toBe("fires: 1 satellite detection in 24 h, newest 40 min ago (NASA FIRMS VIIRS 375 m)");
    const two = fireScene(snap([ONE, MODIS], { fires: { asOf: iso(NOW), d: [ONE, MODIS], stale: true }, skewMs: undefined }), opts({ now: NOW + 30 * 60000 }));
    expect(two.line).toBe("fires: 2 satellite detections in 24 h, newest 1 h 10 min ago (NASA FIRMS VIIRS 375 m and MODIS 1 km) (stale)");
    expect(fireScene(snap([MODIS]), opts({ tier: 1 })).line).toContain("(NASA FIRMS MODIS 1 km)");
  });
  it("drops detections that pass 24 hours while the copy is held", () => {
    const d = [[...ONE.slice(0, 4), 1430, 375, 16]];
    expect(fireScene(snap(d), opts()).count).toBe(1);
    expect(fireScene(snap(d), opts({ now: NOW + 20 * 60000 })).state).toBe("none");
  });
  it("keeps a recorded fixture at its recorded moment and says so", () => {
    const s = snap([ONE], { status: "fixture", fires: { asOf: "2024-09-10T22:00:00.000Z", d: [ONE], stale: false } });
    for (const zone of [undefined, "America/Los_Angeles"]) {
      expect(fireScene(s, opts({ zone })).line).toBe("fires: 1 satellite detection in 24 h, newest 40 min before the end of Sep 10, 2024 (recorded) (NASA FIRMS VIIRS 375 m)");
    }
  });
  it("rebuilds the texture only when the detections or the cell size change", () => {
    const a = fireScene(snap(), opts());
    expect(fireScene(snap([[...ONE.slice(0, 4), 45, 375, 16]]), opts()).tex).toBe(a.tex);
    const low = fireScene(snap(), opts({ tier: 1 }));
    expect(low.tex).not.toBe(a.tex);
    expect(low.tex.w).toBeLessThan(a.tex.w);
  });
});
