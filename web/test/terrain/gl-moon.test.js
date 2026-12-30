import { describe, expect, it } from "vitest";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { resolve, resolveSky } from "../../../blog/public/js/terrain/light.js";
import { discRad, pixelRad, moonLight } from "../../../blog/public/js/terrain/moon.js";
import { mockGL, called } from "./mockgl.js";

const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 0, 0], exag: 1.5, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, ...o });
const sky = (sunAlt, moonAlt, frac, dayK) => ({ sun: { alt: sunAlt, az: 300 }, moon: { alt: moonAlt, az: 120, frac, waxing: false }, dayK, state: "night" });
const u = (gl, fn, name) => called(gl, fn).filter((c) => c[1].name === name).map((c) => (c[2] instanceof Float32Array || Array.isArray(c[2]) ? Array.from(c[2]) : c.length > 3 ? c.slice(2) : c[2]));

describe("the sky pass and the moon", () => {
  it("draws the moon disc at its true size from the frame's field of view", () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    const s = sky(-30, 40, 0.8, 0);
    const L = { ...resolveSky(s), ...moonLight(s, 0, 0) };
    r.draw(frame({ fovY: 0.5 }), L);
    expect(u(gl, "uniform3fv", "uMoon")).toEqual([L.moonDir]);
    expect(u(gl, "uniform3fv", "uMoonSun")).toEqual([L.moonSun]);
    expect(u(gl, "uniform3fv", "uMoonCol")).toEqual([L.moonCol]);
    expect(u(gl, "uniform1f", "uMoonHalo")).toEqual([L.moonHalo]);
    expect(u(gl, "uniform2f", "uMoonR")).toEqual([[discRad(0.5, 800), pixelRad(0.5, 800)]]);
    // at night with the moon up the sun's lobe is off: the moon is not drawn twice
    expect(L.sunK).toBeGreaterThan(0);
    expect(u(gl, "uniform1f", "uSunK")).toEqual([0]);
  });

  it("draws no moon for a theme sky, and the sun's lobe as before by day", () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    r.draw(frame(), resolve(0));
    expect(u(gl, "uniform3fv", "uMoonCol")).toEqual([[0, 0, 0]]);
    expect(u(gl, "uniform1f", "uMoonHalo")).toEqual([0]);
    expect(u(gl, "uniform2f", "uMoonR")).toEqual([[discRad(1, 800), pixelRad(1, 800)]]);
    expect(u(gl, "uniform1f", "uSunK")).toEqual([0]);
    gl.calls.length = 0;
    r.draw(frame(), resolve(1));
    expect(u(gl, "uniform1f", "uSunK")).toEqual([1]);
    // a light without a share (older callers) keeps the whole lobe
    gl.calls.length = 0;
    const { sunShare, ...bare } = resolve(0);
    expect(sunShare).toBe(0);
    r.draw(frame(), bare);
    expect(u(gl, "uniform1f", "uSunK")).toEqual([bare.sunK]);
  });
});

describe("sunShare", () => {
  it("is the sun's part of the lobe: all by day, none at night", () => {
    expect(resolve(1).sunShare).toBe(1);
    expect(resolve(0.25).sunShare).toBe(0.25);
    expect(resolveSky(sky(30, 40, 1, 1)).sunShare).toBe(1);
    expect(resolveSky(sky(-30, 40, 1, 0)).sunShare).toBe(0);
    // moon down at night: nothing lights the lobe
    expect(resolveSky(sky(-30, -10, 1, 0)).sunShare).toBe(0);
    // twilight with the moon up: the sun's share only
    const t = resolveSky(sky(-3, 40, 1, 0.5));
    expect(t.sunShare).toBeGreaterThan(0);
    expect(t.sunShare).toBeLessThan(1);
  });

  it("leaves the moonlight on the terrain as it was", () => {
    const L = resolveSky(sky(-30, 40, 1, 0));
    // develop: sunK = preset night 0.35 x moonK (0.3 + 0.7 frac) x smooth(-2, 10, alt)
    expect(L.sunK).toBeCloseTo(0.35, 9);
  });
});
