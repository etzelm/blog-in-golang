import { describe, expect, it } from "vitest";
import { probe, packHeights, gridUniforms, prepare, createRenderer, PROGRAMS, LIGHTS } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { vertices, triangles } from "../../../blog/public/js/terrain/mesh.js";
import { resolve, dirFrom, PRESETS } from "../../../blog/public/js/terrain/light.js";
import { mockGL, called } from "./mockgl.js";
import { trn } from "./data.js";

const grid = () => decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));

describe("probe", () => {
  const canvas = (map) => ({ getContext: (k) => map[k] || null });
  it("prefers WebGL2 and reads vertex texture units", () => {
    const gl = mockGL({ vtf: 4 });
    expect(probe(canvas({ webgl2: gl }))).toEqual({ gl, gl2: true, gl1: false, uint: true, deriv: true, vtf: true });
    expect(probe(canvas({ webgl2: mockGL({ vtf: 1 }) })).vtf).toBe(false);
  });
  it("falls back to WebGL1 without extensions, or nothing", () => {
    expect(probe(canvas({ webgl: {} }))).toEqual({ gl: null, gl2: false, gl1: true, uint: false, deriv: false, vtf: false });
    expect(probe(canvas({}))).toMatchObject({ gl2: false, gl1: false });
  });
});

describe("heights", () => {
  it("packs quantised heights into RGBA8", () => {
    const t = grid();
    const px = packHeights(t);
    // heights 1050, 1052.5, 1051.5, 1051.5, 1052, 1052.5 -> q = 100, 105, 103, 103, 104, 105
    expect(Array.from(px.slice(0, 8))).toEqual([0, 100, 0, 255, 0, 105, 0, 255]);
    const hi = packHeights({ w: 1, h: 1, minM: 0, stepM: 1, heights: [513] });
    expect(Array.from(hi)).toEqual([2, 1, 0, 255]);
  });
  it("converts the grid to shader uniforms in km", () => {
    expect(gridUniforms(grid())).toEqual({ geo: [-0.1, 0.2, 0.1], size: [3, 2], range: [1, 0.0005] });
  });
});

describe("prepare", () => {
  it("compiles every program and links once the driver is done", () => {
    const gl = mockGL({ wait: 2 });
    const p = prepare(gl);
    expect(called(gl, "compileShader")).toHaveLength(PROGRAMS.length * 2);
    expect(p.ready()).toBe(false);
    expect(p.ready()).toBe(false);
    expect(p.ready()).toBe(true);
    const out = p.finish();
    expect(Object.keys(out)).toEqual(PROGRAMS);
    expect(out.surface.u.uMVP).toEqual({ name: "uMVP" });
    expect(out.surface.u.uWGeo).toBeTruthy();
    expect(out.route.a).toEqual({ aPos: 0, aK: 1 });
    expect(out.bake.u.uL2).toBeTruthy();
  });
  it("is ready at once without the parallel compile extension", () => {
    expect(prepare(mockGL({ parallel: false })).ready()).toBe(true);
  });
  it("throws with the logs when linking fails", () => {
    expect(() => prepare(mockGL({ link: false })).finish()).toThrow("link: shader log shader log program log");
  });
});

describe("createRenderer", () => {
  const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 0, 0], exag: 1.5, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 1, routeProgress: 0.5, ...o });
  const L = resolve(0.5);
  function setup() {
    const gl = mockGL();
    const r = createRenderer(gl);
    const t = grid();
    return { gl, r, t, v: vertices(t), tri: triangles(t.w, t.h) };
  }

  it("exposes the three baked lights", () => {
    expect(LIGHTS).toEqual(["night", "day", "dusk"].map((k) => dirFrom(PRESETS[k].az, PRESETS[k].alt)));
  });

  it("draws only the sky before a grid is set", () => {
    const { gl, r } = setup();
    expect(r.has()).toEqual({ wide: false, core: false, route: false });
    r.draw(frame(), L);
    expect(called(gl, "drawArrays")).toHaveLength(1);
    expect(called(gl, "drawElements")).toHaveLength(0);
    expect(called(gl, "clearColor")[0].slice(1)).toEqual([...L.horizon, 1]);
  });

  it("bakes shadows when a grid arrives and draws the surface", () => {
    const { gl, r, t, v, tri } = setup();
    r.setGrid("wide", t, v, tri, 1.5);
    expect(r.has().wide).toBe(true);
    expect(called(gl, "framebufferTexture2D")).toHaveLength(1);
    expect(called(gl, "deleteFramebuffer")).toHaveLength(1);
    expect(called(gl, "uniform1f").find((c) => c[1].name === "uExag")[2]).toBe(1.5);
    expect(called(gl, "uniform3fv").find((c) => c[1].name === "uL1")[2]).toEqual(LIGHTS[1]);
    gl.calls.length = 0;
    r.draw(frame({ route: 0 }), L);
    const elements = called(gl, "drawElements");
    expect(elements).toHaveLength(1);
    expect(elements[0].slice(1)).toEqual(["TRIANGLES", tri.length, "UNSIGNED_INT", 0]);
    expect(called(gl, "uniform1f").find((c) => c[1].name === "uLower")[2]).toBe(0);
    expect(called(gl, "uniform1f").find((c) => c[1].name === "uHasCore")[2]).toBe(0);
    expect(called(gl, "drawArrays")).toHaveLength(1);
  });

  it("draws the route ribbon only when asked and set", () => {
    const { gl, r, t, v, tri } = setup();
    r.setGrid("wide", t, v, tri, 1.5);
    gl.calls.length = 0;
    r.draw(frame(), L);
    expect(called(gl, "drawArrays")).toHaveLength(1);
    r.setRoute(new Float32Array(16));
    expect(r.has().route).toBe(true);
    gl.calls.length = 0;
    r.draw(frame(), L);
    const strip = called(gl, "drawArrays").find((c) => c[1] === "TRIANGLE_STRIP");
    expect(strip.slice(1)).toEqual(["TRIANGLE_STRIP", 0, 4]);
    expect(called(gl, "uniform1f").find((c) => c[1].name === "uProgress")[2]).toBe(0.5);
    gl.calls.length = 0;
    r.draw(frame({ route: 0 }), L);
    expect(called(gl, "drawArrays").find((c) => c[1] === "TRIANGLE_STRIP")).toBeUndefined();
    // a new route frees the old buffer
    const before = called(gl, "deleteBuffer").length;
    r.setRoute(new Float32Array(8));
    expect(called(gl, "deleteBuffer")).toHaveLength(before + 1);
  });

  it("draws the core over a lowered wide mesh", () => {
    const { gl, r, t, v, tri } = setup();
    r.setGrid("wide", t, v, tri, 1.5);
    r.setGrid("core", t, v, tri, 1.5);
    expect(r.has().core).toBe(true);
    expect(called(gl, "framebufferTexture2D")).toHaveLength(2);
    gl.calls.length = 0;
    r.draw(frame({ route: 0 }), L);
    expect(called(gl, "drawElements")).toHaveLength(2);
    expect(called(gl, "uniform1f").filter((c) => c[1].name === "uLower").map((c) => c[2])).toEqual([0.09, 0]);
    expect(called(gl, "uniform1f").find((c) => c[1].name === "uHasCore")[2]).toBe(1);
  });

  it("replaces grids, rebakes the core for a new wide grid and frees the old ones", () => {
    const { gl, r, t, v, tri } = setup();
    r.setGrid("wide", t, v, tri, 1.5);
    r.setGrid("core", t, v, tri, 1.5);
    gl.calls.length = 0;
    r.setGrid("core", t, v, tri, 1.5);
    expect(called(gl, "deleteTexture")).toHaveLength(2);
    expect(called(gl, "deleteBuffer")).toHaveLength(2);
    gl.calls.length = 0;
    r.setGrid("wide", t, v, tri, 1.5);
    expect(called(gl, "framebufferTexture2D")).toHaveLength(2);
    expect(called(gl, "deleteTexture")).toHaveLength(2);
  });

  it("syncs with a one pixel read", () => {
    const { gl, r } = setup();
    r.sync();
    expect(called(gl, "readPixels")[0].slice(1, 6)).toEqual([0, 0, 1, 1, "RGBA"]);
  });

  it("releases everything on dispose", () => {
    const { gl, r, t, v, tri } = setup();
    r.setGrid("wide", t, v, tri, 1.5);
    r.setGrid("core", t, v, tri, 1.5);
    r.setRoute(new Float32Array(8));
    gl.calls.length = 0;
    r.dispose();
    expect(r.has()).toEqual({ wide: false, core: false, route: false });
    expect(called(gl, "deleteProgram")).toHaveLength(4);
    expect(called(gl, "deleteTexture")).toHaveLength(4);
    expect(called(gl, "deleteBuffer")).toHaveLength(3 * 2 + 1 + 1 - 2);
    const bare = mockGL();
    const empty = createRenderer(bare);
    empty.dispose();
    expect(called(bare, "deleteBuffer")).toHaveLength(1);
  });

  it("frees a grid whose bake failed", () => {
    const { gl, r, t, v, tri } = setup();
    gl.createFramebuffer = () => { throw new Error("out of memory"); };
    expect(() => r.setGrid("wide", t, v, tri, 1.5)).toThrow("out of memory");
    expect(r.has().wide).toBe(true);
    gl.calls.length = 0;
    r.dispose();
    expect(called(gl, "deleteTexture")).toHaveLength(1);
  });

  it("links its own programs by default", () => {
    const gl = mockGL();
    createRenderer(gl);
    expect(called(gl, "linkProgram")).toHaveLength(4);
  });
});
