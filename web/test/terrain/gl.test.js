import { describe, expect, it } from "vitest";
import { probe, createRenderer, THEMES } from "../../../blog/public/js/terrain/gl.js";
import { mockGL, frameUniforms } from "./helpers.js";

const canvasOf = (map) => ({ getContext: (name) => map[name] ?? null });

describe("probe", () => {
  it("prefers webgl2", () => {
    const gl = {};
    expect(probe(canvasOf({ webgl2: gl }))).toEqual({ gl, gl2: true, gl1: false, uint: true, deriv: true });
  });
  it("falls back to webgl1 and reads the extensions", () => {
    const mk = (have) => ({ getExtension: (n) => (have.includes(n) ? {} : null) });
    const both = mk(["OES_element_index_uint", "OES_standard_derivatives"]);
    expect(probe(canvasOf({ webgl: both }))).toMatchObject({ gl2: false, gl1: true, uint: true, deriv: true });
    const none = mk([]);
    expect(probe(canvasOf({ webgl: none }))).toMatchObject({ gl1: true, uint: false, deriv: false });
    const one = mk(["OES_standard_derivatives"]);
    expect(probe(canvasOf({ webgl: one }))).toMatchObject({ uint: false, deriv: true });
  });
  it("reports no webgl", () => {
    expect(probe(canvasOf({}))).toEqual({ gl: null, gl2: false, gl1: false, uint: false, deriv: false });
  });
  it("asks for the expected attributes", () => {
    let seen;
    probe({ getContext: (n, a) => { seen = a; return {}; } });
    expect(seen).toMatchObject({ antialias: true, alpha: false, depth: true });
  });
});

const geo = () => ({
  verts: new Float32Array(12), tris: new Uint32Array(6), lines: new Uint32Array(4), points: new Uint32Array(2), stars: new Float32Array(9),
});

describe("createRenderer", () => {
  it("compiles five programs and uploads six buffers", () => {
    const gl = mockGL();
    createRenderer(gl, true, geo());
    expect(gl.count("createProgram")).toBe(5);
    expect(gl.count("createShader")).toBe(10);
    expect(gl.count("linkProgram")).toBe(5);
    expect(gl.count("createBuffer")).toBe(6);
    expect(gl.calls.find((c) => c[0] === "shaderSource")[2]).toContain("#version 300 es");
  });

  it("uses the webgl1 header without gl2", () => {
    const gl = mockGL();
    createRenderer(gl, false, geo());
    expect(gl.calls.find((c) => c[0] === "shaderSource")[2]).not.toContain("#version");
  });

  it("throws on a shader compile error", () => {
    expect(() => createRenderer(mockGL({ compileOk: false }), true, geo())).toThrow("shader: boom");
  });

  it("throws on a link error", () => {
    expect(() => createRenderer(mockGL({ linkOk: false }), true, geo())).toThrow("link: linkfail");
  });

  const drawn = (style, theme) => {
    const gl = mockGL();
    const r = createRenderer(gl, true, geo());
    gl.calls.length = 0;
    r.draw(frameUniforms(), theme, style);
    return gl;
  };
  const elems = (gl) => gl.calls.filter((c) => c[0] === "drawElements");
  const contour = (gl) => gl.calls.find((c) => c[0] === "uniform1f" && c[1] === "loc:uContour")[2];

  it("draws sky, stars and the ridge lines in the dark theme", () => {
    const gl = drawn("ridge", "dark");
    expect(gl.calls.find((c) => c[0] === "clearColor")).toEqual(["clearColor", 0, 0, 0, 1]);
    expect(gl.calls.find((c) => c[0] === "viewport")).toEqual(["viewport", 0, 0, 640, 320]);
    expect(gl.calls.filter((c) => c[0] === "drawArrays").map((c) => c[1])).toEqual([gl.K("TRIANGLES"), gl.K("POINTS")]);
    expect(gl.calls.find((c) => c[0] === "drawArrays" && c[1] === gl.K("POINTS"))[3]).toBe(3);
    expect(elems(gl).map((c) => c[1])).toEqual([gl.K("TRIANGLES"), gl.K("LINES")]);
    expect(elems(gl)[1][2]).toBe(4);
    expect(contour(gl)).toBe(0);
  });

  it("skips the stars in the light theme and clears to white", () => {
    const gl = drawn("ridge", "light");
    expect(gl.calls.filter((c) => c[0] === "drawArrays")).toHaveLength(1);
    expect(gl.calls.find((c) => c[0] === "clearColor")).toEqual(["clearColor", 1, 1, 1, 1]);
  });

  it("draws contour lines in the fill pass only", () => {
    const gl = drawn("contour", "dark");
    expect(elems(gl)).toHaveLength(1);
    expect(contour(gl)).toBe(50);
  });

  it("draws points", () => {
    const gl = drawn("points", "dark");
    expect(elems(gl).map((c) => c[1])).toEqual([gl.K("TRIANGLES"), gl.K("POINTS")]);
    expect(elems(gl)[1][2]).toBe(2);
  });

  it("falls back to the dark theme for an unknown name", () => {
    const gl = drawn("ridge", "sepia");
    expect(gl.calls.find((c) => c[0] === "clearColor")).toEqual(["clearColor", ...THEMES.dark.bg, 1]);
  });

  it("clamps a zero exaggeration", () => {
    const gl = mockGL();
    const r = createRenderer(gl, true, geo());
    r.draw(frameUniforms({ exag: 0 }), "dark", "ridge");
    expect(gl.calls.find((c) => c[0] === "uniform1f" && c[1] === "loc:uExag")[2]).toBe(1e-4);
  });

  it("sync reads a pixel back", () => {
    const gl = mockGL();
    const r = createRenderer(gl, true, geo());
    r.sync();
    expect(gl.count("readPixels")).toBe(1);
  });

  it("dispose deletes buffers and programs", () => {
    const gl = mockGL();
    const r = createRenderer(gl, true, geo());
    r.dispose();
    expect(gl.count("deleteBuffer")).toBe(6);
    expect(gl.count("deleteProgram")).toBe(5);
  });
});
