import { describe, expect, it } from "vitest";
import { auroraScene, auroraLight, auroraState, seenShare, elevation, validAurora, GREEN_KM, RED_KM, MAG_NORTH_DEG, MAX_AURORA_MS } from "../../../blog/public/js/terrain/aurora.js";
import { BEND, skyState } from "../../../blog/public/js/terrain/astro.js";
import { source } from "../../../blog/public/js/terrain/shaders.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { mockGL, called } from "./mockgl.js";

const NOW = Date.parse("2024-05-11T06:00:00Z");
const raw = (o = {}) => ({ source: "swpc", kp: 8.33, visible: true, probability: 67, edgeLat: 48, time: "2024-05-11T06:30:00Z", stale: false, credit: "x", ...o });
const scene = (o, opts = {}) => auroraScene({ aurora: validAurora(raw(o), NOW, false) }, { enabled: true, mode: "now", ...opts });
const sky = (sunAlt, moonAlt = -10, frac = 0) => ({ sun: { alt: sunAlt }, moon: { alt: moonAlt, frac } });
const DARK = sky(-30);

describe("validAurora", () => {
  it("keeps a visible forecast and a quiet answer", () => {
    expect(validAurora(raw(), NOW, false)).toEqual({ kp: 8.33, visible: true, stale: false, probability: 67, edgeLat: 48, time: "2024-05-11T06:30:00.000Z" });
    expect(validAurora({ source: "swpc", kp: 2, visible: false, stale: true }, NOW, false)).toEqual({ kp: 2, visible: false, stale: true });
  });

  it("drops broken, old and future data", () => {
    for (const bad of [null, [], "x", raw({ source: "x" }), raw({ kp: 10 }), raw({ kp: "8" }), raw({ visible: "yes" }), raw({ probability: 0 }), raw({ probability: 101 }), raw({ edgeLat: 30 }), raw({ edgeLat: 60 }), raw({ time: 5 }), raw({ time: "x".repeat(50) }), raw({ time: "nope" }), raw({ time: "1999-01-01T00:00:00Z" }), raw({ time: "2101-01-01T00:00:00Z" })]) {
      expect(validAurora(bad, NOW, false)).toBeNull();
    }
    expect(validAurora(raw(), NOW + MAX_AURORA_MS + 3600000, false)).toBeNull();
    expect(validAurora(raw(), NOW - MAX_AURORA_MS - 3600000, false)).toBeNull();
    // recorded test data keeps its own time
    expect(validAurora(raw(), NOW + 1e10, true)).not.toBeNull();
  });

  it("lets only a recorded storm reach past Bend", () => {
    expect(validAurora(raw({ edgeLat: 43.9 }), NOW, false)).toBeNull();
    expect(validAurora(raw({ edgeLat: 42.3 }), NOW, true)).toMatchObject({ edgeLat: 42.3 });
    expect(validAurora(raw({ edgeLat: 35.9 }), NOW, true)).toBeNull();
  });
});

describe("the glow", () => {
  // flat earth check: close by, the angle is atan(h / d); far away the curve lowers it
  it("puts the bands where the geometry says", () => {
    expect(elevation(100, 100)).toBeCloseTo(44.33, 1);
    expect(elevation(GREEN_KM, 1000)).toBeCloseTo(2.27, 1);
    expect(elevation(RED_KM, 1000)).toBeCloseTo(9.5, 0);
    expect(elevation(GREEN_KM, 0)).toBe(90);
  });

  it("is brighter with probability and higher as the oval comes nearer, but stays low", () => {
    expect(scene({ probability: 10 }).k).toBeCloseTo(0.25, 9);
    expect(scene({ probability: 35 }).k).toBeCloseTo(0.625, 9);
    expect(scene({ probability: 90 }).k).toBe(1);
    const far = scene({ edgeLat: 53 }), near = scene({ edgeLat: 48 }), over = scene({ edgeLat: 44 });
    expect(far.green).toBeLessThan(near.green);
    expect(far.red).toBeGreaterThan(far.green);
    expect(over.green).toBe(7);
    expect(over.red).toBe(14);
    expect(BEND.lat).toBeCloseTo(44.06, 2);
  });

  it("stands overhead only when the oval passed over Bend, by as far as it reached south", () => {
    const storm = (edgeLat) => auroraScene({ aurora: validAurora(raw({ edgeLat }), NOW, true) }, { enabled: true });
    expect([storm(53).reach, storm(44).reach]).toEqual([0, 0]);
    expect(storm(43).reach).toBeCloseTo((BEND.lat - 43) * 111.2, 6);
    expect(storm(42.3).reach).toBeGreaterThan(storm(43.7).reach);
  });

  it("says what it is, with Kp, probability, source and time", () => {
    expect(scene().line).toBe("northern lights possible low in the north on a dark clear night: Kp 8.3, 67% (NOAA SWPC, 11:30 PM)");
    expect(scene({ stale: true }, { zone: "UTC" }).line).toMatch(/6:30 AM\) \(stale\)$/);
  });

  it("shows nothing when off, at another moment, without data or below the rule", () => {
    for (const [s, state] of [
      [auroraScene({}, { enabled: false }), "off"],
      [auroraScene(null, { enabled: true, mode: "night" }), "moment"],
      [auroraScene(null, { enabled: true }), "missing"],
      [auroraScene({}, { enabled: true }), "missing"],
      [scene({ visible: false }), "none"],
    ]) {
      expect(s).toEqual({ k: 0, green: 0, red: 0, reach: 0, line: "", state });
      expect(auroraState(s, auroraLight(s, DARK, 0, 0, 2), 2)).toBe(state);
    }
  });
});

describe("washed out", () => {
  it("by daylight and twilight", () => {
    expect(seenShare(sky(20), 0, 0)).toBe(0);
    expect(seenShare(sky(-8), 0, 0)).toBe(0);
    expect(seenShare(sky(-11), 0, 0)).toBeGreaterThan(0);
    expect(seenShare(sky(-14), 0, 0)).toBe(1);
  });

  it("by a bright high moon, cloud and smoke", () => {
    expect(seenShare(sky(-30, 40, 1), 0, 0)).toBeCloseTo(0.3, 9);
    expect(seenShare(sky(-30, -5, 1), 0, 0)).toBe(1);
    expect(seenShare(DARK, 0.5, 0)).toBeCloseTo(0.5, 9);
    expect(seenShare(DARK, 1, 0)).toBe(0);
    expect(seenShare(DARK, undefined, 1)).toBeCloseTo(0.2, 9);
  });

  it("on the storm night over Bend the sky is dark enough", () => {
    expect(seenShare(skyState(NOW), 0, 0)).toBeGreaterThan(0.8);
  });

  it("publishes why and draws nothing on the lowest tier", () => {
    const s = scene();
    const lit = auroraLight(s, DARK, 0, 0, 2);
    expect(lit[0]).toBe(1);
    expect(lit[2]).toBeGreaterThan(lit[1]);
    expect(auroraState(s, lit, 2)).toBe("visible");
    expect(auroraLight(s, DARK, 1, 0, 3)).toEqual([0, 0, 0]);
    expect(auroraState(s, [0, 0, 0], 3)).toBe("washed");
    expect(auroraLight(s, DARK, 0, 0, 1)).toEqual([0, 0, 0]);
    expect(auroraState(s, [0, 0, 0], 1)).toBe("low-tier");
    expect(auroraLight(null, DARK, 0, 0, 2)).toEqual([0, 0, 0]);
  });
});

describe("the sky pass", () => {
  const frame = { inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 0, 0], exag: 1.5, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0 };
  const sent = (gl) => called(gl, "uniform3fv").filter((c) => c[1].name === "uAurora").map((c) => Array.from(c[2]));

  it("adds its own term, around geomagnetic north, and sends nothing to draw by default", () => {
    const fs = source("sky", true).fs;
    expect(fs).toContain("col += aurora(dir);");
    expect(fs).toContain(((MAG_NORTH_DEG * Math.PI) / 180).toFixed(4));
    const gl = mockGL();
    const r = createRenderer(gl);
    r.draw(frame, resolve(0));
    r.draw(frame, { ...resolve(0), aurora: [0.5, 0.1, 0.3] });
    expect(sent(gl)).toEqual([[0, 0, 0], [0.5, 0.1, 0.3].map(Math.fround)].map((a) => a.map((v) => expect.closeTo(v, 5))));
  });

  it("goes overhead with the reach of a recorded storm, and stays an arc without one", () => {
    expect(source("sky", true).fs).toMatch(/if \(uAuroraKm > 0\.0\) return overhead\(/);
    const gl = mockGL();
    const r = createRenderer(gl);
    r.draw(frame, { ...resolve(0), aurora: [0.5, 0.1, 0.3] });
    r.draw(frame, { ...resolve(0), aurora: [0.5, 0.1, 0.3], auroraKm: 195 });
    expect(called(gl, "uniform1f").filter((c) => c[1].name === "uAuroraKm").map((c) => c[2])).toEqual([0, 195]);
  });
});
