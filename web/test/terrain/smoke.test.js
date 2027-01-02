import { describe, expect, it } from "vitest";
import { tinted } from "../../../blog/public/js/terrain/sky.js";
import { validSmoke, smokeScene, smokeLight, smokeFog, smokeTint, WEIGHT, MAX_SMOKE_MS, SMOKE_AOD } from "../../../blog/public/js/terrain/smoke.js";

const NOW = Date.parse("2026-12-27T00:47:00Z");
const H = 3600000;
const iso = (ms) => new Date(ms).toISOString();
const raw = (o = {}) => ({ source: "hms", density: "medium", bend: "heavy", coverage: 0.5, time: iso(NOW - H), stale: false, credit: "x", ...o });

describe("validSmoke", () => {
  it("keeps a good field, cut to what the scene reads", () => {
    expect(validSmoke(raw(), NOW, false)).toEqual({ density: "medium", bend: "heavy", coverage: 0.5, time: iso(NOW - H), stale: false });
    expect(validSmoke(raw({ stale: true }), NOW, false).stale).toBe(true);
  });
  it("keeps 'none' without a time", () => {
    expect(validSmoke(raw({ density: "none", bend: "none", time: undefined }), NOW, false)).toEqual({ density: "none", bend: "none", coverage: 0.5, time: null, stale: false });
  });
  it("drops wrong shapes, values, old and future analyses", () => {
    for (const o of [{ source: "airnow" }, { density: "thick" }, { bend: 3 }, { coverage: 2 }, { coverage: -0.1 }, { coverage: "0.5" }, { time: "x" }, { time: "2026-12-27T00:00:00.000000000000000000000Z" }, { time: "1999-12-31T00:00:00Z" }, { time: 5 }, { time: iso(NOW + 6 * 60000) }, { time: iso(NOW - MAX_SMOKE_MS - 1) }]) {
      expect(validSmoke(raw(o), NOW, false), JSON.stringify(o)).toBeNull();
    }
    expect(validSmoke(null, NOW, false)).toBeNull();
    expect(validSmoke([], NOW, false)).toBeNull();
    // recorded fixtures keep their age
    expect(validSmoke(raw({ time: iso(NOW - 13 * H) }), NOW, true)).not.toBeNull();
  });
});

describe("smokeScene", () => {
  const on = { enabled: true, mode: "now", zone: "America/Los_Angeles" };
  it("is clear when off, at another moment, without data or without smoke", () => {
    expect(smokeScene({ smoke: validSmoke(raw(), NOW) }, { enabled: false })).toEqual({ k: 0, line: "", state: "off" });
    expect(smokeScene({ smoke: validSmoke(raw(), NOW) }, { enabled: true, mode: "dusk" }).state).toBe("moment");
    expect(smokeScene(null, on)).toEqual({ k: 0, line: "", state: "missing" });
    expect(smokeScene({ smoke: validSmoke(raw({ density: "none" }), NOW) }, on)).toEqual({ k: 0, line: "", state: "none" });
  });
  it("scales the haze by density and coverage and names smoke aloft in the readout", () => {
    const a = smokeScene({ smoke: validSmoke(raw(), NOW) }, on);
    expect(a.state).toBe("medium");
    expect(a.k).toBeCloseTo(WEIGHT.medium * 0.75, 9);
    expect(a.line).toBe("smoke aloft: medium (NOAA HMS, 3:47 PM)");
    expect(smokeScene({ smoke: validSmoke(raw({ density: "heavy", coverage: 1 }), NOW) }, { enabled: true }).k).toBeCloseTo(0.9, 9);
    expect(smokeScene({ smoke: validSmoke(raw({ stale: true }), NOW) }, on).line).toMatch(/\(stale\)$/);
    expect(WEIGHT).toEqual({ none: 0, light: 0.3, medium: 0.6, heavy: 0.9 });
  });
});

describe("smokeLight and smokeFog", () => {
  const L = { zenith: [0.2, 0.4, 0.8], horizon: [0.6, 0.7, 0.9], fog: [0.6, 0.7, 0.85], sun: [1, 1, 1], sunK: 1, stars: 1, amb: [0.3, 0.3, 0.3] };
  it("changes nothing without smoke", () => {
    expect(smokeLight(L, 0)).toBe(L);
    expect(smokeFog([12, 0.014], 0)).toEqual([12, 0.014]);
  });
  it("dulls and warms the sky, weakens and reddens the sun, hides stars, keeps brightness", () => {
    const S = smokeLight(L, 0.9);
    // warmer: red over blue grows
    expect(S.horizon[0] / S.horizon[2]).toBeGreaterThan(L.horizon[0] / L.horizon[2]);
    const lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    // darker, never brighter
    expect(lum(S.horizon)).toBeLessThan(lum(L.horizon));
    expect(S.sun[2]).toBeLessThan(S.sun[0]);
    expect(S.sun[0]).toBeCloseTo(1 - 0.35 * 0.9, 9);
    expect(S.sunK).toBeCloseTo(0.55, 9);
    expect(S.stars).toBeCloseTo(0.28, 9);
    expect(S.amb).toBe(L.amb);
  });
  it("shows an orange sun, not a white hole", () => {
    const day = { ...L, atm: { disc: [3, 3, 2.8], sunDir: [0, 0, 1] } };
    const on = (S) => S.atm.disc.map((x, i) => Math.min(1, S.horizon[i] + x * S.sunK));
    expect(on(day)).toEqual([1, 1, 1]);
    const [r, g, b] = on(smokeLight(day, 1));
    expect(r).toBeCloseTo(1, 1);
    expect(g).toBeLessThan(0.6);
    expect(b).toBeLessThan(0.3);
    expect(smokeLight(day, 1).atm.sunDir).toBe(day.atm.sunDir);
    // and the picture gets it (sky.js puts the tints of the sky around it)
    const full = { ...day, atm: { ...day.atm, sunK: 1 }, fogDir: Array(9).fill(0) };
    expect(tinted(full, (x) => smokeLight(x, 1)).atm.disc).toEqual(smokeLight(day, 1).atm.disc);
  });
  it("reddens a low sun more than a high one: its light crosses more smoke", () => {
    const at = (alt) => ({ ...L, atm: { disc: [3, 3, 2.8], sunDir: [Math.cos((alt * Math.PI) / 180), Math.sin((alt * Math.PI) / 180), 0] } });
    const g = (alt, k) => { const S = smokeLight(at(alt), k); return Math.min(1, S.horizon[1] + S.atm.disc[1] * S.sunK); };
    // medium smoke over all the map (0.6): orange at 17 degrees, as orange as the thickest smoke
    expect(g(17, 0.6)).toBeCloseTo(0.45, 6);
    // light smoke (0.3) with the sun 60 degrees up: still nearly white
    expect(g(60, 0.3)).toBe(1);
    const blue = (alt) => smokeLight(at(alt), 0.3).atm.disc[2];
    expect(blue(60)).toBeGreaterThan(2 * blue(17));
  });

  it("turns the sky around a low sun orange in smoke, not pale cream", () => {
    const sin = (deg) => Math.sin((deg * Math.PI) / 180);
    // medium smoke over the whole box (0.6) is an optical depth near 0.9
    expect(SMOKE_AOD * 0.6).toBeCloseTo(0.9, 9);
    // Sep 10 2024, 6 PM, sun 17 degrees up: the slant path takes blue and much green
    const [r, g, b] = smokeTint(0.6, sin(17));
    expect(r).toBe(1);
    expect(g).toBeGreaterThan(0.55);
    expect(g).toBeLessThan(0.7);
    expect(b).toBeLessThan(0.25);
    // a high sun under light smoke keeps a nearly white glow, and none is brighter than clean air
    const high = smokeTint(0.3, sin(60));
    expect(high[1]).toBeGreaterThan(0.9);
    expect(high[2]).toBeGreaterThan(0.75);
    expect(smokeTint(0.01, 1)).toEqual([1, 1, 1]);
    // a sun on the horizon counts as 0.1 up, not as an endless path
    expect(smokeTint(0.6, 0)).toEqual(smokeTint(0.6, 0.1));
  });

  it("hands the tint to the sky pass, also when the sun is nearly gone", () => {
    const low = { ...L, sunK: 0.04, atm: { disc: [3, 3, 2.8], sunDir: [0.96, 0.29, 0] } };
    const S = smokeLight(low, 0.6);
    expect(S.atm.smokeTint).toEqual(smokeTint(0.6, 0.29));
    // the disc is left as it was once too little sun comes through
    expect(S.atm.disc).toBe(low.atm.disc);
    expect(smokeLight(L, 0.6).atm).toBeUndefined();
  });

  it("brings the haze nearer and thicker", () => {
    const [a, b] = smokeFog([12, 0.014], 0.5);
    expect(a).toBeCloseTo(12 * (1 - 0.45 * 0.5), 9);
    expect(b).toBeCloseTo(0.014 * (1 + 1.6 * 0.5), 9);
  });
});
