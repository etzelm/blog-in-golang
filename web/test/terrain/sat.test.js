import { describe, expect, it } from "vitest";
import { validSat, satTexture, satBox, satLine, MAX_SAT_MS, MAX_SAT_CELLS } from "../../../blog/public/js/terrain/sat.js";
import { scene, validSnapshot, ago } from "../../../blog/public/js/terrain/wx.js";

const NOW = Date.parse("2026-12-28T05:05:00Z");
const MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
const enc = (a) => btoa(String.fromCharCode(...a));
const field = (o = {}) => ({ source: "goes-18", time: iso(NOW - 30 * MIN), rows: 2, cols: 3, north: 44.45, south: 43.7, west: -122.4, east: -120.95, cover: enc([0, 50, 100, 150, 200, 255]), mean: 0.5, used: true, baseM: 2555, baseSrc: "KBDN", stale: false, ...o });
const snap = (o = {}) => ({ v: 1, status: "live", now: iso(NOW), bend: { name: "Bend", station: "KBDN", time: iso(NOW - 4 * MIN), text: "Clear" }, clouds: { source: "forecast", cover: 0.8, baseM: 4700 }, ...o });
const at = (o) => scene(snap(o), { enabled: true, now: NOW });

describe("validSat", () => {
  it("keeps a good field", () => {
    expect(validSat(field(), NOW, false)).toMatchObject({ used: true, rows: 2, cols: 3, baseM: 2555, baseSrc: "KBDN", stale: false });
    expect(validSat(field({ baseM: null, baseSrc: 4, note: "n", stale: true }), NOW, false)).toMatchObject({ baseM: null, baseSrc: "", note: "n", stale: true });
    expect(validSat(field({ baseM: 1e9, baseSrc: "x".repeat(30), note: "x".repeat(300) }), NOW, false)).toMatchObject({ baseM: null, baseSrc: "" });
  });
  it("keeps an unused field without its grid", () => {
    const s = validSat({ source: "goes-18", time: iso(NOW), used: false, note: "why" }, NOW, false);
    expect(s).toEqual({ source: "goes-18", time: iso(NOW), used: false, stale: false, note: "why" });
  });
  it("drops what is wrong or old", () => {
    const bad = [null, [], field({ source: "x" }), field({ used: "yes" }), field({ time: 5 }), field({ time: "nope" }), field({ time: iso(NOW + 10 * MIN) }), field({ time: iso(NOW - MAX_SAT_MS - MIN) }),
      field({ rows: 1.5 }), field({ cols: "3" }), field({ rows: 0 }), field({ cols: 0 }), field({ rows: MAX_SAT_CELLS, cols: 2 }),
      field({ north: 91 }), field({ south: null }), field({ west: -181 }), field({ east: 181 }), field({ north: 43 }), field({ east: -123 }),
      field({ mean: 2 }), field({ cover: 7 }), field({ cover: "!!!!" }), field({ cover: enc([1, 2]) }), field({ cover: "A".repeat(40) })];
    for (const b of bad) expect(validSat(b, NOW, false), JSON.stringify(b)).toBeNull();
    // a fixture keeps its recorded age
    expect(validSat(field({ time: iso(NOW - MAX_SAT_MS - MIN) }), NOW, true)).not.toBeNull();
  });
});

describe("satTexture, satBox and satLine", () => {
  it("builds one texture per field, cover in red", () => {
    const s = validSat(field(), NOW, false);
    const t = satTexture(s);
    expect([t.w, t.h, t.px[4], t.px[7], t.px[20]]).toEqual([3, 2, 50, 255, 255]);
    expect(satTexture(s)).toBe(t);
  });
  it("places the box in grid km", () => {
    const [w, s, e, n] = satBox(field(), -121.3153, 44.0582);
    expect(n - s).toBeCloseTo(0.75 * 111.195, 1);
    expect(e - w).toBeCloseTo(1.45 * 111.195 * Math.cos((44.0582 * Math.PI) / 180), 1);
    expect(w).toBeLessThan(0);
    expect(satBox(field(), NaN, 0)).toBeNull();
    expect(satBox(field(), 0, undefined)).toBeNull();
  });
  it("says source, age and where the height is from", () => {
    const line = (o) => satLine(validSat(field(o), NOW, false), 30 * MIN, ago);
    expect(line()).toBe("clouds: GOES-18 infrared 30 min ago, base from KBDN");
    expect(line({ baseSrc: "estimate" })).toContain("height estimated from cloud temperature");
    expect(line({ baseM: null, stale: true })).toBe("clouds: GOES-18 infrared 30 min ago (stale), height unknown");
    expect(line({ mean: 0 })).toContain("none seen");
    expect(line({ used: false, note: "why" })).toBe("GOES-18 30 min ago, not used: why");
    expect(line({ used: false })).toBe("GOES-18 30 min ago, not used");
  });
});

describe("the scene with a satellite", () => {
  it("replaces the forecast sheet with the satellite's cover and height", () => {
    const s = at({ satellite: field() });
    expect(s).toMatchObject({ cover: 0.5, baseKm: 2.555, cloudSource: "satellite", floor: false });
    expect(s.sat.w).toBe(3);
    expect(s.lines.join(" ")).toContain("GOES-18 infrared 30 min ago, base from KBDN");
    expect(s.lines.join(" ")).not.toContain("forecast");
  });
  it("treats an estimated height as not measured", () => {
    expect(at({ satellite: field({ baseSrc: "estimate" }) }).floor).toBe(true);
    expect(at({ satellite: field({ baseM: null }) }).baseKm).toBeNull();
  });
  it("falls back to the forecast without a usable image", () => {
    for (const satellite of [undefined, field({ time: iso(NOW - 2 * 3600000) }), { source: "goes-18", time: iso(NOW), used: false }]) {
      const s = at({ satellite });
      expect(s).toMatchObject({ cover: 0.8, baseKm: 4.7, cloudSource: "forecast", floor: true, sat: null });
      expect(s.lines.join(" ")).toContain("cloud cover: forecast");
    }
    expect(at({ clouds: undefined })).toMatchObject({ floor: false, cover: 0 });
    expect(validSnapshot(snap({ satellite: field() }), NOW).satellite.used).toBe(true);
  });
});
