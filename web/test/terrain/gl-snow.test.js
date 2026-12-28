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
const snowData = () => ({ tex: { w: 3, h: 2, px: new Uint8Array(24) }, geo: [-10, 20, 0.66, 0.93] });

function setup() {
  const gl = mockGL();
  const r = createRenderer(gl);
  const t = grid();
  r.setGrid("wide", t, vertices(t), triangles(t.w, t.h), 1.5);
  gl.calls.length = 0;
  return { gl, r };
}

describe("snow on the ground", () => {
  it("uploads the depth texture once and frees it on change, removal and dispose", () => {
    const { gl, r } = setup();
    r.setSnow(null);
    r.setSnow({});
    expect(called(gl, "texImage2D")).toHaveLength(0);
    r.setSnow(snowData());
    expect(called(gl, "texImage2D").pop().slice(2, 6)).toEqual([0, "RGBA", 3, 2]);
    gl.calls.length = 0;
    r.setSnow(snowData());
    expect(called(gl, "deleteTexture")).toHaveLength(1);
    gl.calls.length = 0;
    r.setSnow(null);
    expect(called(gl, "deleteTexture")).toHaveLength(1);
    r.setSnow(snowData());
    gl.calls.length = 0;
    r.dispose();
    expect(called(gl, "deleteTexture").length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the fixed line without snow data, or in grid mode without a texture", () => {
    const { gl, r } = setup();
    r.draw(frame(), L);
    r.draw(frame({ snow: { mode: 1, fit: null } }), L);
    expect(u(gl, "uniform1f", "uSnowMode")).toEqual([0, 0]);
    expect(u(gl, "uniform1i", "uSnowTex")).toEqual([]);
  });

  it("binds the grid on unit 6 with where it sits and its size", () => {
    const { gl, r } = setup();
    r.setSnow(snowData());
    gl.calls.length = 0;
    r.draw(frame({ snow: { mode: 1, fit: null } }), L);
    expect(u(gl, "uniform1f", "uSnowMode")).toEqual([1]);
    expect(u(gl, "uniform1i", "uSnowTex")).toEqual([6]);
    expect(u(gl, "uniform4fv", "uSnowGeo")[0]).toEqual([-10, 20, 0.66, 0.93]);
    expect(u(gl, "uniform2fv", "uSnowSize")).toEqual([[3, 2]]);
    expect(u(gl, "uniform3f", "uSnowFit")).toEqual([]);
  });

  it("passes the station fit without a texture", () => {
    const { gl, r } = setup();
    r.draw(frame({ snow: { mode: 2, fit: [0.9, 1200], crest: 4 } }), L);
    expect(u(gl, "uniform1f", "uSnowMode")).toEqual([2]);
    expect(called(gl, "uniform3f").filter((c) => c[1].name === "uSnowFit").map((c) => c.slice(2))).toEqual([[0.9, 1200, 4]]);
    expect(u(gl, "uniform1i", "uSnowTex")).toEqual([]);
  });
});
