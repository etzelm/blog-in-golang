import { describe, it, expect } from "vitest";
import { resolveSky, resolve, PRESETS, dirFrom } from "../../../blog/public/js/terrain/light.js";
import { animPlan, bendDay0, sceneMs, readout, starRotation, effects, angle, WIND, TIME_MODES, FPS, FPS_PHONE, IDLE_MS, SLOW_MS } from "../../../blog/public/js/terrain/anim.js";
import { skyState, sunTimes, BEND } from "../../../blog/public/js/terrain/astro.js";

const utc = (s) => Date.parse(s + "Z");
const sky = (sunAlt, sunAz, moonAlt, moonAz, frac, dayK, state = "day") => ({ sun: { alt: sunAlt, az: sunAz }, moon: { alt: moonAlt, az: moonAz, frac, waxing: true }, dayK, state });
const close3 = (a, b, d = 6) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], d));

describe("resolveSky", () => {
  it("lights the day from the real sun and uses the day shadow channel", () => {
    const L = resolveSky(sky(30, 180, -10, 0, 0.5, 1));
    close3(L.dir, dirFrom(180, 30));
    expect(L.shadowW).toEqual([0, 1, 0]);
    expect(L.sun).toEqual(PRESETS.day.sun);
    expect(L.bake[1]).toEqual(dirFrom(180, 30));
    expect(L.bake[2]).toEqual(dirFrom(PRESETS.dusk.az, PRESETS.dusk.alt));
    expect(L.zenith).toEqual(PRESETS.day.zenith);
  });

  it("keeps the shadow sun a little above the horizon at sunrise and warms the colours", () => {
    const L = resolveSky(sky(0.5, 120, -10, 0, 0.5, 0.6, "golden"));
    expect(L.bake[1]).toEqual(dirFrom(120, 2));
    expect(L.horizon[0]).toBeGreaterThan(resolve(0.6).horizon[0]);
  });

  it("lights the night from the moon, scaled by its phase", () => {
    const full = resolveSky(sky(-40, 0, 40, 160, 1, 0, "night"));
    const thin = resolveSky(sky(-40, 0, 40, 160, 0.05, 0, "night"));
    close3(full.dir, dirFrom(160, 40));
    expect(full.shadowW).toEqual([1, 0, 0]);
    expect(full.sun[0]).toBeGreaterThan(thin.sun[0]);
    expect(full.sunK).toBeGreaterThan(thin.sunK);
    expect(resolveSky(sky(-40, 0, 3, 160, 1, 0, "night")).bake[0]).toEqual(dirFrom(160, 8));
  });

  it("falls back to the preset night light when the moon is down", () => {
    const L = resolveSky(sky(-40, 0, -5, 160, 1, 0, "night"));
    close3(L.dir, dirFrom(PRESETS.night.az, PRESETS.night.alt));
    expect(L.sunK).toBe(0);
    L.sun.forEach((c, i) => expect(c).toBeCloseTo(PRESETS.night.sun[i] * 0.35));
  });

  it("blends toward the dusk preset for the dusk section, by day only", () => {
    const day = resolveSky(sky(30, 180, -10, 0, 0.5, 1), 1, 0.3);
    expect(day.shadowW).toEqual([0, 0, 1]);
    close3(day.dir, dirFrom(PRESETS.dusk.az, PRESETS.dusk.alt));
    expect(day.glow).toBe(0.3);
    const night = resolveSky(sky(-40, 0, 40, 160, 1, 0, "night"), 1);
    expect(night.shadowW).toEqual([1, 0, 0]);
  });
});

describe("animation plan", () => {
  const base = { enabled: true, paused: false, hidden: false, reducedMotion: false, saveData: false, weak: false, focused: true, idleMs: 0, coarse: false };
  it("runs at the capped rate while focused and in use", () => {
    expect(animPlan(base)).toEqual({ mode: "run", every: 1000 / FPS });
    expect(animPlan({ ...base, coarse: true })).toEqual({ mode: "run", every: 1000 / FPS_PHONE });
    expect([FPS, FPS_PHONE]).toEqual([30, 20]);
  });
  it("drops to a slow tick without focus or after a while without input", () => {
    expect(animPlan({ ...base, focused: false })).toEqual({ mode: "slow", every: SLOW_MS });
    expect(animPlan({ ...base, idleMs: IDLE_MS + 1 })).toEqual({ mode: "slow", every: SLOW_MS });
    expect(animPlan({ ...base, idleMs: IDLE_MS }).mode).toBe("run");
    expect([IDLE_MS, SLOW_MS]).toEqual([20000, 3000]);
  });
  it("stops when off, paused, hidden, with reduced motion, Save-Data or on a weak device", () => {
    for (const k of ["paused", "hidden", "reducedMotion", "saveData", "weak"]) expect(animPlan({ ...base, [k]: true })).toEqual({ mode: "stop", every: 0 });
    expect(animPlan({ ...base, enabled: false }).mode).toBe("stop");
  });
});

describe("scene time", () => {
  it("finds the calendar date in Bend", () => {
    expect(bendDay0(utc("2026-12-27T06:00:00"))).toBe(utc("2026-12-26T00:00:00"));
    expect(bendDay0(utc("2026-12-27T09:00:00"))).toBe(utc("2026-12-27T00:00:00"));
    // daylight saving time: UTC-7
    expect(bendDay0(utc("2026-07-01T06:30:00"))).toBe(utc("2026-06-30T00:00:00"));
    expect(bendDay0(utc("2026-07-01T07:30:00"))).toBe(utc("2026-07-01T00:00:00"));
  });

  it("maps the time control to moments on the same Bend day", () => {
    const now = utc("2026-12-26T22:14:00");
    const t = sunTimes(utc("2026-12-26T00:00:00"), BEND.lat, BEND.lon);
    expect(TIME_MODES).toEqual(["now", "day", "golden", "night"]);
    expect(sceneMs("now", now)).toBe(now);
    expect(sceneMs("day", now)).toBe(t.noon);
    expect(sceneMs("golden", now)).toBe(t.set - 20 * 60000);
    expect(sceneMs("night", now)).toBe(t.noon + 10 * 3600000);
    expect(skyState(sceneMs("day", now)).state).toBe("day");
    expect(skyState(sceneMs("golden", now)).state).toBe("golden");
    expect(skyState(sceneMs("night", now)).state).toBe("night");
  });

  it("writes the readout from the computation", () => {
    const at = (s) => readout(utc(s), skyState(utc(s)));
    expect(at("2026-12-26T22:14:00")).toBe("Bend 2:14 PM, sun 17° above the horizon");
    expect(at("2026-12-27T00:50:00")).toBe("Bend 4:50 PM, sun 3° below the horizon");
    expect(at("2026-12-27T06:00:00")).toMatch(/^Bend 10:00 PM, sun \d+° below the horizon, moon \d+% lit$/);
    // night with the moon down: no moon clause
    expect(readout(utc("2026-12-27T06:00:00"), sky(-50, 0, -5, 0, 0.5, 0, "night"))).toBe("Bend 10:00 PM, sun 50° below the horizon");
  });
});

describe("stars and effects", () => {
  it("turns the stars about the celestial pole of Bend", () => {
    const R = starRotation(utc("2026-12-26T06:00:00"));
    const mul = (v) => [0, 1, 2].map((r) => R[r] * v[0] + R[3 + r] * v[1] + R[6 + r] * v[2]);
    const la = (BEND.lat * Math.PI) / 180;
    const pole = [0, Math.sin(la), -Math.cos(la)];
    close3(mul(pole), pole, 5);
    // orthonormal: lengths kept
    const v = mul([1, 0, 0]);
    expect(Math.hypot(...v)).toBeCloseTo(1, 6);
    // the east point lies on the celestial equator: one sidereal hour
    // (3590.17 s) later it has turned 15 degrees about the pole
    const R2 = starRotation(utc("2026-12-26T06:00:00") + 3590170);
    const v2 = [R2[0], R2[1], R2[2]];
    expect(angle(v, v2)).toBeCloseTo(15, 1);
  });

  it("scales the effects with the light", () => {
    expect(effects(sky(30, 180, 0, 0, 0, 1))).toEqual({ cloud: 0.9, valley: 0 });
    expect(effects(sky(-30, 0, 0, 0, 0, 0))).toEqual({ cloud: 0.15, valley: 0.55 });
    const dawn = effects(sky(8, 120, 0, 0, 0, 0.9));
    expect(dawn.valley).toBeGreaterThan(0.1);
    expect(dawn.valley).toBeLessThan(0.55);
    expect(WIND).toEqual([0.035, 0.012]);
  });

  it("measures the angle between directions", () => {
    expect(angle([1, 0, 0], [0, 1, 0])).toBeCloseTo(90);
    expect(angle([1, 0, 0], [1, 0, 0])).toBe(0);
    expect(angle([1, 0, 0], [-1, 0, 0])).toBeCloseTo(180);
  });
});
