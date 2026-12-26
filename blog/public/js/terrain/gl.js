// Thin WebGL shell: context, programs, buffers, one draw per frame. All the
// maths lives in the pure modules; this file only talks to the GPU.

import { source } from "./shaders.js";

export const THEMES = {
  dark: { bg: [0, 0, 0], ink: [0.95, 0.96, 0.98], warm: [1.0, 0.6, 0.38], haze: [0.075, 0.085, 0.11], hazeK: 1, stars: 0.85, gamma: 1 },
  light: { bg: [1, 1, 1], ink: [0.07, 0.07, 0.08], warm: [0.8, 0.32, 0.16], haze: [0.93, 0.94, 0.955], hazeK: 1, stars: 0, gamma: 0.72 },
};

export function probe(canvas) {
  const attrs = { antialias: true, alpha: false, depth: true, powerPreference: "default", preserveDrawingBuffer: false };
  let gl = canvas.getContext("webgl2", attrs);
  if (gl) return { gl, gl2: true, gl1: false, uint: true, deriv: true };
  gl = canvas.getContext("webgl", attrs);
  if (!gl) return { gl: null, gl2: false, gl1: false, uint: false, deriv: false };
  return { gl, gl2: false, gl1: true, uint: !!gl.getExtension("OES_element_index_uint"), deriv: !!gl.getExtension("OES_standard_derivatives") };
}

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  return s;
}

// link starts compiling and linking without asking for the result, so the
// driver can work in parallel; check() reads the status later.
function link(gl, name, gl2) {
  const { vs, fs } = source(name, gl2);
  const p = gl.createProgram();
  const shaders = [compile(gl, gl.VERTEX_SHADER, vs), compile(gl, gl.FRAGMENT_SHADER, fs)];
  shaders.forEach((s) => gl.attachShader(p, s));
  gl.linkProgram(p);
  return { p, shaders };
}

function check(gl, l) {
  if (!gl.getProgramParameter(l.p, gl.LINK_STATUS)) {
    const log = l.shaders.map((s) => gl.getShaderInfoLog(s)).join(" ") + " " + gl.getProgramInfoLog(l.p);
    throw new Error("link: " + log);
  }
  const p = l.p;
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    u[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u, a: { aPos: gl.getAttribLocation(p, "aPos"), aNor: gl.getAttribLocation(p, "aNor"), aStar: gl.getAttribLocation(p, "aStar") } };
}

export const PROGRAMS = ["fill", "line", "point", "sky", "star"];

// prepare compiles every program. ready() turns true once the driver is done
// (KHR_parallel_shader_compile; immediately without it); finish() returns the
// linked programs and throws on a compile or link error.
export function prepare(gl, gl2) {
  const ext = gl.getExtension("KHR_parallel_shader_compile");
  const links = {};
  for (const n of PROGRAMS) links[n] = link(gl, n, gl2);
  return {
    ready: () => !ext || PROGRAMS.every((n) => gl.getProgramParameter(links[n].p, ext.COMPLETION_STATUS_KHR)),
    finish: () => {
      const out = {};
      for (const n of PROGRAMS) out[n] = check(gl, links[n]);
      return out;
    },
  };
}

function buffer(gl, target, data) {
  const b = gl.createBuffer();
  gl.bindBuffer(target, b);
  gl.bufferData(target, data, gl.STATIC_DRAW);
  return b;
}

// geo: { verts, tris, lines, points, stars }; progs from prepare().finish()
// (compiled here when omitted, e.g. after a context restore).
export function createRenderer(gl, gl2, geo, progs = prepare(gl, gl2).finish()) {
  const bufs = {
    verts: buffer(gl, gl.ARRAY_BUFFER, geo.verts),
    sky: buffer(gl, gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3])),
    stars: buffer(gl, gl.ARRAY_BUFFER, geo.stars),
    tris: buffer(gl, gl.ELEMENT_ARRAY_BUFFER, geo.tris),
    lines: buffer(gl, gl.ELEMENT_ARRAY_BUFFER, geo.lines),
    points: buffer(gl, gl.ELEMENT_ARRAY_BUFFER, geo.points),
  };
  const counts = { tris: geo.tris.length, lines: geo.lines.length, points: geo.points.length, stars: geo.stars.length / 3 };

  function terrainAttribs(pr) {
    gl.bindBuffer(gl.ARRAY_BUFFER, bufs.verts);
    gl.enableVertexAttribArray(pr.a.aPos);
    gl.vertexAttribPointer(pr.a.aPos, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(pr.a.aNor);
    gl.vertexAttribPointer(pr.a.aNor, 3, gl.FLOAT, false, 24, 12);
  }

  function common(pr, f, th) {
    const u = pr.u;
    gl.useProgram(pr.p);
    gl.uniformMatrix4fv(u.uMVP, false, f.mvp);
    gl.uniform1f(u.uExag, Math.max(f.exag, 1e-4));
    gl.uniform1f(u.uBase, f.base);
    gl.uniform3fv(u.uEye, f.eye);
    gl.uniform1f(u.uPoint, f.point);
    gl.uniform3fv(u.uInk, th.ink);
    gl.uniform3fv(u.uBg, th.bg);
    gl.uniform3fv(u.uWarm, th.warm);
    gl.uniform3fv(u.uLight, f.light);
    gl.uniform1f(u.uGlow, f.glow);
    gl.uniform1f(u.uSnow, f.snowKm);
    gl.uniform2fv(u.uFog, f.fog);
    gl.uniform2fv(u.uNear, f.near);
    gl.uniform1f(u.uFade, f.fade);
    gl.uniform1f(u.uGamma, th.gamma);
  }

  // f: frame uniforms; style: "ridge" | "contour" | "points"
  function draw(f, theme, style) {
    const th = THEMES[theme] || THEMES.dark;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(th.bg[0], th.bg[1], th.bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);

    const sky = progs.sky;
    gl.useProgram(sky.p);
    gl.uniform3fv(sky.u.uBg, th.bg);
    gl.uniform3fv(sky.u.uHaze, th.haze);
    gl.uniform1f(sky.u.uHorizon, f.horizon);
    gl.uniform1f(sky.u.uHazeK, th.hazeK * f.fade);
    gl.bindBuffer(gl.ARRAY_BUFFER, bufs.sky);
    gl.enableVertexAttribArray(sky.a.aPos);
    gl.vertexAttribPointer(sky.a.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disableVertexAttribArray(sky.a.aPos);

    if (th.stars > 0) {
      const st = progs.star;
      gl.useProgram(st.p);
      gl.uniform3fv(st.u.uInk, th.ink);
      gl.uniform3fv(st.u.uBg, th.bg);
      gl.uniform1f(st.u.uStars, th.stars * f.fade);
      gl.uniform1f(st.u.uScale, f.dpr);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufs.stars);
      gl.enableVertexAttribArray(st.a.aStar);
      gl.vertexAttribPointer(st.a.aStar, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.POINTS, 0, counts.stars);
      gl.disableVertexAttribArray(st.a.aStar);
    }

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    const fill = progs.fill;
    common(fill, f, th);
    gl.uniform1f(fill.u.uContour, style === "contour" ? f.contour : 0);
    terrainAttribs(fill);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bufs.tris);
    gl.drawElements(gl.TRIANGLES, counts.tris, gl.UNSIGNED_INT, 0);
    gl.disable(gl.POLYGON_OFFSET_FILL);

    if (style === "ridge" || style === "points") {
      const pr = style === "ridge" ? progs.line : progs.point;
      gl.depthMask(false);
      common(pr, f, th);
      gl.uniform1f(pr.u.uAlpha, 1);
      terrainAttribs(pr);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, style === "ridge" ? bufs.lines : bufs.points);
      gl.drawElements(style === "ridge" ? gl.LINES : gl.POINTS, style === "ridge" ? counts.lines : counts.points, gl.UNSIGNED_INT, 0);
      gl.depthMask(true);
    }
  }

  // sync waits for the GPU to finish the frame (probe frames only).
  const px = new Uint8Array(4);
  function sync() {
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  }

  function dispose() {
    for (const k in bufs) gl.deleteBuffer(bufs[k]);
    for (const k in progs) gl.deleteProgram(progs[k].p);
  }

  return { draw, sync, dispose };
}
