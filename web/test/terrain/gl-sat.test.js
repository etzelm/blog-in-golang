import { describe, expect, it } from "vitest";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { vertices, triangles } from "../../../blog/public/js/terrain/mesh.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { mockGL, called } from "./mockgl.js";
import { trn } from "./data.js";

const grid = () => decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 3, 0], exag: 1.5, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, ...o });
const L = resolve(0.5);
const arr = (v) => (v instanceof Float32Array || Array.isArray(v) ? Array.from(v) : v);
const u = (gl, fn, name) => called(gl, fn).filter((c) => c[1] && c[1].name === name).map((c) => arr(c[2]));
const sat = (o = {}) => ({ tex: { w: 3, h: 2, px: new Uint8Array(24) }, box: [-10, -20, 30, 40], detail: true, ...o });
const radar = () => ({ tex: { w: 2, h: 2, px: new Uint8Array(16) }, geo: [-10, 20, 1, 2], curtains: [{ x: -9.5, n: 19, d: 0.5, kind: 1 }], block: 1 });
const W = { cover: 0.6, deckKm: 2.4 };

function setup() {
  const gl = mockGL();
  const r = createRenderer(gl);
  const t = grid();
  r.setGrid("wide", t, vertices(t), triangles(t.w, t.h), 1.5);
  gl.calls.length = 0;
  return { gl, r };
}
const decks = (gl) => called(gl, "drawArrays").filter((c) => c[1] === "TRIANGLE_STRIP").length;

describe("satellite cloud placement", () => {
  it("links the weather programs once, and frees its texture on change, removal and dispose", () => {
    const { gl, r } = setup();
    r.setClouds(null);
    expect(called(gl, "linkProgram")).toHaveLength(0);
    r.setClouds(sat());
    expect(called(gl, "linkProgram")).toHaveLength(2);
    r.setClouds(sat());
    expect(called(gl, "linkProgram")).toHaveLength(2);
    expect(called(gl, "deleteTexture")).toHaveLength(1);
    r.setClouds(null);
    expect(called(gl, "deleteTexture")).toHaveLength(2);
    r.setClouds(sat());
    r.dispose();
    expect(called(gl, "deleteTexture").length).toBeGreaterThanOrEqual(3);
  });
  it("draws the sheet over its own box without any radar, and no rain", () => {
    const { gl, r } = setup();
    r.setClouds(sat());
    gl.calls.length = 0;
    r.draw(frame({ wx: W }), L);
    expect(decks(gl)).toBe(1);
    expect(called(gl, "drawArraysInstanced")).toHaveLength(0);
    expect(u(gl, "uniform4fv", "uBox")).toEqual([[-10, -20, 30, 40]]);
    expect(u(gl, "uniform1f", "uSatDetail")).toEqual([1]);
    expect(u(gl, "uniform1f", "uWxOn")).toEqual([0]);
    // the surface shadows and the sheet both read unit 10
    expect(u(gl, "uniform1i", "uSat")).toEqual([10, 10]);
    expect(u(gl, "uniform1f", "uSatOn")).toEqual([1, 1]);
  });
  it("drops the detail and the ground shadows at the lowest tier", () => {
    const { gl, r } = setup();
    r.setClouds(sat({ detail: false }));
    gl.calls.length = 0;
    r.draw(frame({ wx: W }), L);
    expect(decks(gl)).toBe(1);
    expect(u(gl, "uniform1f", "uSatDetail")).toEqual([0]);
    // surface: off; sheet: on
    expect(u(gl, "uniform1f", "uSatOn")).toEqual([0, 1]);
  });
  it("works beside the radar, and leaves the old sheet when removed", () => {
    const { gl, r } = setup();
    r.setWeather(radar());
    r.setClouds(sat());
    gl.calls.length = 0;
    r.draw(frame({ wx: W }), L);
    expect([decks(gl), called(gl, "drawArraysInstanced").length]).toEqual([1, 1]);
    r.setClouds(null);
    gl.calls.length = 0;
    r.draw(frame({ wx: W }), L);
    expect(u(gl, "uniform4fv", "uBox")).toEqual([[-10, 16, -8, 20]]);
    expect(u(gl, "uniform1f", "uSatOn")).toEqual([0, 0]);
    r.setWeather(null);
    gl.calls.length = 0;
    r.draw(frame({ wx: W }), L);
    expect(decks(gl)).toBe(0);
  });
});
