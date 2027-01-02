import { describe, expect, it, vi } from "vitest";
import { probe, rendererName, packHeights, gridUniforms, prepare, createRenderer, PROGRAMS, WX_PROGRAMS, LIGHTS } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { chunksFor, meshOf } from "../../../blog/public/js/terrain/mesh.js";
import { resolve, dirFrom, PRESETS } from "../../../blog/public/js/terrain/light.js";
import { mockGL, called } from "./mockgl.js";
import { trn } from "./data.js";

const NONE = { wide: false, core: false, route: false, wx: false, detail: false, fine: false };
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
    // heights 1050, 1052.5, 1051.5, 1051.5, 1052, 1052.5 -> q = 100, 105, 103, 103, 104, 105;
    // B, A: the normal's east and south parts (cell 0: rising 2.5 m east over
    // 100 m, 1.5 m south -> 128 - 3, 128 - 2)
    expect(Array.from(px.slice(0, 8))).toEqual([0, 100, 125, 126, 0, 105, 127, 129]);
    const hi = packHeights({ w: 1, h: 1, minM: 0, stepM: 1, cell: 30, heights: [513] });
    expect(Array.from(hi)).toEqual([2, 1, 128, 128]);
  });
  it("works the normal out from the metres, the same as the shader read it from four heights", () => {
    // a plane rising 30 m east and 10 m north per 100 m cell
    const w = 5, h = 4, cell = 100, heights = [];
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) heights.push(2000 + 30 * c + 10 * (h - 1 - r));
    const px = packHeights({ w, h, minM: 1900, stepM: 1, cell, heights });
    const n = [-0.3, 1, 0.1].map((v) => v / Math.hypot(0.3, 1, 0.1));
    for (let i = 0; i < w * h; i++) {
      // decoded as surfaceFS does: (byte - 128) / 127 = x and z of the normal
      expect((px[i * 4 + 2] - 128) / 127).toBeCloseTo(n[0], 2);
      expect((px[i * 4 + 3] - 128) / 127).toBeCloseTo(n[2], 2);
    }
    // flat ground is exactly 128, 128: no lean from rounding
    expect(Array.from(packHeights({ w: 3, h: 3, minM: 0, stepM: 1, cell, heights: Array(9).fill(5) }).slice(16, 20))).toEqual([0, 5, 128, 128]);
    // two bytes only (the fine grid): no normal
    expect(packHeights({ w, h, minM: 1900, stepM: 1, cell, heights }, 2)).toHaveLength(w * h * 2);
  });
  it("keeps the normals of grids stacked in one texture apart", () => {
    // core 3x2 flat at 100 m over a town 2x2 flat at 900 m, padded to 3 wide
    const t = { w: 3, h: 4, minM: 0, stepM: 1, cell: 50, heights: [100, 100, 100, 100, 100, 100, 900, 900, 0, 900, 900, 0], parts: [[0, 2, 3], [2, 2, 2]] };
    const px = packHeights(t);
    for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10]) expect([px[i * 4 + 2], px[i * 4 + 3]]).toEqual([128, 128]);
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
    // attribute locations by name; the mock gives -1 to names it does not know
    expect(out.route.a).toEqual({ aPos: 0, aK: 1, aCorner: -1, aInst: -1, aOff: -1 });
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
    return { gl, r, t, m: meshOf(t) };
  }

  it("exposes the three baked lights", () => {
    expect(LIGHTS).toEqual(["night", "day", "dusk"].map((k) => dirFrom(PRESETS[k].az, PRESETS[k].alt)));
  });

  it("draws only the sky before a grid is set", () => {
    const { gl, r } = setup();
    expect(r.has()).toEqual(NONE);
    r.draw(frame(), L);
    expect(called(gl, "drawArrays")).toHaveLength(1);
    expect(called(gl, "drawElements")).toHaveLength(0);
    expect(called(gl, "clearColor")[0].slice(1)).toEqual([...L.horizon, 1]);
  });

  it("bakes shadows when a grid arrives and draws the surface", () => {
    const { gl, r, t, m } = setup();
    r.setGrid("wide", t, m, 1.5);
    expect(r.has().wide).toBe(true);
    expect(called(gl, "framebufferTexture2D")).toHaveLength(1);
    expect(called(gl, "deleteFramebuffer")).toHaveLength(1);
    expect(called(gl, "uniform1f").find((c) => c[1].name === "uExag")[2]).toBe(1.5);
    expect(called(gl, "uniform3fv").find((c) => c[1].name === "uL1")[2]).toEqual(LIGHTS[1]);
    gl.calls.length = 0;
    r.draw(frame({ route: 0 }), L);
    const elements = called(gl, "drawElements");
    expect(elements).toHaveLength(1);
    const [{ count, off }] = chunksFor(m.list, frame(), 800);
    expect(elements[0].slice(1)).toEqual(["TRIANGLES", count, "UNSIGNED_SHORT", off]);
    expect(called(gl, "uniform1f").find((c) => c[1].name === "uLower")[2]).toBe(0);
    expect(called(gl, "uniform1f").find((c) => c[1].name === "uHasCore")[2]).toBe(0);
    expect(called(gl, "drawArrays")).toHaveLength(1);
  });

  it("draws the route ribbon only when asked and set", () => {
    const { gl, r, t, m } = setup();
    r.setGrid("wide", t, m, 1.5);
    gl.calls.length = 0;
    r.draw(frame(), L);
    expect(called(gl, "drawArrays")).toHaveLength(1);
    r.setRoute(new Float32Array(24));
    expect(r.has().route).toBe(true);
    gl.calls.length = 0;
    r.draw(frame(), L);
    const strip = called(gl, "drawArrays").find((c) => c[1] === "TRIANGLE_STRIP");
    expect(strip.slice(1)).toEqual(["TRIANGLE_STRIP", 0, 4]);
    expect(called(gl, "uniform1f").find((c) => c[1].name === "uProgress")[2]).toBe(0.5);
    expect(called(gl, "vertexAttribPointer").every((c) => c[1] !== undefined)).toBe(true);
    // close by the line stays a line (a few pixels), far away it can still be seen
    const [, , lo, hi] = called(gl, "uniform2f").find((c) => c[1].name === "uWide"), side = (km, reach) => Math.min(hi * km, Math.max(lo * km, reach)) / ((Math.tan(0.5) * 2 * km) / gl.drawingBufferHeight);
    expect(side(0.2, 0.022)).toBeLessThan(6.1);
    expect(side(60, 0.022)).toBeGreaterThan(0.7);
    // faint where a ridge hides it, whole where it is in view
    const order = gl.calls.filter(([n, a]) => n === "depthFunc" || (n === "uniform1f" && a.name === "uSeen") || (n === "drawArrays" && a === "TRIANGLE_STRIP")).map(([n, a, b]) => (n === "depthFunc" ? a : n === "uniform1f" ? b : "strip"));
    expect(order.slice(-6)).toEqual(["GREATER", 0.35, "strip", "LEQUAL", 1, "strip"]);
    gl.calls.length = 0;
    r.draw(frame({ route: 0 }), L);
    expect(called(gl, "drawArrays").find((c) => c[1] === "TRIANGLE_STRIP")).toBeUndefined();
    // a new route frees the old buffer
    const before = called(gl, "deleteBuffer").length;
    r.setRoute(new Float32Array(12));
    expect(called(gl, "deleteBuffer")).toHaveLength(before + 1);
  });

  it("draws the core before a lowered wide mesh", () => {
    const { gl, r, t, m } = setup();
    r.setGrid("wide", t, m, 1.5);
    r.setGrid("core", t, m, 1.5);
    expect(r.has().core).toBe(true);
    expect(called(gl, "framebufferTexture2D")).toHaveLength(2);
    gl.calls.length = 0;
    r.draw(frame({ route: 0 }), L);
    expect(called(gl, "drawElements")).toHaveLength(2);
    expect(called(gl, "uniform1f").filter((c) => c[1].name === "uLower").map((c) => c[2])).toEqual([0, 0.09]);
    expect(called(gl, "uniform1f").find((c) => c[1].name === "uHasCore")[2]).toBe(1);
  });

  it("replaces grids, rebakes the core for a new wide grid and frees the old ones", () => {
    const { gl, r, t, m } = setup();
    r.setGrid("wide", t, m, 1.5);
    r.setGrid("core", t, m, 1.5);
    gl.calls.length = 0;
    r.setGrid("core", t, m, 1.5);
    expect(called(gl, "deleteTexture")).toHaveLength(2);
    expect(called(gl, "deleteBuffer")).toHaveLength(2);
    gl.calls.length = 0;
    r.setGrid("wide", t, m, 1.5);
    expect(called(gl, "framebufferTexture2D")).toHaveLength(2);
    expect(called(gl, "deleteTexture")).toHaveLength(2);
  });

  it("draws the ground round Bend from the core's texture, and frees both meshes", () => {
    const { gl, r, t, m } = setup();
    r.setGrid("wide", t, m, 1.5);
    r.setGrid("core", t, m, 1.5, { t, mesh: m });
    gl.calls.length = 0;
    r.draw(frame({ route: 0 }), L);
    expect(called(gl, "drawElements")).toHaveLength(3);
    gl.calls.length = 0;
    r.setGrid("core", t, m, 1.5);
    expect(called(gl, "deleteTexture")).toHaveLength(2);
    expect(called(gl, "deleteBuffer")).toHaveLength(4);
  });

  it("bakes the shadows again for new light directions, and does nothing without grids", () => {
    const { gl, r, t, m } = setup();
    r.setLights([[0, 1, 0], [1, 0, 0], [0, 0, 1]]);
    expect(called(gl, "framebufferTexture2D")).toHaveLength(0);
    r.setGrid("wide", t, m, 1.25);
    r.setGrid("core", t, m, 1.25);
    gl.calls.length = 0;
    const dirs = [[0, 1, 0], [0.6, 0.8, 0], [0, 0.8, 0.6]];
    r.setLights(dirs);
    expect(called(gl, "deleteTexture")).toHaveLength(2);
    expect(called(gl, "framebufferTexture2D")).toHaveLength(2);
    const l1 = called(gl, "uniform3fv").filter((c) => c[1].name === "uL1").map((c) => c[2]);
    expect(l1).toEqual([dirs[1], dirs[1]]);
    expect(called(gl, "uniform1f").filter((c) => c[1].name === "uExag").map((c) => c[2])).toEqual([1.25, 1.25]);
    // a new core grid bakes with the current directions too
    gl.calls.length = 0;
    r.setGrid("core", t, m, 1.25);
    expect(called(gl, "uniform3fv").filter((c) => c[1].name === "uL1").map((c) => c[2])).toEqual([dirs[1]]);
  });

  it("passes the animation inputs, with still defaults", () => {
    const { gl, r, t, m } = setup();
    r.setGrid("wide", t, m, 1.25);
    gl.calls.length = 0;
    r.draw(frame(), L);
    const u = (fn, name) => called(gl, fn).filter((c) => c[1].name === name).map((c) => (c[2] instanceof Float32Array || Array.isArray(c[2]) ? Array.from(c[2]) : c[2]));
    // the sky shader no longer carries stars: no star matrix goes out without a catalogue
    expect(called(gl, "uniformMatrix3fv").filter((c) => c[1].name !== "uFogDir")).toHaveLength(0);
    expect(u("uniform2fv", "uDrift")).toEqual([[0, 0]]);
    expect(u("uniform1f", "uCloud")).toEqual([0]);
    expect(u("uniform1f", "uValley")).toEqual([0]);
    gl.calls.length = 0;
    r.draw(frame({ time: 12, drift: [0.03, 0.01] }), { ...L, cloud: 0.8, valley: 0.4 });
    expect(u("uniform2fv", "uDrift")).toEqual([[0.03, 0.01]]);
    expect(u("uniform1f", "uCloud")).toEqual([0.8]);
    expect(u("uniform1f", "uValley")).toEqual([0.4]);
  });

  describe("stars", () => {
    const cat = { n: 3, cut: 5.8, data: new Float32Array(15) };
    const rot = new Float32Array([0, 1, 0, -1, 0, 0, 0, 0, 1]);
    const night = (o = {}) => frame({ starRot: rot, starLim: 4.5, starDim: 0.8, ...o });
    const u = (gl, fn, name) => called(gl, fn).filter((c) => c[1].name === name).map((c) => (c[2] instanceof Float32Array || Array.isArray(c[2]) ? Array.from(c[2]) : c[2]));

    it("compiles the sprite program only when a catalogue arrives, and draws points after the terrain and the sky", () => {
      const { gl, r, t, m } = setup();
      r.setGrid("wide", t, m, 1.25);
      expect(called(gl, "linkProgram")).toHaveLength(4);
      r.draw(night(), L);
      expect(called(gl, "drawArrays").filter((c) => c[1] === "POINTS")).toHaveLength(0);
      r.setStars(cat);
      expect(called(gl, "linkProgram")).toHaveLength(5);
      gl.calls.length = 0;
      r.draw(night(), L);
      const order = gl.calls.map((c) => c[0] + (c[1] === "POINTS" ? ":points" : ""));
      expect(order.indexOf("drawArrays:points")).toBeGreaterThan(-1);
      expect(order.indexOf("drawArrays:points")).toBeGreaterThan(order.lastIndexOf("drawElements"));
      expect(called(gl, "drawArrays").filter((c) => c[1] === "POINTS")[0]).toEqual(["drawArrays", "POINTS", 0, 3]);
      expect(called(gl, "uniformMatrix3fv").filter((c) => c[1].name === "uStarRot").map((c) => c[3])).toEqual([rot]);
      expect(u(gl, "uniform1f", "uLim")).toEqual([4.5]);
      expect(u(gl, "uniform1f", "uDim")).toEqual([0.8]);
      // the terrain, the sky and then the stars
      expect(u(gl, "uniform3fv", "uEye")).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
      // 800 px tall buffer: the sprite scale never goes below 1
      expect(u(gl, "uniform1f", "uScale")).toEqual([1]);
      expect(called(gl, "blendFunc")[0].slice(1)).toEqual(["ONE", "ONE"]);
      expect(called(gl, "enable").filter((c) => c[1] === "BLEND")).toHaveLength(1);
      expect(called(gl, "disable").filter((c) => c[1] === "BLEND")).toHaveLength(1);
    });

    it("scales the sprites with the drawing buffer, up to 2.5", () => {
      const { gl, r } = setup();
      r.setStars(cat);
      gl.drawingBufferHeight = 1800;
      gl.calls.length = 0;
      r.draw(night(), L);
      expect(u(gl, "uniform1f", "uScale")).toEqual([2]);
      gl.drawingBufferHeight = 5000;
      gl.calls.length = 0;
      r.draw(night(), L);
      expect(u(gl, "uniform1f", "uScale")).toEqual([2.5]);
    });

    it("draws nothing by day, or without a star matrix, and draws on a bare sky", () => {
      const { gl, r } = setup();
      r.setStars(cat);
      for (const f of [night({ starLim: -9 }), night({ starRot: undefined }), frame()]) {
        gl.calls.length = 0;
        r.draw(f, L);
        expect(called(gl, "drawArrays").filter((c) => c[1] === "POINTS")).toHaveLength(0);
      }
      gl.calls.length = 0;
      r.draw(night(), L);
      expect(called(gl, "drawArrays").filter((c) => c[1] === "POINTS")).toHaveLength(1);
    });

    it("replaces the catalogue buffer and frees the buffer and program on dispose", () => {
      const { gl, r } = setup();
      r.setStars(cat);
      gl.calls.length = 0;
      r.setStars({ ...cat, n: 2 });
      expect(called(gl, "deleteBuffer")).toHaveLength(1);
      expect(called(gl, "linkProgram")).toHaveLength(0);
      gl.calls.length = 0;
      r.dispose();
      // sky, weather quad, weather corners and stars buffers, five programs
      expect(called(gl, "deleteBuffer")).toHaveLength(4);
      expect(called(gl, "deleteProgram")).toHaveLength(5);
    });

    it("draws the planets as five more points with the star program, after the stars", () => {
      const { gl, r } = setup();
      // no star program yet: the planets wait for it
      r.setPlanets(new Float32Array(25));
      expect(called(gl, "bufferData")).toHaveLength(3);
      r.setStars(cat);
      gl.calls.length = 0;
      r.setPlanets(new Float32Array(25));
      expect(called(gl, "deleteBuffer")).toHaveLength(0);
      gl.calls.length = 0;
      r.draw(night(), L);
      const pts = called(gl, "drawArrays").filter((c) => c[1] === "POINTS");
      expect(pts).toEqual([["drawArrays", "POINTS", 0, 3], ["drawArrays", "POINTS", 0, 5]]);
      expect(called(gl, "useProgram").filter((c) => c[1] === called(gl, "useProgram")[0][1]).length).toBeGreaterThan(0);
      // one program, one set of uniforms for both: a planet is sized like a star of its magnitude
      expect(called(gl, "uniform1f").filter((c) => c[1].name === "uScale")).toHaveLength(1);
      expect(called(gl, "vertexAttribPointer").filter((c) => c[2] === 1 && c[6] === 12)).toHaveLength(2);
      gl.calls.length = 0;
      r.setPlanets(new Float32Array(20));
      expect(called(gl, "deleteBuffer")).toHaveLength(1);
      gl.calls.length = 0;
      r.draw(night(), L);
      expect(called(gl, "drawArrays").filter((c) => c[1] === "POINTS").map((c) => c[3])).toEqual([3, 4]);
      gl.calls.length = 0;
      r.dispose();
      // the planet buffer goes too
      expect(called(gl, "deleteBuffer")).toHaveLength(5);
    });

    it("throws when the sprite program does not link", () => {
      const gl = mockGL();
      const r = createRenderer(gl);
      gl.getProgramParameter = (p, n) => (n === "LINK_STATUS" ? false : 0);
      expect(() => r.setStars(cat)).toThrow("link:");
    });
  });

  it("syncs with a one pixel read", () => {
    const { gl, r } = setup();
    r.sync();
    expect(called(gl, "readPixels")[0].slice(1, 6)).toEqual([0, 0, 1, 1, "RGBA"]);
  });

  // the graphics card's copy lands in a buffer; nothing waits for it
  const fenced = (gl) => {
    let done = false;
    gl.getSyncParameter = vi.fn((s, p) => (p === "SYNC_STATUS" && done ? "SIGNALED" : "UNSIGNALED"));
    gl.getBufferSubData = vi.fn((t, at, out) => out.set([10, 20, 30, 255, 20, 40, 61, 255]));
    return () => { done = true; };
  };

  it("reads the mean colour of a row of pixels once the graphics card has copied it", () => {
    const { gl, r } = setup();
    const signal = fenced(gl);
    gl.calls.length = 0;
    const read = r.rowColor(3, 4, 2);
    const pack = called(gl, "readPixels")[0];
    expect([pack.slice(1, 5), pack[7]]).toEqual([[3, 4, 2, 1], 0]);
    expect(called(gl, "bufferData")[0].slice(1, 4)).toEqual(["PIXEL_PACK_BUFFER", 8, "STREAM_READ"]);
    expect(called(gl, "fenceSync")).toHaveLength(1);
    expect(called(gl, "flush")).toHaveLength(1);
    expect([read(), read()]).toEqual([null, null]);
    expect(gl.getBufferSubData).not.toHaveBeenCalled();
    signal();
    expect(read()).toEqual([15, 30, 46]);
    expect([called(gl, "deleteBuffer").length, called(gl, "deleteSync").length]).toEqual([1, 1]);
    // read once: the buffer is gone
    expect(read()).toBeNull();
  });

  it("drops a read still on its way for a newer one, and on dispose", () => {
    const { gl, r } = setup();
    const signal = fenced(gl);
    const old = r.rowColor(0, 0, 2);
    gl.calls.length = 0;
    const read = r.rowColor(1, 1, 2);
    expect([called(gl, "deleteBuffer").length, called(gl, "deleteSync").length]).toEqual([1, 1]);
    signal();
    expect([old(), read()]).toEqual([null, [15, 30, 46]]);
    r.rowColor(2, 2, 2);
    gl.calls.length = 0;
    r.dispose();
    expect(called(gl, "deleteSync")).toHaveLength(1);
  });

  it("releases everything on dispose", () => {
    const { gl, r, t, m } = setup();
    r.setGrid("wide", t, m, 1.5);
    r.setGrid("core", t, m, 1.5);
    r.setRoute(new Float32Array(12));
    gl.calls.length = 0;
    r.dispose();
    expect(r.has()).toEqual(NONE);
    expect(called(gl, "deleteProgram")).toHaveLength(4);
    expect(called(gl, "deleteTexture")).toHaveLength(4);
    expect(called(gl, "deleteBuffer")).toHaveLength(3 * 2 + 1 + 3 - 2);
    const bare = mockGL();
    const empty = createRenderer(bare);
    empty.dispose();
    expect(called(bare, "deleteBuffer")).toHaveLength(3);
  });

  it("frees a grid whose bake failed", () => {
    const { gl, r, t, m } = setup();
    gl.createFramebuffer = () => { throw new Error("out of memory"); };
    expect(() => r.setGrid("wide", t, m, 1.5)).toThrow("out of memory");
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

describe("weather, detail and fine mesh", () => {
  const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 3, 0], exag: 1.5, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, ...o });
  const L = resolve(0.5);
  const arr = (v) => (v instanceof Float32Array || Array.isArray(v) ? Array.from(v) : v);
  const u = (gl, fn, name) => called(gl, fn).filter((c) => c[1] && c[1].name === name).map((c) => arr(c[2]));
  function setup(core = false) {
    const gl = mockGL();
    const r = createRenderer(gl);
    const t = grid();
    const m = meshOf(t);
    r.setGrid("wide", t, m, 1.5);
    if (core) r.setGrid("core", t, m, 1.5);
    gl.calls.length = 0;
    return { gl, r, t, m };
  }
  const NONE_OFF = { wide: true, core: false, route: false, wx: false, detail: false, fine: false };
  // 2 x 2 radar texels over a box 10 km west, 20 km north, 1 km and 2 km a cell
  const wxData = (o = {}) => ({ tex: { w: 2, h: 2, px: new Uint8Array(16) }, geo: [-10, 20, 1, 2], curtains: [{ x: -9.5, n: 19, d: 0.5, kind: 1 }, { x: -8.5, n: 17, d: 1, kind: 2 }], block: 2, ...o });
  const W = (o = {}) => ({ cover: 0.6, deckKm: 2.4, topKm: 2.4, slant: [0.1, 0], snowKm: 1.5, ...o });

  it("compiles the weather programs on the first picture only, and links them once", () => {
    const { gl, r } = setup();
    expect(WX_PROGRAMS).toEqual(["deck", "rain"]);
    r.setWeather(null);
    r.setWeather({});
    r.setWeather({ tex: null });
    expect(called(gl, "linkProgram")).toHaveLength(0);
    r.setWeather(wxData());
    expect(called(gl, "linkProgram")).toHaveLength(2);
    expect(r.has()).toEqual({ ...NONE_OFF, wx: true });
    const px = called(gl, "texImage2D").pop();
    expect(px.slice(2, 5)).toEqual([0, "RGBA", 2]);
    expect(called(gl, "bufferData")).toHaveLength(1);
    // a new picture frees the texture and the curtain buffer and keeps the programs
    gl.calls.length = 0;
    r.setWeather(wxData({ curtains: [] }));
    expect(called(gl, "deleteTexture")).toHaveLength(1);
    expect(called(gl, "deleteBuffer")).toHaveLength(1);
    expect(called(gl, "linkProgram")).toHaveLength(0);
    // no curtains: no buffer at all, and nothing to free next time
    expect(called(gl, "bufferData")).toHaveLength(0);
    gl.calls.length = 0;
    r.setWeather(wxData({ curtains: undefined }));
    expect(called(gl, "deleteBuffer")).toHaveLength(0);
    // removing it keeps the programs for the next time, and draws nothing
    gl.calls.length = 0;
    r.setWeather(null);
    expect(called(gl, "deleteTexture")).toHaveLength(1);
    expect(r.has().wx).toBe(false);
    r.setWeather(null);
    expect(called(gl, "deleteTexture")).toHaveLength(1);
    gl.calls.length = 0;
    r.setWeather(wxData());
    expect(called(gl, "linkProgram")).toHaveLength(0);
    expect(r.has().wx).toBe(true);
  });

  it("draws the deck then the rain curtains below the sheet, the rain then the deck above it", () => {
    const { gl, r } = setup();
    r.setWeather(wxData({ block: undefined }));
    const order = () => gl.calls.map((c) => (c[0] === "drawArraysInstanced" ? "rain" : c[0] === "drawArrays" && c[1] === "TRIANGLE_STRIP" ? "deck" : null)).filter(Boolean);
    // eye below the deck (2.4 km * 1.5 exaggeration)
    gl.calls.length = 0;
    r.draw(frame({ wx: W() }), L);
    expect(order()).toEqual(["deck", "rain"]);
    expect(called(gl, "drawArraysInstanced")[0].slice(1)).toEqual(["TRIANGLE_STRIP", 0, 4, 2]);
    expect(u(gl, "uniform1f", "uBelow")).toEqual([1]);
    expect(called(gl, "depthMask").map((c) => c[1])).toEqual([false, true]);
    expect(called(gl, "blendFunc").pop().slice(1)).toEqual(["SRC_ALPHA", "ONE_MINUS_SRC_ALPHA"]);
    expect(u(gl, "uniform1f", "uWidth")).toEqual([1.5]);
    expect(u(gl, "uniform1f", "uTopKm")).toEqual([2.4]);
    expect(u(gl, "uniform2fv", "uSlant")).toEqual([[0.1, 0]]);
    // the surface takes the frame's snow level, the rain its own
    expect(u(gl, "uniform1f", "uSnowKm")).toEqual([2.25, 1.5]);
    // above it
    gl.calls.length = 0;
    r.draw(frame({ eye: [0, 9, 0], wx: W() }), L);
    expect(order()).toEqual(["rain", "deck"]);
    expect(u(gl, "uniform1f", "uBelow")).toEqual([0]);
    // defaults: no time, wind, top, slant or snow level of its own
    gl.calls.length = 0;
    r.draw(frame({ wx: { cover: 0.5, deckKm: 2.4 } }), L);
    expect(u(gl, "uniform1f", "uTopKm")).toEqual([0]);
    expect(u(gl, "uniform2fv", "uSlant")).toEqual([[0, 0]]);
    // the surface and the deck both take it
    expect(u(gl, "uniform2fv", "uDrift")).toEqual([[0, 0], [0, 0]]);
    expect(u(gl, "uniform1f", "uSnowKm").slice(-1)).toEqual([2.25]);
    gl.calls.length = 0;
    r.draw(frame({ time: 5, drift: [0.2, 0.1], wx: W() }), L);
    expect(u(gl, "uniform1f", "uTime").slice(-1)).toEqual([5]);
    expect(u(gl, "uniform2fv", "uDrift").slice(-1)).toEqual([[0.2, 0.1]]);
  });

  it("draws a forecast-only deck (a lower bound) from below but not from above", () => {
    const { gl, r } = setup();
    r.setWeather(wxData());
    const decks = () => called(gl, "drawArrays").filter((c) => c[1] === "TRIANGLE_STRIP").length;
    gl.calls.length = 0;
    r.draw(frame({ wx: W({ floor: true, topKm: 0 }) }), L);
    expect(decks()).toBe(1);
    expect(u(gl, "uniform1f", "uBelow")).toEqual([1]);
    // above the floor: no sheet, the rain still falls
    gl.calls.length = 0;
    r.draw(frame({ eye: [0, 9, 0], wx: W({ floor: true, topKm: 0 }) }), L);
    expect(decks()).toBe(0);
    expect(called(gl, "drawArraysInstanced")).toHaveLength(1);
    // a measured base is drawn from above as before
    gl.calls.length = 0;
    r.draw(frame({ eye: [0, 9, 0], wx: W({ floor: false }) }), L);
    expect(decks()).toBe(1);
  });

  it("leaves out the deck without cover or a base, and the rain when asked or when nothing falls", () => {
    const { gl, r } = setup();
    r.setWeather(wxData());
    const kinds = () => ({ deck: called(gl, "drawArrays").filter((c) => c[1] === "TRIANGLE_STRIP").length, rain: called(gl, "drawArraysInstanced").length });
    for (const [w, want] of [
      [W({ cover: 0 }), { deck: 0, rain: 1 }],
      [W({ deckKm: 0 }), { deck: 0, rain: 1 }],
      [W({ rain: false }), { deck: 1, rain: 0 }],
      [W({ rain: true }), { deck: 1, rain: 1 }],
    ]) {
      gl.calls.length = 0;
      r.draw(frame({ wx: w }), L);
      expect(kinds()).toEqual(want);
    }
    // nothing to draw without a frame's weather
    gl.calls.length = 0;
    r.draw(frame(), L);
    expect(called(gl, "depthMask")).toHaveLength(0);
    // a picture without curtains has no rain
    r.setWeather(wxData({ curtains: [] }));
    gl.calls.length = 0;
    r.draw(frame({ wx: W() }), L);
    expect(kinds()).toEqual({ deck: 1, rain: 0 });
    // and switched off it is not drawn even if the frame carries weather
    r.setWeather(null);
    gl.calls.length = 0;
    r.draw(frame({ wx: W() }), L);
    expect(called(gl, "depthMask")).toHaveLength(0);
    expect(u(gl, "uniform1f", "uWxOn")).toEqual([0]);
    expect(u(gl, "uniform1f", "uCover")).toEqual([-1]);
  });

  it("gives the surface the weather picture, its place and the cover", () => {
    const { gl, r } = setup();
    r.setWeather(wxData());
    gl.calls.length = 0;
    r.draw(frame({ wx: W() }), L);
    expect(u(gl, "uniform1f", "uWxOn")).toEqual([1]);
    expect(u(gl, "uniform1f", "uCover")[0]).toBe(0.6);
    expect(u(gl, "uniform1f", "uDeckKm")[0]).toBe(2.4);
    expect(u(gl, "uniform4fv", "uWxGeo")[0]).toEqual([-10, 20, 1, 2]);
    expect(u(gl, "uniform2fv", "uWxSize")[0]).toEqual([2, 2]);
    expect(called(gl, "activeTexture").map((c) => c[1])).toContain("TEXTURE4");
    gl.calls.length = 0;
    r.draw(frame({ wx: W({ deckKm: 0 }) }), L);
    expect(u(gl, "uniform1f", "uDeckKm")[0]).toBe(0);
  });

  it("sizes the curtains by the cell and the block", () => {
    const { gl, r } = setup();
    r.setWeather(wxData({ block: 3 }));
    gl.calls.length = 0;
    r.draw(frame({ wx: W() }), L);
    // the larger of the cell's two sides (2 km) times the block, times 0.75
    expect(u(gl, "uniform1f", "uWidth")).toEqual([4.5]);
  });

  describe("detail", () => {
    const d = (o = {}) => ({ img: { bitmap: 1 }, rect: [-23.9, 15.5, 0.04, 0.03], plan: { generateMipmap: true, anisotropy: 4 }, params: { internalFormat: "RGBA8", format: "RGBA", type: "UNSIGNED_BYTE", minFilter: "LINEAR_MIPMAP_LINEAR", magFilter: "LINEAR", wrapS: "CLAMP_TO_EDGE", wrapT: "CLAMP_TO_EDGE", pixelStore: [["UNPACK_FLIP_Y_WEBGL", false], ["UNPACK_COLORSPACE_CONVERSION_WEBGL", "NONE"]] }, ...o });

    it("uploads the image as stored, with mipmaps and anisotropy where the plan and the driver allow", () => {
      const { gl, r } = setup(true);
      gl.getExtension = (n) => (n === "EXT_texture_filter_anisotropic" ? { TEXTURE_MAX_ANISOTROPY_EXT: "ANISO" } : null);
      r.setDetail(d());
      expect(r.has().detail).toBe(true);
      expect(called(gl, "pixelStorei").map((c) => c.slice(1))).toEqual([["UNPACK_FLIP_Y_WEBGL", false], ["UNPACK_COLORSPACE_CONVERSION_WEBGL", "NONE"], ["UNPACK_COLORSPACE_CONVERSION_WEBGL", "BROWSER_DEFAULT_WEBGL"]]);
      expect(called(gl, "texImage2D")[0].slice(1)).toEqual(["TEXTURE_2D", 0, "RGBA8", "RGBA", "UNSIGNED_BYTE", { bitmap: 1 }]);
      expect(called(gl, "generateMipmap")).toHaveLength(1);
      expect(called(gl, "texParameterf")[0].slice(1)).toEqual(["TEXTURE_2D", "ANISO", 4]);
      expect(called(gl, "texParameteri").map((c) => c[3])).toEqual(["LINEAR_MIPMAP_LINEAR", "LINEAR", "CLAMP_TO_EDGE", "CLAMP_TO_EDGE"]);
      // the surface binds it on unit 5 with the default fade
      gl.calls.length = 0;
      r.draw(frame(), L);
      expect(u(gl, "uniform1f", "uDetailAmt")).toEqual([1]);
      expect(called(gl, "activeTexture").map((c) => c[1])).toContain("TEXTURE5");
      expect(u(gl, "uniform1i", "uDetail")).toEqual([5]);
      expect(u(gl, "uniform4fv", "uDetailRect")).toEqual([[-23.9, 15.5, 0.04, 0.03]]);
      expect(u(gl, "uniform2fv", "uDetailFade")).toEqual([[20, 70]]);
    });

    it("skips mipmaps and anisotropy when not planned or not offered, takes its own fade, and frees the old image", () => {
      const { gl, r } = setup(true);
      r.setDetail(d({ plan: { generateMipmap: false, anisotropy: 4 }, fade: [5, 9] }));
      expect(called(gl, "generateMipmap")).toHaveLength(0);
      expect(called(gl, "texParameterf")).toHaveLength(0);
      gl.calls.length = 0;
      r.setDetail(d({ plan: { generateMipmap: true, anisotropy: 0 } }));
      expect(called(gl, "deleteTexture")).toHaveLength(1);
      expect(called(gl, "texParameterf")).toHaveLength(0);
      gl.calls.length = 0;
      r.draw(frame(), L);
      expect(u(gl, "uniform2fv", "uDetailFade")).toEqual([[20, 70]]);
      gl.calls.length = 0;
      r.setDetail(null);
      expect(called(gl, "deleteTexture")).toHaveLength(1);
      expect(r.has().detail).toBe(false);
      gl.calls.length = 0;
      r.draw(frame(), L);
      expect(u(gl, "uniform1f", "uDetailAmt")).toEqual([0]);
      expect(called(gl, "activeTexture").map((c) => c[1])).not.toContain("TEXTURE5");
    });

    it("turns the made-up relief on only when the frame asks (tier 3)", () => {
      const { gl, r } = setup(true);
      gl.calls.length = 0;
      r.draw(frame({ micro: true }), L);
      expect(u(gl, "uniform1f", "uMicro")).toEqual([1]);
      gl.calls.length = 0;
      r.draw(frame(), L);
      expect(u(gl, "uniform1f", "uMicro")).toEqual([0]);
    });

    it("shows no detail without a core grid", () => {
      const { gl, r } = setup();
      r.setDetail(d());
      gl.calls.length = 0;
      r.draw(frame(), L);
      expect(u(gl, "uniform1f", "uDetailAmt")).toEqual([0]);
    });
  });

  describe("fine core mesh", () => {
    it("draws instead of the core mesh at tier 3 unless the frame turns it off, and frees its buffers", () => {
      const { gl, r, t, m } = setup(true);
      const part = { first: 0, lo: 0, hi: 1, x: 0, z: 0, hx: 1, hz: 1, lods: [0, 0, 0, 0].map(() => ({ off: 0, count: 9 })), err: [0, 0, 0, 0] };
      const fineMesh = { verts: new Float32Array(9), idx: new Uint16Array(9), list: [part] };
      r.setFine(fineMesh);
      expect(r.has().fine).toBe(true);
      const whole = chunksFor(m.list, frame(), 800)[0].count;
      const counts = () => called(gl, "drawElements").map((c) => c[2]);
      gl.calls.length = 0;
      r.draw(frame(), L);
      // the core first: nearer ground hides what lies behind it
      expect(counts()).toEqual([9, whole]);
      gl.calls.length = 0;
      r.draw(frame({ fine: false }), L);
      expect(counts()).toEqual([whole, whole]);
      // a new fine mesh frees the old one; null drops it
      gl.calls.length = 0;
      r.setFine(fineMesh);
      expect(called(gl, "deleteBuffer")).toHaveLength(2);
      gl.calls.length = 0;
      r.setFine(null);
      expect(called(gl, "deleteBuffer")).toHaveLength(2);
      expect(r.has().fine).toBe(false);
      r.setFine(null);
      expect(called(gl, "deleteBuffer")).toHaveLength(2);
      gl.calls.length = 0;
      r.draw(frame(), L);
      expect(counts()).toEqual([whole, whole]);
    });

    it("is not drawn without a core grid", () => {
      const { gl, r, m } = setup();
      r.setFine(m);
      gl.calls.length = 0;
      r.draw(frame(), L);
      expect(called(gl, "drawElements")).toHaveLength(1);
    });
  });

  it("frees the weather, detail, fine mesh and their programs on dispose", () => {
    const { gl, r, m } = setup(true);
    r.setWeather(wxData());
    r.setDetail({ img: {}, rect: [0, 0, 1, 1], plan: { generateMipmap: false, anisotropy: 0 }, params: { pixelStore: [], internalFormat: 1, format: 1, type: 1, minFilter: 1, magFilter: 1, wrapS: 1, wrapT: 1 } });
    r.setFine(m);
    gl.calls.length = 0;
    r.dispose();
    // four programs and the two weather ones
    expect(called(gl, "deleteProgram")).toHaveLength(6);
    // grids (2 x 2), weather and detail
    expect(called(gl, "deleteTexture").length).toBeGreaterThanOrEqual(6);
    expect(r.has()).toEqual(NONE);
    // switched off, the programs still go
    const b = setup(true);
    b.r.setWeather(wxData());
    b.r.setWeather(null);
    b.gl.calls.length = 0;
    b.r.dispose();
    expect(called(b.gl, "deleteProgram")).toHaveLength(6);
  });
});

describe("rendererName", () => {
  it("reads the unmasked renderer where the browser offers it, else the plain one", () => {
    expect(rendererName(mockGL({ debugInfo: true, renderer: "Apple M3 Ultra" }))).toBe("Apple M3 Ultra");
    expect(rendererName(mockGL({ renderer: "WebKit WebGL" }))).toBe("WebKit WebGL");
    expect(rendererName(mockGL())).toBe("");
  });
});

describe("the later layers' programs", () => {
  it("are linked once each, used when their layer comes, and dropped with the renderer", () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    const n = () => gl.calls.filter((c) => c[0] === "linkProgram").length;
    const had = n();
    r.compile(["roads", "lamps"]);
    r.compile(["roads"]);
    expect(n()).toBe(had + 2);
    for (let i = 0; i < 5; i++) r.compiled();
    expect(r.compiled()).toBe(true);
    r.setLamps(new Float32Array(5));
    expect(n()).toBe(had + 2);
    const dropped = () => gl.calls.filter((c) => c[0] === "deleteProgram").length;
    const was = dropped();
    r.dispose();
    expect(dropped() - was).toBeGreaterThanOrEqual(2);
    // one that does not link fails where its layer is set up, not before
    const bad = mockGL(), q = createRenderer(bad);
    const param = bad.getProgramParameter;
    bad.getProgramParameter = (p, k) => (k === "LINK_STATUS" ? false : param(p, k));
    q.compile(["roads", "lamps"]);
    for (let i = 0; i < 5; i++) q.compiled();
    expect(() => q.setRoads(new Float32Array(7))).toThrow("link:");
    expect(() => q.dispose()).not.toThrow();
    // without the extension there is nothing to wait for
    expect(createRenderer(mockGL({ parallel: false })).compiled()).toBe(true);
  });
});
