// Thin WebGL2 shell for the world: height textures, meshes, sky, route.
// All maths lives in the pure modules; this file only talks to the GPU.

import { nearDeck } from "./wx.js";
import { header, source, starsSource, thinAir, TREE_KM } from "./shaders.js";
import { discRad, pixelRad } from "./moon.js";
import { IDENTITY } from "./sky.js";
import { waterSource } from "./water.js";
import { inversionSource } from "./inversion.js";
import { treeSource, CAST_PX, STRIDE as TREE_STRIDE } from "./trees.js";
import { milkyWaySource } from "./milkyway.js";
import { LAMP_VS, LAMP_FS } from "./lights.js";
import { houseSource, roadSource, HOUSE_VERTS, HOUSE_FAR, HOUSE_STRIDE, ROAD_FLOATS } from "./town.js";
import { PRESETS, dirFrom } from "./light.js";
import { chunksFor } from "./mesh.js";
import { withTown } from "./format.js";

export function probe(canvas) {
  // the browser picks the graphics chip: a laptop with two is not made to wake
  // the big one
  const attrs = { antialias: true, alpha: false, depth: true, powerPreference: "default", preserveDrawingBuffer: false };
  const gl = canvas.getContext("webgl2", attrs);
  if (gl) return { gl, gl2: true, gl1: false, uint: true, deriv: true, vtf: gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) > 1 };
  const g1 = canvas.getContext("webgl", attrs);
  return { gl: null, gl2: false, gl1: !!g1, uint: false, deriv: false, vtf: false };
}

// rendererName is the GPU the browser reports, unmasked where it allows that
// (software rasterisers such as SwiftShader or llvmpipe name themselves here).
export function rendererName(gl) {
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  return String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || "");
}

// packHeights turns a decoded grid into RGBA8 texels (R high byte, G low byte
// of the quantised height), rows north to south like the grid; n = 2: RG8.
// B and A hold the ground's normal, east and south parts, 128 + 127 x (see
// normalAt in shaders.js). It is worked out here from the metres: made in the
// shader from four filtered height reads it came out in rings along the
// contours, because some graphics cards filter the high byte with too few
// bits. t.parts: [first row, rows, columns] of grids stacked in one texture
// (withTown); a normal never reaches across into the next one
export function packHeights(t, n = 4) {
  const out = new Uint8Array(t.w * t.h * n);
  const H = t.heights, parts = t.parts || [[0, t.h, t.w]];
  for (let i = 0; i < t.w * t.h; i++) {
    const q = Math.round((H[i] - t.minM) / t.stepM);
    out[i * n] = q >> 8;
    out[i * n + 1] = q & 255;
  }
  if (n === 4) {
    for (const [r0, rows, cols] of parts) {
      for (let r = r0; r < r0 + rows; r++) {
        const up = Math.max(r0, r - 1), dn = Math.min(r0 + rows - 1, r + 1);
        for (let c = 0; c < cols; c++) {
          const lf = Math.max(0, c - 1), rt = Math.min(cols - 1, c + 1);
          const gx = (H[r * t.w + rt] - H[r * t.w + lf]) / ((rt - lf || 1) * t.cell);
          const gn = (H[up * t.w + c] - H[dn * t.w + c]) / ((dn - up || 1) * t.cell);
          const k = 127 / Math.hypot(gx, 1, gn), i = (r * t.w + c) * 4;
          out[i + 2] = 128 + Math.round(-gx * k);
          out[i + 3] = 128 + Math.round(gn * k);
        }
      }
    }
  }
  return out;
}

export function gridUniforms(t) {
  return { geo: [t.x0 / 1000, t.y0 / 1000, t.cell / 1000], size: [t.w, t.h], range: [t.minM / 1000, t.stepM / 1000] };
}

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  return s;
}

function link(gl, name, src = source(name, true)) {
  const { vs, fs } = src;
  const p = gl.createProgram();
  const shaders = [compile(gl, gl.VERTEX_SHADER, vs), compile(gl, gl.FRAGMENT_SHADER, fs)];
  shaders.forEach((s) => gl.attachShader(p, s));
  gl.linkProgram(p);
  return { p, shaders };
}

function check(gl, l, attribs = ["aPos", "aK", "aCorner", "aInst", "aOff"]) {
  if (!gl.getProgramParameter(l.p, gl.LINK_STATUS)) {
    throw new Error("link: " + l.shaders.map((s) => gl.getShaderInfoLog(s)).join(" ") + " " + gl.getProgramInfoLog(l.p));
  }
  const u = {};
  const n = gl.getProgramParameter(l.p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(l.p, i);
    u[info.name.replace("[0]", "")] = gl.getUniformLocation(l.p, info.name);
  }
  const a = {};
  for (const n of attribs) a[n] = gl.getAttribLocation(l.p, n);
  return { p: l.p, u, a };
}

// no moon (a theme sky without a real time): the disc and halo add nothing
const NO_MOON = { moonDir: [0, 1, 0], moonSun: [0, 1, 0], moonCol: [0, 0, 0], moonHalo: 0 };
const NO_AURORA = [0, 0, 0];
const WHITE = [1, 1, 1];

// how far the route reaches to one side of its middle, at least and at most (px)
const ROUTE_PX = [0.8, 3];
export const PROGRAMS = ["surface", "sky", "route", "bake"];
// compiled only once live weather arrives, so the scene without weather
// costs exactly what it did before
export const WX_PROGRAMS = ["deck", "rain"];
// cells along each side of the grid's sheet: 2.5 km over its 160 km
export const SHEET_CELLS = 64;

// the programs of the layers that load later: source and attributes by name.
// compile() builds them in the background and compiled() takes them over while
// the card is idle. A program asked for before that makes the page wait for the
// driver and for all drawing in the queue, up to a second on a first visit
const BASE = ["aPos", "aK", "aCorner", "aInst", "aOff"];
const LATE = {
  deck: [() => source("deck", true), BASE],
  rain: [() => source("rain", true), BASE],
  lake: [() => waterSource("lake"), ["aPos", "aIce"]],
  river: [() => waterSource("river"), ["aPos", "aOther", "aSide", "aFlow"]],
  inversion: [inversionSource, ["aPos"]],
  trees: [treeSource, ["aPos", "aAt", "aTree", "aCol"]],
  roads: [roadSource, ["aCorner", "aFrom", "aTo", "aHalf"]],
  homes: [houseSource, ["aPart", "aAt", "aSize", "aKind"]],
  lamps: [() => ({ vs: header(true, "vs") + LAMP_VS, fs: header(true, "fs") + LAMP_FS }), ["aPos", "aLamp"]],
  stars: [() => starsSource(true), ["aDir", "aMag", "aBv"]],
  milkyway: [() => milkyWaySource(true), ["aPos"]],
};

// prepare compiles every program; ready() is true once the driver is done
// (KHR_parallel_shader_compile, immediately without it); finish() links.
export function prepare(gl) {
  const ext = gl.getExtension("KHR_parallel_shader_compile");
  const links = {};
  for (const n of PROGRAMS) links[n] = link(gl, n);
  return {
    ready: () => !ext || PROGRAMS.every((n) => gl.getProgramParameter(links[n].p, ext.COMPLETION_STATUS_KHR)),
    finish: () => {
      const out = {};
      for (const n of PROGRAMS) out[n] = check(gl, links[n]);
      return out;
    },
  };
}

function texture(gl, t, n = 4) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const f = n === 2 ? gl.RG : gl.RGBA;
  gl.texImage2D(gl.TEXTURE_2D, 0, n === 2 ? gl.RG8 : gl.RGBA, t.w, t.h, 0, f, gl.UNSIGNED_BYTE, packHeights(t, n));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function buffer(gl, target, data) {
  const b = gl.createBuffer();
  gl.bindBuffer(target, b);
  gl.bufferData(target, data, gl.STATIC_DRAW);
  return b;
}

// a mesh: grid t plus its arrays from mesh.js buildMesh
const geometry = (gl, m) => ({ vbo: buffer(gl, gl.ARRAY_BUFFER, m.verts), ibo: buffer(gl, gl.ELEMENT_ARRAY_BUFFER, m.idx), list: m.list });
// town: { t, mesh } of the ground around Bend, in the same texture (shaders.js coreGrid)
function mesh(gl, t, m, town) {
  const all = town ? withTown(t, town.t) : t;
  const g = { ...gridUniforms(t), range: gridUniforms(all).range, atlas: [all.w, all.h], town: town ? [town.t.x0 / 1000, town.t.y0 / 1000, town.t.w, town.t.h] : [0, 0, 0, 0] };
  // where a coarser mesh under this one never shows: a few cells in from its edge
  const [x0, n0, cell] = g.geo;
  const under = [x0 + 3 * cell, x0 + (t.w - 4) * cell, -n0 + 3 * cell, -n0 + (t.h - 4) * cell];
  return { t, g, all, under, tex: texture(gl, all), ...geometry(gl, m), town: town ? { t: town.t, ...geometry(gl, town.mesh) } : null, shadow: null };
}

export const LIGHTS = ["night", "day", "dusk"].map((k) => dirFrom(PRESETS[k].az, PRESETS[k].alt));
const ZERO2 = new Float32Array(2);
const NO_DIR = new Float32Array(9);

export function createRenderer(gl, progs = prepare(gl).finish()) {
  const sky = buffer(gl, gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]));
  let wide = null;
  let core = null;
  let route = null;
  let stars = null;
  let milky = null;
  let water = null;
  let sat = null;
  let lamps = null;
  const dead = [];
  // compile starts the late programs of these names; compiled() is true once
  // the driver has them all (at once without KHR_parallel_shader_compile)
  const soon = new Map();
  const built = new Map();
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const compile = (names) => { for (const n of names) if (!soon.has(n)) soon.set(n, link(gl, n, LATE[n][0]())); };
  const compiled = () => {
    if (parallel && ![...soon.values()].every((l) => gl.getProgramParameter(l.p, parallel.COMPLETION_STATUS_KHR))) return false;
    for (const n of [...soon.keys()]) {
      // one that does not link fails where its layer is set up
      try { built.set(n, late(n)); } catch (error) { built.set(n, { error }); }
    }
    return true;
  };
  const late = (n) => {
    const done = built.get(n);
    if (built.delete(n)) {
      if (done.error) throw done.error;
      return done;
    }
    const l = soon.get(n) || link(gl, n, LATE[n][0]());
    soon.delete(n);
    return check(gl, l, LATE[n][1]);
  };
  let lights = LIGHTS;
  let exagNow = 1;
  let wx = null;
  let detail = null;
  let fine = null;
  let snow = null;
  let fires = null;
  let mist = null;
  let record = null;
  let trees = null;
  let homes = null;
  let roads = null;
  let land = null;
  let atm = null;
  // the part of the canvas this frame draws into (draw)
  let vw = 1, vh = 1;
  // clouds as volumes (cloudgl.js) and what they need of the scene
  let volumes = null;
  function addVolumes(mod) {
    if (volumes) return;
    for (const n of mod.CLOUD_PROGRAMS) LATE[n] = [() => mod.cloudProgram(n), ["aPos"]];
    volumes = mod.createClouds(gl, late, sky);
    compile(mod.CLOUD_PROGRAMS);
  }
  // once compiled() is true: throws, and lets the volumes go, when one of their
  // programs does not link. Found in a frame it would end the whole scene
  function checkVolumes(names) {
    const done = names.map((n) => built.get(n)).filter(Boolean), bad = done.find((d) => d.error);
    if (!bad) return;
    for (const d of done) if (d.p) gl.deleteProgram(d.p);
    for (const n of names) built.delete(n);
    volumes.dispose();
    volumes = null;
    throw bad.error;
  }
  // the sun on what stands on the ground: under volumes of cloud as in the open,
  // with their shadow taken off where each thing stands; else the mean
  let shading = false;
  function sunOn(u, L) {
    gl.uniform3fv(u.uSun, (shading && L.sunOpen) || L.sun);
    gl.uniform1f(u.uShadeOn, shading ? 1 : 0);
    if (shading) volumes.bindShade(u, 13);
    else gl.uniform1i(u.uShadeMap, 13);
  }
  const setVolumes = (d, next) => { if (volumes) volumes.set(d, next); };
  const hooks = { sky: drawAtmosphere, haze: setHaze, ground: drawWide };
  const quad = buffer(gl, gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]));
  // the mesh of the grid's sheet (drawDeck), made when it is first drawn
  let sheet = null;
  const corners = buffer(gl, gl.ARRAY_BUFFER, new Float32Array([-1, 0, 1, 0, -1, 1, 1, 1]));

  // bake renders the cast shadows of the three preset lights into an RGB
  // texture with one texel per cell of grid m, marching over the wide grid
  function bake(m, exag) {
    exagNow = exag;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, m.all.w, m.all.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.disable(gl.DEPTH_TEST);
    const b = progs.bake;
    gl.useProgram(b.p);
    gl.uniform1f(b.u.uExag, exag);
    gl.uniform3fv(b.u.uL0, lights[0]);
    gl.uniform3fv(b.u.uL1, lights[1]);
    gl.uniform3fv(b.u.uL2, lights[2]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, wide.tex);
    gl.uniform1i(b.u.uW, 0);
    gl.uniform3fv(b.u.uWGeo, wide.g.geo);
    gl.uniform2fv(b.u.uWSize, wide.g.size);
    gl.uniform2fv(b.u.uWRange, wide.g.range);
    gl.bindBuffer(gl.ARRAY_BUFFER, sky);
    gl.enableVertexAttribArray(b.a.aPos);
    gl.vertexAttribPointer(b.a.aPos, 2, gl.FLOAT, false, 0, 0);
    for (const [t, row] of m.town ? [[m.t, 0], [m.town.t, m.t.h]] : [[m.t, 0]]) {
      const part = gridUniforms(t);
      gl.viewport(0, row, t.w, t.h);
      gl.uniform3fv(b.u.uTGeo, part.geo);
      gl.uniform2fv(b.u.uTSize, part.size);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disableVertexAttribArray(b.a.aPos);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    m.shadow = tex;
  }

  function setGrid(which, t, built, exag, town = null) {
    const m = mesh(gl, t, built, town);
    if (which === "core") {
      if (core) dead.push(core);
      core = m;
    } else {
      if (wide) dead.push(wide);
      wide = m;
    }
    bake(m, exag);
    if (which !== "core" && core) bake(core, exag);
    free();
  }

  // setLights bakes the shadows again for new night, day and dusk directions
  // (the real moon and sun); one GPU pass per grid, no CPU work to speak of
  function setLights(dirs) {
    lights = dirs;
    for (const m of [wide, core]) {
      if (!m) continue;
      gl.deleteTexture(m.shadow);
      bake(m, exagNow);
    }
  }

  // setStars uploads the catalogue (stars.js decodeStars) and compiles the
  // sprite program the first time; a night sky only
  function setStars(cat) {
    if (!stars) stars = { prog: late("stars"), vbo: null, n: 0, pvbo: null, pn: 0 };
    if (stars.vbo) gl.deleteBuffer(stars.vbo);
    stars.vbo = buffer(gl, gl.ARRAY_BUFFER, cat.data);
    stars.n = cat.n;
  }

  // planets: five more sprites in the star layout (planets.js planetData),
  // moved every few seconds of scene time and drawn with the star program
  function setPlanets(data) {
    if (!stars) return;
    if (stars.pvbo) gl.deleteBuffer(stars.pvbo);
    stars.pvbo = buffer(gl, gl.ARRAY_BUFFER, data);
    stars.pn = data.length / 5;
  }

  // the Milky Way map (milkyway.js decodeMilkyWay): one texture and one pass;
  // null takes it away again
  function setMilkyWay(map) {
    if (milky) {
      gl.deleteTexture(milky.tex);
      gl.deleteProgram(milky.prog.p);
      milky = null;
    }
    if (!map) return;
    const prog = late("milkyway");
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, map.w, map.h, 0, gl.RED, gl.UNSIGNED_BYTE, map.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // longitude wraps round, latitude does not
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    milky = { prog, tex };
  }

  // added on top of whatever sky colour the sky pass drew
  function drawMilkyWay(f) {
    const p = milky.prog;
    gl.useProgram(p.p);
    gl.uniformMatrix4fv(p.u.uInvVP, false, f.inv);
    gl.uniformMatrix3fv(p.u.uGal, false, f.galRot);
    gl.uniform1f(p.u.uK, f.mwK);
    setTownGlow(p.u, f);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, milky.tex);
    gl.uniform1i(p.u.uMap, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindBuffer(gl.ARRAY_BUFFER, sky);
    gl.enableVertexAttribArray(p.a.aPos);
    gl.vertexAttribPointer(p.a.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disableVertexAttribArray(p.a.aPos);
    gl.disable(gl.BLEND);
  }

  // lakes and rivers (water.js lakeMesh, riverMesh): the programs are
  // compiled when the asset arrives; rivers are replaced when a finer grid
  // lands under them
  function waterProgs() {
    if (!water) water = { lake: late("lake"), river: late("river"), lakes: null, banks: null, rivers: null };
    return water;
  }
  const meshOf = (m) => ({ vbo: buffer(gl, gl.ARRAY_BUFFER, m.verts), ibo: buffer(gl, gl.ELEMENT_ARRAY_BUFFER, m.idx), count: m.count });
  const dropMesh = (m) => {
    if (!m) return;
    gl.deleteBuffer(m.vbo);
    gl.deleteBuffer(m.ibo);
    if (m.look) gl.deleteBuffer(m.look);
  };
  function setWater(which, m) {
    const w = waterProgs();
    dropMesh(w[which]);
    w[which] = m && m.count ? meshOf(m) : null;
  }
  // live looks, two floats per vertex of the mesh last given to setWater
  // (flow.js riverAttr, lakeState); null = plain water
  function setWaterLook(which, data) {
    const m = water && water[which];
    if (!m) return;
    if (m.look) gl.deleteBuffer(m.look);
    m.look = data ? buffer(gl, gl.ARRAY_BUFFER, data) : null;
  }

  function drawWater(f, L) {
    for (const [kind, which] of [["lake", "lakes"], ["lake", "banks"], ["river", "rivers"]]) {
      const m = water[which];
      if (!m) continue;
      const p = water[kind];
      const u = p.u;
      gl.useProgram(p.p);
      gl.uniformMatrix4fv(u.uMVP, false, f.mvp);
      gl.uniform1f(u.uExag, f.exag);
      gl.uniform3fv(u.uEye, f.eye);
      gl.uniform3fv(u.uZenith, L.zenith);
      gl.uniform3fv(u.uHorizon, L.horizon);
      gl.uniform3fv(u.uLight, L.dir);
      gl.uniform3fv(u.uSunCol, L.sunDisc);
      gl.uniform1f(u.uSunK, L.sunK);
      gl.uniform3fv(u.uSun, L.sun);
      gl.uniform3fv(u.uAmb, L.amb);
      setHaze(u, f, L);
      gl.uniform1f(u.uTime, f.time || 0);
      gl.uniform1f(u.uRiver, kind === "river" ? 1 : 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo);
      gl.enableVertexAttribArray(p.a.aPos);
      // the look comes from its own buffer, or one constant: plain water
      const look = p.a[kind === "lake" ? "aIce" : "aFlow"];
      if (m.look) {
        gl.bindBuffer(gl.ARRAY_BUFFER, m.look);
        gl.enableVertexAttribArray(look);
        gl.vertexAttribPointer(look, 2, gl.FLOAT, false, 8, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
      } else gl.vertexAttrib2f(look, kind === "lake" ? 0 : 1, 0);
      if (kind === "lake") {
        // flat water on hydro-flattened ground: pulled forward in depth so it
        // wins over the lake bed it lies on, never lifted over the shore
        gl.vertexAttribPointer(p.a.aPos, 3, gl.FLOAT, false, 12, 0);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(-1, -4);
        gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0);
        gl.disable(gl.POLYGON_OFFSET_FILL);
      } else {
        gl.uniform2f(u.uView, vw / 2, vh / 2);
        gl.uniform1f(u.uWidth, Math.min(2.4, Math.max(1.1, (1.1 * vh) / 900)));
        gl.vertexAttribPointer(p.a.aPos, 3, gl.FLOAT, false, 28, 0);
        gl.enableVertexAttribArray(p.a.aOther);
        gl.vertexAttribPointer(p.a.aOther, 3, gl.FLOAT, false, 28, 12);
        gl.enableVertexAttribArray(p.a.aSide);
        gl.vertexAttribPointer(p.a.aSide, 1, gl.FLOAT, false, 28, 24);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.disableVertexAttribArray(p.a.aOther);
        gl.disableVertexAttribArray(p.a.aSide);
      }
      if (m.look) gl.disableVertexAttribArray(look);
      gl.disableVertexAttribArray(p.a.aPos);
    }
  }

  // the ground's colour; f.trees says how much of the forest stands on it
  function bindLand(u, f) {
    gl.uniform1f(u.uLandOn, land ? 1 : 0);
    if (!land) return;
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, land.tex);
    gl.uniform1i(u.uLand, 7);
    gl.uniform3fv(u.uSeason, land.season);
    const T = f.trees;
    gl.uniform1f(u.uStand, T && T.stand ? T.stand : 0);
    gl.uniform1f(u.uTreePx, T && T.pxKm ? (TREE_KM * T.pxKm) / T.fine : 0);
  }

  // standing trees (trees.js createForest): f.trees = { list, gone, pxKm },
  // the tiles to draw, nearest first. A tile's buffer goes up the first time
  // it is drawn. The program is compiled the first time there are any.
  function dropTiles(tiles) {
    for (const t of tiles) {
      if (t.gpu) gl.deleteBuffer(t.gpu);
      t.gpu = null;
      if (t.homes && t.homes.gpu) {
        gl.deleteBuffer(t.homes.gpu);
        t.homes.gpu = null;
      }
    }
  }

  // cast: their shadows on the ground instead of the trees
  function drawTrees(f, L, cast) {
    const T = f.trees;
    if (!trees) trees = { ...late("trees"), samples: gl.getParameter(gl.SAMPLES) > 0 };
    const { u, a } = trees;
    gl.useProgram(trees.p);
    gl.uniformMatrix4fv(u.uMVP, false, f.mvp);
    gl.uniform1f(u.uExag, f.exag);
    gl.uniform3fv(u.uEye, f.eye);
    gl.uniform3fv(u.uLight, L.dir);
    gl.uniform3fv(u.uShadowW, L.shadowW);
    sunOn(u, L);
    gl.uniform3fv(u.uAmb, L.amb);
    gl.uniform1f(u.uLin, L.lin || 0);
    setHaze(u, f, L);
    gl.uniform1f(u.uPxKm, T.pxKm);
    gl.uniform1f(u.uFine, T.fine);
    gl.uniform1f(u.uCast, cast ? 1 : 0);
    // a shadow is worth its pixels only under trees tall enough to see it
    const castKm = (TREE_KM * f.exag * T.pxKm) / CAST_PX;
    gl.uniform1f(u.uCastKm, castKm);
    bindGrids(trees);
    if (cast) {
      gl.uniform1f(u.uCastK, cast);
      gl.uniform1f(u.uCut, 0.02);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-1, -2);
    } else {
      // smooth outlines come from multisampling where the canvas has it
      gl.uniform1f(u.uCut, trees.samples ? 0.05 : 0.5);
      if (trees.samples) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(a.aPos);
    gl.vertexAttribPointer(a.aPos, 2, gl.FLOAT, false, 0, 0);
    for (const k of ["aAt", "aTree", "aCol"]) {
      gl.enableVertexAttribArray(a[k]);
      gl.vertexAttribDivisor(a[k], 1);
    }
    for (const { tile, count, keep, wide, near } of T.list) {
      if (cast && near > castKm) continue;
      if (!count) continue;
      if (!tile.gpu) {
        // the page keeps the measured trees, not what is made of them
        tile.gpu = buffer(gl, gl.ARRAY_BUFFER, tile.data);
        tile.data = null;
      } else if (tile.add) {
        // levels that came in since: a buffer for all of them, the trees it
        // had copied over on the graphics card, only the new ones sent
        const was = tile.gpu, kept = tile.n * TREE_STRIDE - tile.add.length;
        tile.gpu = gl.createBuffer();
        gl.bindBuffer(gl.COPY_READ_BUFFER, was);
        gl.bindBuffer(gl.ARRAY_BUFFER, tile.gpu);
        gl.bufferData(gl.ARRAY_BUFFER, tile.n * TREE_STRIDE, gl.STATIC_DRAW);
        gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.ARRAY_BUFFER, 0, 0, kept);
        gl.bufferSubData(gl.ARRAY_BUFFER, kept, tile.add);
        gl.deleteBuffer(was);
        tile.add = null;
      } else gl.bindBuffer(gl.ARRAY_BUFFER, tile.gpu);
      gl.vertexAttribPointer(a.aAt, 3, gl.FLOAT, false, TREE_STRIDE, 0);
      gl.vertexAttribPointer(a.aTree, 4, gl.UNSIGNED_BYTE, true, TREE_STRIDE, 12);
      gl.vertexAttribPointer(a.aCol, 4, gl.UNSIGNED_BYTE, true, TREE_STRIDE, 16);
      gl.uniform2f(u.uKeep, keep, wide);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }
    for (const k of ["aAt", "aTree", "aCol"]) {
      gl.vertexAttribDivisor(a[k], 0);
      gl.disableVertexAttribArray(a[k]);
    }
    gl.disableVertexAttribArray(a.aPos);
    if (cast) {
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    } else if (trees.samples) gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
  }

  // the inversion layer (inversion.js): the program is compiled the first
  // time there is one to draw; west = its western limit in grid km
  function setInversion(d) {
    if (d && !mist) mist = { prog: late("inversion"), west: 0 };
    if (d) mist.west = d.west;
  }

  function drawInversion(f, L) {
    const I = f.inversion;
    const p = mist.prog;
    const u = p.u;
    const [x0, n0, cell] = wide.g.geo;
    const [w, h] = wide.g.size;
    gl.useProgram(p.p);
    gl.uniformMatrix4fv(u.uMVP, false, f.mvp);
    gl.uniform1f(u.uExag, f.exag);
    gl.uniform3fv(u.uEye, f.eye);
    gl.uniform1f(u.uTopKm, I.topKm);
    gl.uniform4f(u.uBox, x0, n0 - (h - 1) * cell, x0 + (w - 1) * cell, n0);
    gl.uniform1f(u.uWest, mist.west);
    gl.uniform1f(u.uSigma, I.sigma);
    gl.uniform1f(u.uHaze, I.kind === "haze" ? 1 : 0);
    gl.uniform2fv(u.uDrift, f.drift || ZERO2);
    gl.uniform3fv(u.uSun, L.sun);
    gl.uniform1f(u.uSunK, L.sunK);
    gl.uniform3fv(u.uAmb, L.amb);
    setHaze(u, f, L);
    bindGrids(p);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(p.a.aPos);
    gl.vertexAttribPointer(p.a.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(p.a.aPos);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  // town lights (lights.js lampPoints): the program is compiled when they
  // first arrive; null or an empty list removes the points
  function setLamps(data) {
    if (lamps && lamps.vbo) gl.deleteBuffer(lamps.vbo);
    if (lamps) lamps.vbo = null;
    if (!data || !data.length) return;
    if (!lamps) lamps = { prog: late("lamps"), vbo: null, n: 0 };
    lamps.vbo = buffer(gl, gl.ARRAY_BUFFER, data);
    lamps.n = data.length / 5;
  }

  // added light, hidden by the terrain in front, writing no depth
  function drawLamps(f) {
    if (!lamps || !lamps.vbo || !(f.lamps > 0)) return;
    const { p, u, a } = lamps.prog;
    gl.useProgram(p);
    gl.uniformMatrix4fv(u.uMVP, false, f.mvp);
    gl.uniform1f(u.uExag, f.exag);
    gl.uniform3fv(u.uEye, f.eye);
    gl.uniform1f(u.uK, f.lamps);
    gl.uniform1f(u.uScale, Math.min(2, Math.max(1, vh / 900)));
    gl.uniform2fv(u.uFogK, f.fogK);
    const I = mist && f.inversion;
    gl.uniform4f(u.uMist, ...(I ? [I.topKm, I.sigma, mist.west] : [0, 0, 0]), vh / 2 / Math.tan((f.fovY || 1) / 2));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.depthMask(false);
    gl.bindBuffer(gl.ARRAY_BUFFER, lamps.vbo);
    gl.enableVertexAttribArray(a.aPos);
    gl.vertexAttribPointer(a.aPos, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(a.aLamp);
    gl.vertexAttribPointer(a.aLamp, 2, gl.FLOAT, false, 20, 12);
    gl.drawArrays(gl.POINTS, 0, lamps.n);
    gl.disableVertexAttribArray(a.aPos);
    gl.disableVertexAttribArray(a.aLamp);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  // light, haze and camera for what stands or lies on the ground
  function bindScene(prog, f, L) {
    const { p, u } = prog;
    gl.useProgram(p);
    gl.uniformMatrix4fv(u.uMVP, false, f.mvp);
    gl.uniform1f(u.uExag, f.exag);
    gl.uniform3fv(u.uEye, f.eye);
    gl.uniform3fv(u.uLight, L.dir);
    gl.uniform3fv(u.uShadowW, L.shadowW);
    sunOn(u, L);
    gl.uniform3fv(u.uAmb, L.amb);
    gl.uniform1f(u.uLin, L.lin || 0);
    setHaze(u, f, L);
    bindGrids(prog);
  }
  // one buffer entry per instance for these attributes: [name, size, type, offset]
  function instanced(a, list, stride, draw) {
    for (const [k, size, type, off] of list) {
      gl.enableVertexAttribArray(a[k]);
      gl.vertexAttribPointer(a[k], size, type, type !== gl.FLOAT, stride, off);
      gl.vertexAttribDivisor(a[k], 1);
    }
    draw();
    for (const [k] of list) {
      gl.vertexAttribDivisor(a[k], 0);
      gl.disableVertexAttribArray(a[k]);
    }
  }

  // the streets (town.js roadData): the program is compiled when they arrive;
  // null drops them
  function setRoads(data) {
    if (roads && roads.vbo) gl.deleteBuffer(roads.vbo);
    if (roads) roads.vbo = null;
    if (!data || !data.length) return;
    if (!roads) roads = { prog: late("roads"), vbo: null, n: 0 };
    roads.vbo = buffer(gl, gl.ARRAY_BUFFER, data);
    roads.n = data.length / ROAD_FLOATS;
  }
  function drawRoads(f, L) {
    const { u, a } = roads.prog;
    bindScene(roads.prog, f, L);
    gl.uniform2f(u.uView, vw / 2, vh / 2);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(a.aCorner);
    gl.vertexAttribPointer(a.aCorner, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, roads.vbo);
    instanced(a, [["aFrom", 3, gl.FLOAT, 0], ["aTo", 3, gl.FLOAT, 12], ["aHalf", 1, gl.FLOAT, 24]], 4 * ROAD_FLOATS, () => gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, roads.n));
    gl.disableVertexAttribArray(a.aCorner);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  // the houses of the tiles in the picture (town.js createTown, trees.js pick)
  function drawHomes(f, L) {
    if (!homes) homes = { prog: late("homes"), vbo: buffer(gl, gl.ARRAY_BUFFER, HOUSE_VERTS) };
    const { u, a } = homes.prog;
    bindScene(homes.prog, f, L);
    gl.uniform1f(u.uRoofSnow, f.roofSnow || 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, homes.vbo);
    gl.enableVertexAttribArray(a.aPart);
    gl.vertexAttribPointer(a.aPart, 4, gl.FLOAT, false, 0, 0);
    for (const t of f.trees.list) {
      if (!t.homes) continue;
      const h = t.tile.homes;
      if (!h.gpu) {
        h.gpu = buffer(gl, gl.ARRAY_BUFFER, h.data);
        h.data = null;
      } else gl.bindBuffer(gl.ARRAY_BUFFER, h.gpu);
      gl.uniform2f(u.uKeep, t.homesKeep, 1);
      const verts = t.whole ? HOUSE_VERTS.length / 4 : HOUSE_FAR;
      instanced(a, [["aAt", 3, gl.FLOAT, 0], ["aSize", 4, gl.UNSIGNED_BYTE, 12], ["aKind", 4, gl.UNSIGNED_BYTE, 16]], HOUSE_STRIDE, () => gl.drawArraysInstanced(gl.TRIANGLES, 0, verts, t.homes));
    }
    gl.disableVertexAttribArray(a.aPart);
  }

  // the haze, for a program that holds HAZE (shaders.js)
  function setHaze(u, f, L) {
    gl.uniform3fv(u.uFog, L.fog);
    gl.uniform2fv(u.uFogK, f.fogK);
    gl.uniformMatrix3fv(u.uFogDir, false, L.fogDir || NO_DIR);
    gl.uniform2fv(u.uFogSun, L.fogSun || ZERO2);
    gl.uniform2fv(u.uThin, thinAir(f.eye[1] / f.exag));
  }

  // the sky glow over towns for a program that holds TOWN_GLSL
  function setTownGlow(u, f) {
    const t = f.town;
    gl.uniform1f(u.uTownK, t ? t.k : 0);
    if (t) gl.uniform1fv(u.uTownAz, t.az);
  }

  function drawStars(f) {
    const p = stars.prog;
    gl.useProgram(p.p);
    setTownGlow(p.u, f);
    gl.uniformMatrix4fv(p.u.uMVP, false, f.mvp);
    gl.uniform3fv(p.u.uEye, f.eye);
    gl.uniformMatrix3fv(p.u.uStarRot, false, f.starRot);
    gl.uniform1f(p.u.uLim, f.starLim);
    gl.uniform1f(p.u.uDim, f.starDim);
    gl.uniform1f(p.u.uScale, Math.min(2.5, Math.max(1, vh / 900)));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.enableVertexAttribArray(p.a.aDir);
    gl.enableVertexAttribArray(p.a.aMag);
    gl.enableVertexAttribArray(p.a.aBv);
    for (const [vbo, n] of [[stars.vbo, stars.n], [stars.pvbo, stars.pn]]) {
      if (!n) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.vertexAttribPointer(p.a.aDir, 3, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(p.a.aMag, 1, gl.FLOAT, false, 20, 12);
      gl.vertexAttribPointer(p.a.aBv, 1, gl.FLOAT, false, 20, 16);
      gl.drawArrays(gl.POINTS, 0, n);
    }
    gl.disableVertexAttribArray(p.a.aDir);
    gl.disableVertexAttribArray(p.a.aMag);
    gl.disableVertexAttribArray(p.a.aBv);
    gl.disable(gl.BLEND);
  }

  function setRoute(data) {
    if (route) gl.deleteBuffer(route.vbo);
    route = { vbo: buffer(gl, gl.ARRAY_BUFFER, data), count: data.length / 6 };
  }

  // detail texture over the core (detail.js plan; img is an ImageBitmap) or
  // null to drop it
  function setDetail(d) {
    if (detail) gl.deleteTexture(detail.tex);
    detail = null;
    if (!d) return;
    const p = d.params;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    for (const [k, v] of p.pixelStore) gl.pixelStorei(k, v);
    gl.texImage2D(gl.TEXTURE_2D, 0, p.internalFormat, p.format, p.type, d.img);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
    if (d.plan.generateMipmap) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, p.minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, p.magFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, p.wrapS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, p.wrapT);
    const an = d.plan.anisotropy > 0 && gl.getExtension("EXT_texture_filter_anisotropic");
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, d.plan.anisotropy);
    detail = { tex, rect: d.rect, fade: d.fade || [20, 70] };
  }

  // the fine core mesh (tier 3): geometry, and its heights t (two bytes a
  // cell) for the trees to stand on; shading keeps the 75 m core texture,
  // which the detail residual was baked against
  function setFine(built, t = null) {
    if (fine) {
      gl.deleteBuffer(fine.vbo);
      gl.deleteBuffer(fine.ibo);
      if (fine.tex) gl.deleteTexture(fine.tex);
    }
    fine = built ? { ...geometry(gl, built), tex: t && texture(gl, t, 2), g: t && gridUniforms(t) } : null;
  }

  // live weather: the precipitation texture (wx.precipTexture), where it sits
  // (wx.texGeo) and the curtain instances (wx.curtains); null removes it
  function setWeather(d) {
    if (wx) {
      if (wx.tex) gl.deleteTexture(wx.tex);
      if (wx.inst) gl.deleteBuffer(wx.inst);
    }
    if (!d || !d.tex) {
      wx = wx && { progs: wx.progs, off: true };
      return;
    }
    weatherProgs();
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, d.tex.w, d.tex.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, d.tex.px);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const c = d.curtains || [];
    const inst = new Float32Array(c.length * 4);
    c.forEach((k, i) => inst.set([k.x, k.n, k.d, k.kind], i * 4));
    const g = d.geo;
    wx = { progs: wx.progs, tex, size: [d.tex.w, d.tex.h], geo: g, box: [g[0], g[1] - d.tex.h * g[3], g[0] + d.tex.w * g[2], g[1]], inst: c.length ? buffer(gl, gl.ARRAY_BUFFER, inst) : null, count: c.length, cell: Math.max(g[2], g[3]) * (d.block || 1) };
  }

  function weatherProgs() {
    if (!wx || !wx.progs) {
      const out = {};
      for (const n of WX_PROGRAMS) out[n] = late(n);
      wx = { progs: out, off: true };
    }
  }

  // where the clouds are: the satellite cover texture (sat.satTexture) and
  // its box in grid km (sat.satBox); null removes it
  function setClouds(d) {
    if (sat) gl.deleteTexture(sat.tex);
    sat = null;
    if (!d) return;
    weatherProgs();
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, d.tex.w, d.tex.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, d.tex.px);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    sat = { tex, box: d.box, detail: d.detail, grid: d.grid };
  }

  // the satellite's uniforms; its texture sits on unit 10
  function bindClouds(u, on) {
    gl.uniform1f(u.uSatOn, on ? 1 : 0);
    // the sampler always points at its own unit
    gl.uniform1i(u.uSat, 10);
    if (!sat) return;
    gl.activeTexture(gl.TEXTURE10);
    gl.bindTexture(gl.TEXTURE_2D, sat.tex);
  }

  // snow on the ground: the SNODAS depth texture (snow.snowTexture) and
  // where it sits (snow.snowGeo); null removes it
  function setSnow(d) {
    if (snow) gl.deleteTexture(snow.tex);
    snow = null;
    if (!d || !d.tex) return;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, d.tex.w, d.tex.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, d.tex.px);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    snow = { tex, geo: d.geo, size: [d.tex.w, d.tex.h] };
  }

  // active fires: the two-channel footprint texture (fires.fireTexture) and
  // where it sits; null removes it
  function setFires(d) {
    if (fires) gl.deleteTexture(fires.tex);
    fires = null;
    if (!d) return;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, d.w, d.h, 0, gl.RG, gl.UNSIGNED_BYTE, d.px);
    // mipmaps: distant footprints average instead of shimmering
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    fires = { tex, box: d.geo };
  }

  // what the recorded days draw (record.js layer), handed over by the time
  // machine when it is first opened
  function setRecord(layer) {
    if (!record) record = layer({ gl, link: (src) => link(gl, "", src), check: (l, attribs) => check(gl, l, attribs), setHaze });
  }
  const setFront = (f) => record && record.setFires(f);

  // the picture of the ground's colour (shaders.js) and what the month does
  // to it: { img, season }; null removes it
  function setLand(d) {
    if (land) gl.deleteTexture(land.tex);
    land = null;
    if (!d) return;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, d.img);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    land = { tex, season: d.season };
  }

  // the wide height mesh alone, for the depth picture of the clouds
  let fNow = null;
  function drawWide(p, h) {
    gl.bindBuffer(gl.ARRAY_BUFFER, wide.vbo);
    gl.enableVertexAttribArray(p.a.aPos);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wide.ibo);
    for (const c of chunksFor(wide.list, fNow, h)) {
      gl.vertexAttribPointer(p.a.aPos, 3, gl.FLOAT, false, 12, c.first * 12);
      gl.drawElements(gl.TRIANGLES, c.count, gl.UNSIGNED_SHORT, c.off);
    }
    gl.disableVertexAttribArray(p.a.aPos);
  }

  function drawDeck(f, L, W) {
    const d = wx.progs.deck;
    gl.useProgram(d.p);
    gl.uniformMatrix4fv(d.u.uMVP, false, f.mvp);
    gl.uniform1f(d.u.uExag, f.exag);
    gl.uniform1f(d.u.uDeckKm, W.deckKm);
    gl.uniform4fv(d.u.uBox, sat ? sat.box : wx.box);
    bindClouds(d.u, sat);
    gl.uniform1f(d.u.uSatDetail, sat && sat.detail ? 1 : 0);
    const grid = sat && sat.grid;
    gl.uniform1f(d.u.uGrid, grid ? 1 : 0);
    gl.uniform3fv(d.u.uEye, f.eye);
    gl.uniform1f(d.u.uCover, W.cover);
    gl.uniform2fv(d.u.uDrift, f.drift || ZERO2);
    // the tops stand in the open sun, the base sees what comes through
    const over = f.eye[1] >= W.deckKm * f.exag;
    gl.uniform3fv(d.u.uSun, (over && L.sunOpen) || L.sun);
    gl.uniform3fv(d.u.uLight, L.dir);
    gl.uniform3fv(d.u.uAmb, (over && L.ambOpen) || L.amb);
    setHaze(d.u, f, L);
    gl.uniform1f(d.u.uBelow, over ? 0 : 1);
    gl.uniform1f(d.u.uNear, nearDeck(f.eye[1] / f.exag - W.deckKm));
    // the grid's sheet follows its cloud up and down: a mesh, not one quad
    if (grid && !sheet) {
      const v = [], ix = [];
      for (let j = 0; j <= SHEET_CELLS; j++) for (let i = 0; i <= SHEET_CELLS; i++) v.push(i / SHEET_CELLS, j / SHEET_CELLS);
      for (let j = 0; j < SHEET_CELLS; j++) for (let i = 0; i < SHEET_CELLS; i++) {
        const a = j * (SHEET_CELLS + 1) + i, b = a + SHEET_CELLS + 1;
        ix.push(a, a + 1, b, a + 1, b + 1, b);
      }
      sheet = { vbo: buffer(gl, gl.ARRAY_BUFFER, new Float32Array(v)), ibo: buffer(gl, gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ix)) };
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, grid ? sheet.vbo : quad);
    gl.enableVertexAttribArray(d.a.aPos);
    gl.vertexAttribPointer(d.a.aPos, 2, gl.FLOAT, false, 0, 0);
    if (grid) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sheet.ibo);
      gl.drawElements(gl.TRIANGLES, SHEET_CELLS * SHEET_CELLS * 6, gl.UNSIGNED_SHORT, 0);
    } else gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(d.a.aPos);
  }

  function drawRain(f, L, W) {
    const r = wx.progs.rain;
    gl.useProgram(r.p);
    gl.uniformMatrix4fv(r.u.uMVP, false, f.mvp);
    gl.uniform1f(r.u.uExag, f.exag);
    gl.uniform3fv(r.u.uEye, f.eye);
    gl.uniform1f(r.u.uTopKm, W.topKm || 0);
    gl.uniform1f(r.u.uWidth, wx.cell * 0.75);
    gl.uniform2fv(r.u.uSlant, W.slant || ZERO2);
    gl.uniform1f(r.u.uTime, f.time || 0);
    gl.uniform1f(r.u.uSnowKm, W.snowKm || f.snowKm);
    gl.uniform3fv(r.u.uSun, L.sun);
    gl.uniform3fv(r.u.uAmb, L.amb);
    setHaze(r.u, f, L);
    bindGrids(r);
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.enableVertexAttribArray(r.a.aCorner);
    gl.vertexAttribPointer(r.a.aCorner, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, wx.inst);
    gl.enableVertexAttribArray(r.a.aInst);
    gl.vertexAttribPointer(r.a.aInst, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(r.a.aInst, 1);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, wx.count);
    gl.vertexAttribDivisor(r.a.aInst, 0);
    gl.disableVertexAttribArray(r.a.aInst);
    gl.disableVertexAttribArray(r.a.aCorner);
  }

  // translucent weather after the opaque scene: no depth writes; the sheet
  // and the curtains are ordered by which side of the sheet the eye is on
  function drawWeather(f, L, solid) {
    const W = f.wx;
    if (!W || !wx || (wx.off && !sat)) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    // a forecast-only base (floor) is a lower bound: the real cloud may be
    // far higher, so that sheet is never drawn from above the eye
    const deck = !solid && (sat || !wx.off) && W.deckKm > 0 && W.cover > 0 && !(W.floor && f.eye[1] > W.deckKm * f.exag);
    const rain = !wx.off && wx.count > 0 && W.rain !== false;
    const above = deck && f.eye[1] > W.deckKm * f.exag;
    if (deck && !above) drawDeck(f, L, W);
    if (rain) drawRain(f, L, W);
    if (deck && above) drawDeck(f, L, W);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  function free() {
    while (dead.length) {
      const m = dead.pop();
      gl.deleteTexture(m.tex);
      if (m.shadow) gl.deleteTexture(m.shadow);
      for (const part of m.town ? [m, m.town] : [m]) {
        gl.deleteBuffer(part.vbo);
        gl.deleteBuffer(part.ibo);
      }
    }
  }

  function bindGrids(pr) {
    const u = pr.u;
    const set = (n, m, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, m.tex);
      gl.uniform1i(u["u" + n], unit);
      gl.uniform3fv(u["u" + n + "Geo"], m.g.geo);
      gl.uniform2fv(u["u" + n + "Size"], m.g.size);
      gl.uniform2fv(u["u" + n + "Range"], m.g.range);
    };
    set("W", wide, 0);
    set("C", core || wide, 1);
    gl.uniform4fv(u.uCTown, (core || wide).g.town);
    gl.uniform2fv(u.uCAtlas, (core || wide).g.atlas);
    gl.uniform1f(u.uHasCore, core ? 1 : 0);
    // the fine heights, for a program that reads them (the trees)
    if (u.uHasFine) {
      if (fine && fine.tex) set("F", fine, 12);
      gl.uniform1f(u.uHasFine, fine && fine.tex ? 1 : 0);
    }
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, wide.shadow);
    gl.uniform1i(u.uSW, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, (core || wide).shadow);
    gl.uniform1i(u.uSC, 3);
  }

  // the atmosphere's uniforms (sky.js): its table goes up once per bake, on a
  // unit the other passes leave alone
  function drawAtmosphere(u, A, f) {
    gl.uniform1f(u.uAtmW, A ? A.w : 0);
    if (!A) return;
    gl.activeTexture(gl.TEXTURE7);
    if (!atm) {
      atm = { tex: gl.createTexture(), table: null };
      gl.bindTexture(gl.TEXTURE_2D, atm.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D, atm.tex);
    if (atm.table !== A.table) {
      atm.table = A.table;
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16F, A.table.w, A.table.h * 2, 0, gl.RGB, gl.FLOAT, A.table.data);
    }
    gl.uniform1i(u.uAtm, 7);
    gl.uniform2f(u.uAtmSize, A.table.w, A.table.h);
    gl.uniform1f(u.uAtmE, A.exposure);
    gl.uniform1f(u.uLow, A.low);
    gl.uniform1f(u.uMieK, A.mieK);
    gl.uniform3fv(u.uSmokeTint, A.smokeTint || WHITE);
    gl.uniform3fv(u.uAtmSun, A.sunDir);
    gl.uniformMatrix3fv(u.uTintZ, false, A.tintZ || IDENTITY);
    gl.uniformMatrix3fv(u.uTintH, false, A.tintH || IDENTITY);
    gl.uniform3fv(u.uDisc, A.disc);
    // the sun is about as wide as the moon, 0.53 degrees
    gl.uniform2f(u.uDiscR, discRad(f.fovY || 1, vh), pixelRad(f.fovY || 1, vh));
  }

  // the sky lies at the far end of the depth range: only where nothing else is
  function drawSky(f, L) {
    const s = progs.sky;
    gl.useProgram(s.p);
    setTownGlow(s.u, f);
    gl.uniformMatrix4fv(s.u.uInvVP, false, f.inv);
    gl.uniform3fv(s.u.uEye, f.eye);
    gl.uniform1f(s.u.uExag, f.exag);
    setHaze(s.u, f, L);
    gl.uniform3fv(s.u.uSun, L.sun);
    gl.uniform3fv(s.u.uAmb, L.amb);
    gl.uniform1f(s.u.uLin, L.lin || 0);
    gl.uniform3fv(s.u.uZenith, L.zenith);
    gl.uniform3fv(s.u.uHorizon, L.horizon);
    gl.uniform3fv(s.u.uLight, L.dir);
    gl.uniform3fv(s.u.uSunCol, L.sunDisc);
    // the sun's lobe only: the moon is its own true-size disc (moon.js)
    gl.uniform1f(s.u.uSunK, L.sunK * (L.sunShare ?? 1));
    gl.uniform3fv(s.u.uGlowCol, L.glowCol);
    gl.uniform1f(s.u.uGlow, L.glow);
    const M = L.moonCol ? L : NO_MOON;
    const fy = f.fovY || 1;
    gl.uniform3fv(s.u.uMoon, M.moonDir);
    gl.uniform3fv(s.u.uMoonSun, M.moonSun);
    gl.uniform3fv(s.u.uMoonCol, M.moonCol);
    gl.uniform1f(s.u.uMoonHalo, M.moonHalo);
    gl.uniform2f(s.u.uMoonR, discRad(fy, vh), pixelRad(fy, vh));
    // a storm that stood overhead is a recorded one: record.js draws it
    gl.uniform3fv(s.u.uAurora, (!L.auroraKm && L.aurora) || NO_AURORA);
    drawAtmosphere(s.u, L.atm, f);
    gl.bindBuffer(gl.ARRAY_BUFFER, sky);
    gl.enableVertexAttribArray(s.a.aPos);
    gl.vertexAttribPointer(s.a.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disableVertexAttribArray(s.a.aPos);
    // before the stars, which write their depth
    if (record) record.sky(f, L);
    if (milky && f.mwK > 0) drawMilkyWay(f);
    if (stars && f.starRot && f.starLim > -1.5) drawStars(f);
  }

  // f: frame from compose(); L: light from light.js
  // f.scale: the share of the canvas's pixels to use, from its lower left corner
  // (world.js stretches that part over the page while the view moves)
  function draw(f, L) {
    vw = Math.round(gl.drawingBufferWidth * (f.scale || 1));
    vh = Math.round(gl.drawingBufferHeight * (f.scale || 1));
    fNow = f;
    const solid = !!volumes && !!wide && volumes.prepare(f, L, f.clouds, hooks);
    shading = solid;
    gl.viewport(0, 0, vw, vh);
    gl.clearColor(L.horizon[0], L.horizon[1], L.horizon[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    if (!wide) return drawSky(f, L);
    // front to back: the ground behind a tree and the sky behind the ground
    // are then not shaded at all
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    const T = land && f.trees && f.trees.list.length ? f.trees : null;
    if (f.trees && f.trees.gone) dropTiles(f.trees.gone);
    if (T) drawTrees(f, L, 0);
    const p = progs.surface;
    const u = p.u;
    gl.useProgram(p.p);
    gl.uniformMatrix4fv(u.uMVP, false, f.mvp);
    gl.uniform3fv(u.uEye, f.eye);
    gl.uniform1f(u.uExag, f.exag);
    gl.uniform3fv(u.uLight, L.dir);
    gl.uniform3fv(u.uShadowW, L.shadowW);
    gl.uniform3fv(u.uAmb, L.amb);
    gl.uniform1f(u.uLin, L.lin || 0);
    setHaze(u, f, L);
    gl.uniform3fv(u.uInk, L.ink);
    gl.uniform1f(u.uInkK, L.inkK);
    gl.uniform1f(u.uSnowKm, f.snowKm);
    gl.uniform1f(u.uGlow, L.glow);
    gl.uniform3fv(u.uGlowCol, L.glowCol);
    gl.uniform1f(u.uContour, f.contour);
    gl.uniform2fv(u.uDrift, f.drift || ZERO2);
    gl.uniform1f(u.uCloud, L.cloud || 0);
    gl.uniform1f(u.uValley, L.valley || 0);
    const radarOn = f.wx && wx && !wx.off;
    const W = f.wx && wx && (!wx.off || sat) ? f.wx : null;
    gl.uniform1f(u.uCover, W ? W.cover : -1);
    // with cloud shadows on the ground the sun is given as in the open; without
    // them it is the mean under the cloud
    gl.uniform3fv(u.uSun, ((W || solid) && L.sunOpen) || L.sun);
    gl.uniform3fv(u.uAmbOpen, (W && L.ambOpen) || L.amb);
    // satellite cloud shadows above the lowest tier, and from the grid's sheet
    bindClouds(u, W && sat && (sat.detail || sat.grid));
    if (sat) gl.uniform4fv(u.uSatBox, sat.box);
    gl.uniform1f(u.uDeckKm, W && W.deckKm ? W.deckKm : 0);
    gl.uniform1f(u.uShadeOn, solid ? 1 : 0);
    if (solid) volumes.bindShade(u, 13);
    else gl.uniform1i(u.uShadeMap, 13);
    gl.uniform1f(u.uWxOn, radarOn ? 1 : 0);
    if (radarOn) {
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, wx.tex);
      gl.uniform1i(u.uWx, 4);
      gl.uniform4fv(u.uWxGeo, wx.geo);
      gl.uniform2fv(u.uWxSize, wx.size);
    }
    // snow: grid mode only with its texture; the fit needs none
    const S = f.snow && (f.snow.mode === 2 || (f.snow.mode === 1 && snow)) ? f.snow : null;
    gl.uniform1f(u.uSnowMode, S ? S.mode : 0);
    if (S && S.mode === 1) {
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, snow.tex);
      gl.uniform1i(u.uSnowTex, 6);
      gl.uniform4fv(u.uSnowGeo, snow.geo);
      gl.uniform2fv(u.uSnowSize, snow.size);
    } else if (S) {
      gl.uniform3f(u.uSnowFit, S.fit[0], S.fit[1], S.crest);
    }
    const F = fires && f.fire;
    gl.uniform1f(u.uFireOn, F ? 1 : 0);
    if (F) {
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, fires.tex);
      gl.uniform1i(u.uFire, 9);
      gl.uniform4fv(u.uFireBox, fires.box);
      gl.uniform1f(u.uFireNight, F.night);
    }
    bindLand(u, f);
    bindGrids(p);
    gl.uniform1f(u.uDetailAmt, detail && core ? 1 : 0);
    gl.uniform1f(u.uMicro, f.micro ? 1 : 0);
    if (detail && core) {
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, detail.tex);
      gl.uniform1i(u.uDetail, 5);
      gl.uniform4fv(u.uDetailRect, detail.rect);
      gl.uniform2fv(u.uDetailFade, detail.fade);
    }
    for (const m of core ? [fine && f.fine !== false ? fine : core, ...(core.town ? [core.town] : []), wide] : [wide]) {
      gl.uniform1f(u.uLower, m === wide && core ? 0.09 : 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
      gl.enableVertexAttribArray(p.a.aPos);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo);
      for (const c of chunksFor(m.list, f, gl.drawingBufferHeight, m === wide && core ? core.under : null)) {
        gl.vertexAttribPointer(p.a.aPos, 3, gl.FLOAT, false, 12, c.first * 12);
        gl.drawElements(gl.TRIANGLES, c.count, gl.UNSIGNED_SHORT, c.off);
      }
    }
    gl.disableVertexAttribArray(p.a.aPos);
    drawSky(f, L);
    if (water) drawWater(f, L);
    // the trees' shadows on the ground: only as strong as the direct sun
    const cast = Math.min(1, L.sunK) * 0.5;
    if (T && cast > 0.05) drawTrees(f, L, cast);
    // houses after the streets they stand on, so these never show through
    if (roads && roads.vbo && f.roads) drawRoads(f, L);
    if (T && T.homes) drawHomes(f, L);
    // over the ground and the water, under the route line
    if (mist && f.inversion) drawInversion(f, L);
    drawLamps(f);

    if (route && f.route > 0) {
      const r = progs.route;
      gl.useProgram(r.p);
      gl.uniformMatrix4fv(r.u.uMVP, false, f.mvp);
      gl.uniform1f(r.u.uExag, f.exag);
      gl.uniform3fv(r.u.uRouteCol, L.route);
      gl.uniform1f(r.u.uProgress, f.routeProgress);
      gl.bindBuffer(gl.ARRAY_BUFFER, route.vbo);
      gl.enableVertexAttribArray(r.a.aPos);
      gl.vertexAttribPointer(r.a.aPos, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(r.a.aK);
      gl.vertexAttribPointer(r.a.aK, 1, gl.FLOAT, false, 24, 12);
      gl.enableVertexAttribArray(r.a.aOff);
      gl.vertexAttribPointer(r.a.aOff, 2, gl.FLOAT, false, 24, 16);
      const px = ((Math.tan((f.fovY || 1) / 2) * 2) / vh) * Math.min(2, Math.max(1, vh / 900));
      gl.uniform2f(r.u.uWide, ROUTE_PX[0] * px, ROUTE_PX[1] * px);
      // what a ridge or a wood hides shows faintly through it, or the way falls
      // into loose pieces
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.depthFunc(gl.GREATER);
      gl.uniform1f(r.u.uSeen, 0.35);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, route.count);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.uniform1f(r.u.uSeen, 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, route.count);
      gl.disableVertexAttribArray(r.a.aPos);
      gl.disableVertexAttribArray(r.a.aK);
      gl.disableVertexAttribArray(r.a.aOff);
    }
    if (solid) volumes.over(f.clouds.only);
    drawWeather(f, L, solid);
    // before the clouds, which hang behind the fires and over them
    if (record) record.over(f, L);
  }

  const px = new Uint8Array(4);
  function sync() {
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  }

  // the mean colour (0 to 255) of a row of drawn pixels, y from the bottom.
  // Copied into a buffer behind a fence, so no frame waits for the graphics
  // card: the check it returns gives the colour once the copy is done, null
  // before. One read at a time; a new one drops the last
  let reading = null;
  const unread = () => {
    if (reading) {
      gl.deleteBuffer(reading.buf);
      gl.deleteSync(reading.fence);
    }
    reading = null;
  };
  function rowColor(x, y, w) {
    unread();
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, 4 * w, gl.STREAM_READ);
    gl.readPixels(x, y, w, 1, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const mine = (reading = { buf, fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) });
    gl.flush();
    return () => {
      if (reading !== mine || gl.getSyncParameter(mine.fence, gl.SYNC_STATUS) !== gl.SIGNALED) return null;
      const row = new Uint8Array(4 * w), sum = [0, 0, 0];
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, row);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      unread();
      row.forEach((v, i) => { if (i % 4 < 3) sum[i % 4] += v / w; });
      return sum.map(Math.round);
    };
  }

  function dispose() {
    unread();
    if (wide) dead.push(wide);
    if (core) dead.push(core);
    wide = core = null;
    free();
    if (route) gl.deleteBuffer(route.vbo);
    route = null;
    if (lamps) {
      setLamps(null);
      gl.deleteProgram(lamps.prog.p);
      lamps = null;
    }
    if (water) {
      dropMesh(water.lakes);
      dropMesh(water.rivers);
      gl.deleteProgram(water.lake.p);
      gl.deleteProgram(water.river.p);
      water = null;
    }
    if (stars) {
      gl.deleteBuffer(stars.vbo);
      if (stars.pvbo) gl.deleteBuffer(stars.pvbo);
      gl.deleteProgram(stars.prog.p);
      stars = null;
    }
    setMilkyWay(null);
    if (volumes) volumes.dispose();
    volumes = null;
    gl.deleteBuffer(sky);
    if (atm) gl.deleteTexture(atm.tex);
    atm = null;
    gl.deleteBuffer(quad);
    if (sheet) {
      gl.deleteBuffer(sheet.vbo);
      gl.deleteBuffer(sheet.ibo);
    }
    gl.deleteBuffer(corners);
    for (const k in progs) gl.deleteProgram(progs[k].p);
    for (const l of [...soon.values(), ...built.values()]) if (l.p) gl.deleteProgram(l.p);
    soon.clear();
    built.clear();
    setDetail(null);
    setFine(null);
    setSnow(null);
    setClouds(null);
    setFires(null);
    if (record) record.free();
    record = null;
    if (mist) gl.deleteProgram(mist.prog.p);
    mist = null;
    setRoads(null);
    if (roads) gl.deleteProgram(roads.prog.p);
    roads = null;
    if (homes) {
      gl.deleteBuffer(homes.vbo);
      gl.deleteProgram(homes.prog.p);
    }
    homes = null;
    if (trees) gl.deleteProgram(trees.p);
    trees = null;
    setLand(null);
    if (wx) {
      setWeather(null);
      for (const k in wx.progs) gl.deleteProgram(wx.progs[k].p);
      wx = null;
    }
  }

  // oom: did an upload run out of GPU memory? Reads (and clears) the error
  // queue; called only after uploads, never per frame
  function oom() {
    let hit = false;
    for (let i = 0, e = gl.getError(); e !== gl.NO_ERROR && i < 16; i++, e = gl.getError()) if (e === gl.OUT_OF_MEMORY) hit = true;
    return hit;
  }

  return { compile, compiled, dropTiles, setRoads, setGrid, setLights, setRoute, setStars, setPlanets, setWater, setWeather, setSnow, setClouds, setDetail, setFine, setFires, setRecord, setFront, setInversion, setWaterLook, setMilkyWay, setLamps, setLand, addVolumes, checkVolumes, setVolumes, oom, draw, sync, rowColor, dispose, has: () => ({ wide: !!wide, core: !!core, route: !!route, wx: !!(wx && !wx.off), detail: !!detail, fine: !!fine }) };
}
