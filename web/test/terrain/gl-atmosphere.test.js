// The sky pass with the atmosphere table.
import { describe, it, expect } from "vitest";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { createAtmosphere, IDENTITY } from "../../../blog/public/js/terrain/sky.js";
import { resolve, dirFrom } from "../../../blog/public/js/terrain/light.js";
import { discRad, pixelRad } from "../../../blog/public/js/terrain/moon.js";
import { mockGL, called } from "./mockgl.js";

const frame = (fovY) => ({ mvp: new Float32Array(16), inv: new Float32Array(16), fovY, eye: [0, 1, 0], exag: 1.25, fogK: [1, 1], snowKm: 2, contour: 100 });
const u = (gl, fn, name) => called(gl, fn).filter((c) => c[1] && c[1].name === name).map((c) => c.slice(2));
const lit = (alt) => createAtmosphere()(resolve(1), { alt, az: 150 }, 0, dirFrom(248, 4));
const uploads = (gl) => called(gl, "texImage2D").filter((c) => c[3] === "RGB16F");

describe("the sky pass and the atmosphere", () => {
  it("uploads the table once per bake and sends exposure, sun, tint and disc", () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    const L = lit(20);
    r.draw(frame(0.5), L);
    r.draw(frame(0.5), L);
    expect(uploads(gl)).toHaveLength(1);
    expect(uploads(gl)[0].slice(4, 6)).toEqual([32, 96]);
    expect(u(gl, "uniform1f", "uAtmW")).toEqual([[1], [1]]);
    expect(u(gl, "uniform1f", "uAtmE")[0]).toEqual([L.atm.exposure]);
    expect(u(gl, "uniform3fv", "uAtmSun")[0]).toEqual([L.atm.sunDir]);
    expect(u(gl, "uniform2f", "uDiscR")[0]).toEqual([discRad(0.5, 800), pixelRad(0.5, 800)]);
    expect(u(gl, "uniformMatrix3fv", "uTintZ")[0]).toEqual([false, IDENTITY]);
    r.draw(frame(), { ...lit(10), atm: { ...lit(10).atm, tintZ: undefined, tintH: undefined } });
    expect(uploads(gl)).toHaveLength(2);
    expect(u(gl, "uniformMatrix3fv", "uTintH").pop()).toEqual([false, IDENTITY]);
    r.dispose();
    expect(called(gl, "deleteTexture")).toHaveLength(1);
  });

  it("tints the sky under smoke and leaves it white without", () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    r.draw(frame(0.5), lit(20));
    expect(u(gl, "uniform3fv", "uSmokeTint")[0]).toEqual([[1, 1, 1]]);
    r.draw(frame(0.5), { ...lit(20), atm: { ...lit(20).atm, smokeTint: [1, 0.6, 0.2] } });
    expect(u(gl, "uniform3fv", "uSmokeTint")[1]).toEqual([[1, 0.6, 0.2]]);
    r.dispose();
  });

  it("switches the model off for a light without it", () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    r.draw(frame(), resolve(0));
    expect(u(gl, "uniform1f", "uAtmW")).toEqual([[0]]);
    expect(uploads(gl)).toHaveLength(0);
    r.dispose();
    expect(called(gl, "deleteTexture")).toHaveLength(0);
  });
});
