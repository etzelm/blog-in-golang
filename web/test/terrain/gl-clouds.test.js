import { beforeEach, describe, expect, it } from "vitest";
import * as cloudgl from "../../../blog/public/js/terrain/cloudgl.js";
import { decodeClouds, overLand, under } from "../../../blog/public/js/terrain/clouds.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { meshOf } from "../../../blog/public/js/terrain/mesh.js";
import { resolveSky, dirFrom, PRESETS } from "../../../blog/public/js/terrain/light.js";
import { createAtmosphere } from "../../../blog/public/js/terrain/sky.js";
import { skyState } from "../../../blog/public/js/terrain/astro.js";
import { mockGL, called } from "./mockgl.js";
import { trn } from "./data.js";
import { gridBody, layer } from "./cloudgrid.js";

const T = Date.parse("2026-12-28T22:46:00Z");
const lightAt = (ms) => {
  const sky = skyState(ms);
  return createAtmosphere()(resolveSky(sky, 0, 0), sky.sun, 0, dirFrom(PRESETS.dusk.az, PRESETS.dusk.alt), false, undefined);
};
const L = lightAt(T);
const low = decodeClouds(gridBody({ low: [3, 4.5, 30] }));
const both = decodeClouds(gridBody({ up: [8, 10, 1], low: [3, 4.5, 30], time: "2026-12-28T22:51:00Z", head: { lower: layer({ wind: [40, 0] }) } }));
const frame = (C, o = {}) => ({ inv: new Float32Array(16).fill(0.1), mvp: new Float32Array(16).fill(0.1), eye: [0, 3, 0], exag: 1.25, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, clouds: { ms: T, tier: 3, moving: false, under: overLand(low), clear: 0, ...C }, ...o });

let gl, r;
beforeEach(() => {
  gl = mockGL();
  r = createRenderer(gl);
  const t = decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
  r.setGrid("wide", t, meshOf(t), 1.25);
  r.addVolumes(cloudgl);
  r.addVolumes(cloudgl);
  gl.calls.length = 0;
});
const lit = (d = low) => under(L, overLand(d, 1));
// the last value a uniform was given
const last = (name) => called(gl, "uniform1f").concat(called(gl, "uniform4f")).filter((c) => c[1] && c[1].name === name).map((c) => c.slice(2)).at(-1);
// passes of the march since the calls were cleared: each sets uPass
const passes = () => called(gl, "uniform1f").filter((c) => c[1] && c[1].name === "uPass").length;
const slices = () => called(gl, "framebufferTextureLayer").length;
const draw = (C, o, l = lit()) => {
  gl.calls.length = 0;
  r.draw(frame(C, o), l);
};

describe("clouds as volumes", () => {
  it("draws nothing of its own without a grid, and shades the ground with one", () => {
    draw();
    expect(passes()).toBe(0);
    expect(last("uShadeOn")).toEqual([0]);
    r.setVolumes(low);
    draw();
    expect(passes()).toBe(1);
    expect(last("uShadeOn")).toEqual([1]);
    r.setVolumes(null);
    draw();
    expect(last("uShadeOn")).toEqual([0]);
  });
  it("makes noise and light once, and a still picture better pass by pass until it is good", () => {
    r.setVolumes(low);
    draw();
    // 64 slices of noise, 16 of light
    expect(slices()).toBe(80);
    let n = passes();
    for (let i = 0; i < 12; i++) {
      draw();
      n += passes();
      expect(slices()).toBe(0);
    }
    expect(n).toBe(cloudgl.PASSES);
  });
  it("gives the streets the open sun and the clouds' shadow, and without clouds the mean", () => {
    r.setRoads(new Float32Array(28));
    const sun = () => called(gl, "uniform3fv").filter((c) => c[1] && c[1].name === "uSun").map((c) => c[2]);
    const l = { ...lit(), sun: [0.1, 0.1, 0.1], sunOpen: [1, 1, 1] };
    draw({}, { roads: true }, l);
    expect(sun()).toContain(l.sun);
    r.setVolumes(low);
    draw({}, { roads: true }, l);
    // the land and the streets
    expect(sun().filter((v) => v === l.sunOpen).length).toBeGreaterThanOrEqual(2);
    draw({}, { roads: true }, { ...l, sunOpen: undefined });
    expect(sun().filter((v) => v === l.sun).length).toBeGreaterThanOrEqual(2);
  });
  it("lights the undersides over the towns at night", () => {
    r.setVolumes(low);
    const lamps = () => called(gl, "uniform3fv").filter((c) => c[1] && c[1].name === "uTownE").at(-1)[2];
    draw();
    expect(lamps()).toEqual([0, 0, 0]);
    const town = { k: 1, az: new Float32Array(32), over: [[24, 6, 5, 0.9], [34, 30, 4, 0.6]] };
    draw({}, { town });
    expect(passes()).toBeGreaterThan(0);
    expect(lamps()[0]).toBeGreaterThan(lamps()[2]);
    expect(called(gl, "uniform4fv").filter((c) => c[1] && c[1].name.startsWith("uTowns")).at(-1)[2]).toEqual([24, 6, 5, 0.9, 34, 30, 4, 0.6]);
  });
  it("starts afresh for a new view, and blends on while only the wind moves them", () => {
    r.setVolumes(low);
    draw({ burst: 8 });
    expect(passes()).toBe(8);
    draw({ burst: 8 }, { mvp: new Float32Array(16).fill(0.2) });
    expect(passes()).toBe(8);
    draw({ burst: 8, ms: T + 5000 });
    expect(passes()).toBe(8);
    r.setVolumes(low);
    draw();
    for (let i = 0; i < 9; i++) draw();
    expect(passes()).toBe(0);
    draw({ ms: T + 20000 });
    expect(passes()).toBe(1);
    expect(called(gl, "blendColor").at(-1)[4]).toBeCloseTo(1 / 8, 9);
  });
  it("draws light and shadows again when the clouds or the sun have moved far enough", () => {
    r.setVolumes(low);
    draw();
    draw({ ms: T + 1000 });
    expect(slices()).toBe(0);
    draw({ ms: T + 60000 });
    expect(slices()).toBe(16);
    draw({ ms: T + 60000 }, {}, under(lightAt(T + 3600000), overLand(low, 1)));
    expect(slices()).toBe(16);
  });
  it("goes over to the next scan, and lets the uploads of a single one go", () => {
    r.setVolumes(low);
    draw();
    expect(called(gl, "deleteTexture")).toHaveLength(2);
    r.setVolumes(low, both);
    draw({ mix: 0.5 });
    expect(last("uMix")).toEqual([0.5]);
    expect(called(gl, "deleteTexture")).toHaveLength(0);
    draw({ mix: 0.501 });
    expect(last("uMix")).toBeUndefined();
    draw({ mix: 0.8 });
    expect(last("uMix")).toEqual([0.8]);
    // the same scan again is no next one
    r.setVolumes(both, low);
    draw({ ms: both.time });
    expect(last("uMix")).toEqual([0]);
  });
  it("spans the layers there are", () => {
    r.setVolumes(both);
    draw();
    const s = last("uSpan");
    expect(s[0]).toBeLessThan(3);
    expect(s[1]).toBeLessThan(s[2]);
    expect(s[3]).toBeGreaterThan(9.8);
    r.setVolumes(decodeClouds(gridBody({ up: [8, 10, 1] })));
    draw({ clear: 5, tier: 9, moving: true, only: true, blown: { upper: [1, 1], lower: [2, 2] } });
    expect(last("uSpan")[0]).toBeGreaterThan(7);
    expect(last("uClear")).toEqual([5]);
    expect(last("uOnly")).toEqual([1]);
    r.setVolumes(decodeClouds(gridBody({ head: { upper: layer({ any: false, wind: [0, 0] }) } })));
    draw({ moving: true });
    expect(last("uSpan")[3]).toBeGreaterThan(0);
  });
  it("draws fewer pixels while the view moves", () => {
    r.setVolumes(low);
    draw();
    const rest = called(gl, "uniform2f").filter((c) => c[1].name === "uTexel").at(0)[2];
    draw({ moving: true }, { scale: 0.7 });
    expect(called(gl, "uniform2f").filter((c) => c[1].name === "uTexel").at(0)[2]).toBeGreaterThan(rest);
    expect(called(gl, "deleteFramebuffer")).toHaveLength(2);
  });
  it("says when a program does not link, and lets the volumes go", () => {
    while (!r.compiled());
    expect(() => r.checkVolumes(cloudgl.CLOUD_PROGRAMS)).not.toThrow();
    const g2 = mockGL(), r2 = createRenderer(g2), param = g2.getProgramParameter;
    let bad = 0;
    g2.getProgramParameter = (p, k) => (k === "LINK_STATUS" && ++bad === 3 ? false : param(p, k));
    r2.addVolumes(cloudgl);
    while (!r2.compiled());
    g2.calls.length = 0;
    expect(() => r2.checkVolumes(cloudgl.CLOUD_PROGRAMS)).toThrow();
    expect(called(g2, "deleteProgram")).toHaveLength(cloudgl.CLOUD_PROGRAMS.length - 1);
    // the renderer goes on without them
    r2.setVolumes(low);
    r2.draw(frame(), lit());
    expect(called(g2, "uniform1f").some((c) => c[1] && c[1].name === "uPass")).toBe(false);
  });
  it("lets go of everything", () => {
    r.setVolumes(low);
    draw();
    gl.calls.length = 0;
    r.dispose();
    r.setVolumes(low);
    expect(called(gl, "deleteTexture").length).toBeGreaterThan(9);
    // before anything was drawn too
    const g2 = mockGL(), r2 = createRenderer(g2);
    r2.addVolumes(cloudgl);
    r2.dispose();
    expect(called(g2, "deleteFramebuffer").length).toBeGreaterThan(0);
    // and it can do without them
    const r3 = createRenderer(mockGL());
    r3.setVolumes(low);
    r3.dispose();
  });
});
