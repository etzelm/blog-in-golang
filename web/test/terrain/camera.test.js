import { describe, expect, it } from "vitest";
import { clamp01, smooth, easeOut, frame } from "../../../blog/public/js/terrain/camera.js";

describe("camera helpers", () => {
  it("clamp01", () => {
    expect([clamp01(-1), clamp01(0.4), clamp01(2)]).toEqual([0, 0.4, 1]);
  });
  it("smooth", () => {
    expect(smooth(0, 1, -1)).toBe(0);
    expect(smooth(0, 1, 0.5)).toBe(0.5);
    expect(smooth(0.2, 0.4, 9)).toBe(1);
  });
  it("easeOut", () => {
    expect(easeOut(0)).toBe(0);
    expect(easeOut(1)).toBe(1);
    expect(easeOut(2)).toBe(1);
    expect(easeOut(0.5)).toBeCloseTo(0.875);
  });
});

describe("frame", () => {
  const sc = { eye: [0, 0, 1], aim: [10, 0], base: 1, exag: 2, eyeAbove: 0.5 };
  const size = { w: 1000, h: 500 };

  it("is deterministic", () => {
    const a = frame(sc, size, { s: 0.3, time: 12, px: 0.5, py: -0.2 });
    expect(frame(sc, size, { s: 0.3, time: 12, px: 0.5, py: -0.2 })).toEqual(a);
    expect(frame(sc, size)).toEqual(frame(sc, size, {}));
  });

  it("derives the field of view and the horizon shift", () => {
    const f = frame(sc, size, { hfov: 38, horizon: 0.42 });
    expect(f.aspect).toBe(2);
    expect(f.fovY).toBeCloseTo(2 * Math.atan(Math.tan((38 * Math.PI) / 360) / 2));
    expect(f.shiftY).toBeCloseTo(0.42 - 0.5);
    expect(f.exag).toBe(2);
    expect(f.fade).toBe(1);
    expect(f.flat).toBe(1);
    expect(f.eye[1]).toBeCloseTo(0.5 + (1 - 1) * 2);
    expect(f.target[0]).toBe(10);
    expect(f.target[1]).toBeCloseTo(f.eye[1]);
    expect(f.target[2]).toBeCloseTo(0);
  });

  it("guards a zero-height viewport", () => {
    expect(frame(sc, { w: 100, h: 0 }).aspect).toBe(100);
  });

  it("flattens the terrain at s = 1", () => {
    const f = frame(sc, size, { s: 1 });
    expect(f.flat).toBe(0);
    expect(f.exag).toBe(0);
    expect(f.shiftY).toBeCloseTo(-0.5);
    expect(f.eye[1]).toBeCloseTo(0.5 * 1.8 * 0.15);
    // flew 45% of the way toward the aim
    expect(f.eye[0]).toBeCloseTo(4.5);
  });

  it("rises with the load progress", () => {
    const f = frame(sc, size, { load: 0 });
    expect(f.exag).toBe(0);
    expect(f.fade).toBe(0);
  });

  it("swings the eye sideways with the pointer", () => {
    const a = frame(sc, size, { px: 0 });
    const b = frame(sc, size, { px: 1 });
    expect(b.eye[0]).toBeCloseTo(a.eye[0]);
    // aim is due east, so sideways is north/south: z = -north
    expect(b.eye[2] - a.eye[2]).toBeCloseTo(-0.02 * 10);
  });

  it("tilts the target with the vertical pointer", () => {
    const a = frame(sc, size, { py: 0 });
    const b = frame(sc, size, { py: 1 });
    expect(b.target[1] - a.target[1]).toBeCloseTo(0.04);
  });

  it("drifts with time", () => {
    const a = frame(sc, size, { time: 0 });
    const b = frame(sc, size, { time: 31.4159 });
    expect(b.eye[2]).not.toBeCloseTo(a.eye[2]);
  });
});
