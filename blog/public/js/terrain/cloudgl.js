// The card's side of the volumes in clouds.js. Everything here works on small
// pictures of its own: noise once, the light volume and the ground shadows when
// the sun or the wind has moved them, the marched picture when the view or they
// have changed. gl.js calls prepare() before it draws and over() after.

import { header } from "./shaders.js";
import { same } from "./anim.js";
import { cloudSource, cloudLight, carried, between, nearest, NOISE_N, LIGHT_Z, FINE_N, DETAIL_N, TOWN_LIT } from "./clouds.js";

export const CLOUD_PROGRAMS = ["noise", "fine", "detail", "light", "shade", "depth", "march", "over"].map((n) => "cloud-" + n);
export const cloudProgram = (name, steps, near) => {
  const { vs, fs } = cloudSource(name.slice(6), steps, near);
  return { vs: header(true, "vs") + vs, fs: header(true, "fs").replace("out vec4 fragColor", "layout(location = 0) out vec4 fragColor") + fs };
};
// pixels of the marched picture: at rest and while the view moves, by tier
export const PIXELS = { 2: { rest: 260000, move: 110000, step: 0.034 }, 3: { rest: 560000, move: 200000, step: 0.022 } };
export const PASSES = 8;
export const SHADE_N = 512, SHADE_HALF = 62;
// the light and the shadows are drawn again once the clouds have come this far (km)
const LIGHT_MOVE = 0.35, MAP_MOVE = 0.03, SHADE_MOVE = 0.06, SUN_TURN = 0.0045;

export function createClouds(gl, late, tri) {
  let progs = null, noise = null, volume = null, shade = null, data = null, pic = null;
  let maps = null, lit = null, shaded = null, mapped = null, marched = [], drawn = [], passes = 0, lightIn = [], light = null;
  // how far the wind has carried the invented detail (km)
  const blown = { upper: [0, 0], lower: [0, 0] };
  let blownAt = 0;
  const fb = gl.createFramebuffer();

  const tex = (target, filter, wrap = gl.CLAMP_TO_EDGE) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE11);
    gl.bindTexture(target, t);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(target, k, wrap);
    return t;
  };
  const use = (unit, target, t, loc) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, t);
    gl.uniform1i(loc, unit);
  };
  const quad = (p) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, tri);
    gl.enableVertexAttribArray(p.a.aPos);
    gl.vertexAttribPointer(p.a.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disableVertexAttribArray(p.a.aPos);
  };

  function setup() {
    progs = {};
    for (const n of CLOUD_PROGRAMS) progs[n.slice(6)] = late(n);
    noise = tex(gl.TEXTURE_3D, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT);
    gl.texStorage3D(gl.TEXTURE_3D, 5, gl.RGBA8, NOISE_N, NOISE_N, NOISE_N);
    const p = progs.noise;
    gl.useProgram(p.p);
    gl.viewport(0, 0, NOISE_N, NOISE_N);
    for (let z = 0; z < NOISE_N; z++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, noise, 0, z);
      gl.uniform1f(p.u.uZ, (z + 0.5) / NOISE_N);
      quad(p);
    }
    gl.activeTexture(gl.TEXTURE11);
    gl.bindTexture(gl.TEXTURE_3D, noise);
    gl.generateMipmap(gl.TEXTURE_3D);
    maps = { fb: [] };
    for (const l of LAYERS) {
      const f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      [["", gl.RGB10_A2, gl.COLOR_ATTACHMENT0], ["K", gl.RG8, gl.COLOR_ATTACHMENT1]].forEach(([k, fmt, at]) => {
        maps[l + k] = tex(gl.TEXTURE_2D, gl.LINEAR);
        gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, DETAIL_N, DETAIL_N);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, at, gl.TEXTURE_2D, maps[l + k], 0);
      });
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      maps.fb.push(f);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    shade = tex(gl.TEXTURE_2D, gl.LINEAR);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG8, SHADE_N, SHADE_N);
  }

  const raw = (px, n, filter = gl.NEAREST) => {
    const t = tex(gl.TEXTURE_2D, filter);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return t;
  };
  const LAYERS = ["upper", "lower"];
  const free = (list) => { for (const t of list) if (t) gl.deleteTexture(t); };

  // d: decodeClouds, or null to take the clouds away; next: the scan after it,
  // when the moment shown lies between the two
  function set(d, next = null) {
    if (data) free([data.upper, data.lower, volume, ...data.raws, ...data.near]);
    data = volume = lit = shaded = mapped = null;
    marched = [];
    if (!d) return;
    const to = next && next.n === d.n && next.time > d.time ? next : null;
    // the distances are worked out once per grid (cloudfeed.js keeps them on it)
    data = { d, to, at: -1, near: [d, ...(to ? [to] : [])].map((g) => raw((g.near ||= nearest(g)), d.n, gl.LINEAR)), raws: [...LAYERS.map((k) => raw(d[k].px, d.n)), ...(to ? LAYERS.map((k) => raw(to[k].px, d.n)) : [])] };
    for (const k of LAYERS) {
      data[k] = tex(gl.TEXTURE_2D, gl.LINEAR);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGB10_A2, FINE_N, FINE_N);
    }
    volume = tex(gl.TEXTURE_3D, gl.LINEAR);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RG8, d.n, d.n, LIGHT_Z);
  }

  const unit = (v) => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
  // detailed: the maps with their detail, already where the wind has taken them
  function field(p, f, now, detailed) {
    const d = data.now, u = p.u;
    use(8, gl.TEXTURE_2D, detailed ? maps.upper : data.upper, u.uU);
    use(10, gl.TEXTURE_2D, detailed ? maps.lower : data.lower, u.uL);
    use(11, gl.TEXTURE_3D, noise, u.uN);
    gl.uniform4f(u.uMap, d.mid[0], d.mid[1], d.half / Math.sinh(d.warp), d.warp);
    gl.uniform4f(u.uMove, ...(detailed ? [now.up[0] - mapped.up[0], now.up[1] - mapped.up[1], now.low[0] - mapped.low[0], now.low[1] - mapped.low[1]] : [...now.up, ...now.low]));
    gl.uniform4f(u.uBlow, ...now.blowUp, ...now.blowLow);
    gl.uniform4f(u.uFlow, ...unit(d.upper.wind), ...unit(d.lower.wind));
    gl.uniform4f(u.uKindU, d.upper.ice, d.upper.broken, d.upper.wave, 0);
    gl.uniform4f(u.uKindL, d.lower.ice, d.lower.broken, d.lower.wave, d.lower.split);
    gl.uniform3fv(u.uSunDir, now.light.dir);
    gl.uniform1f(u.uExag, f.exag);
  }

  // the grid drawn finer; between two scans again for every moment
  function finer(ms, k) {
    const { d, to, raws } = data;
    if (data.at >= 0 && Math.abs(k - data.at) < 0.004) return;
    data.at = k;
    lit = shaded = mapped = null;
    const p = progs.fine;
    gl.useProgram(p.p);
    gl.viewport(0, 0, FINE_N, FINE_N);
    gl.uniform1f(p.u.uCells, d.n);
    gl.uniform4f(p.u.uMap, d.mid[0], d.mid[1], d.half / Math.sinh(d.warp), d.warp);
    gl.uniform1f(p.u.uMix, k);
    LAYERS.forEach((l, i) => {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, data[l], 0);
      use(8, gl.TEXTURE_2D, raws[i], p.u.uPic);
      use(10, gl.TEXTURE_2D, raws[to ? i + 2 : i], p.u.uNext);
      gl.uniform4f(p.u.uShift, ...(to ? [...carried(d[l], (ms - d.time) / 1000), ...carried(to[l], (ms - to.time) / 1000)] : [0, 0, 0, 0]));
      quad(p);
    });
    if (!to) {
      free(raws);
      data.raws = [];
    }
  }

  function target(w, h) {
    if (pic && pic.w === w && pic.h === h) return;
    drop();
    pic = { w, h, sky: tex(gl.TEXTURE_2D, gl.LINEAR), ground: tex(gl.TEXTURE_2D, gl.LINEAR), depth: tex(gl.TEXTURE_2D, gl.NEAREST), fb: gl.createFramebuffer(), dfb: gl.createFramebuffer() };
    for (const t of [pic.sky, pic.ground]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    }
    gl.bindTexture(gl.TEXTURE_2D, pic.depth);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, pic.dfb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, pic.depth, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, pic.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, pic.sky, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, pic.ground, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  }
  function drop() {
    if (!pic) return;
    for (const t of [pic.sky, pic.ground, pic.depth]) gl.deleteTexture(t);
    gl.deleteFramebuffer(pic.fb);
    gl.deleteFramebuffer(pic.dfb);
    pic = null;
    marched = [];
  }

  // C = f.clouds: { ms, tier, moving, under (overLand at the eye's height), clear
  // (km around the eye kept free of cloud), mix (0..1 from this scan to the next) }; ground(p, h) draws the wide height
  // mesh with program p; setSky, setHaze fill in the sky's and the haze's uniforms
  function prepare(f, L, C, hooks) {
    if (!data || !C) return false;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    if (!progs) setup();
    const d = (data.now = between(data.d, data.to, C.ms, C.mix));
    if (data.to || data.at < 0) finer(C.ms, d.k || 0);
    const s = (C.ms - d.time) / 1000;
    // the clouds' light only changes with the scene's light and the clouds over the eye
    const now0 = [L, C.under.down, C.under.beam, C.under.high];
    if (!same(lightIn, now0)) {
      lightIn = now0;
      light = cloudLight(L, C.under.down, C.under.beam, C.under.high);
    }
    // the pattern inside the layers goes on with the wind from scan to scan
    const step = Math.abs(C.ms - blownAt) < 3600000 ? (C.ms - blownAt) / 1e6 : 0;
    blownAt = C.ms;
    for (const l of LAYERS) blown[l] = C.blown ? C.blown[l] : blown[l].map((v, i) => (v + d[l].wind[i] * step) % 1e4);
    const still = [0, 0];
    const now = { up: data.to ? still : carried(d.upper, s), low: data.to ? still : carried(d.lower, s), blowUp: blown.upper, blowLow: blown.lower, light };
    const gone = (a) => !a || Math.max(Math.abs(a.up[0] - now.up[0]), Math.abs(a.up[1] - now.up[1]), Math.abs(a.low[0] - now.low[0]), Math.abs(a.low[1] - now.low[1]));
    const turned = (a) => !a || Math.hypot(a.light.dir[0] - light.dir[0], a.light.dir[1] - light.dir[1], a.light.dir[2] - light.dir[2]) > SUN_TURN;
    if (turned(lit) || gone(lit) > LIGHT_MOVE) {
      const p = progs.light;
      gl.useProgram(p.p);
      field(p, f, now);
      gl.viewport(0, 0, d.n, d.n);
      for (let z = 0; z < LIGHT_Z; z++) {
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, volume, 0, z);
        gl.uniform1f(p.u.uZ, z);
        quad(p);
      }
      lit = now;
      marched = [];
    }
    const blew = (a) => Math.max(...["blowUp", "blowLow"].flatMap((k) => a[k].map((v, i) => Math.abs(v - now[k][i]))));
    if (!mapped || gone(mapped) > MAP_MOVE || blew(mapped) > MAP_MOVE) {
      const p = progs.detail;
      gl.useProgram(p.p);
      field(p, f, now);
      use(12, gl.TEXTURE_2D, data.near[0], p.u.uNear);
      use(14, gl.TEXTURE_2D, data.near[data.near.length - 1], p.u.uNearTo);
      gl.viewport(0, 0, DETAIL_N, DETAIL_N);
      LAYERS.forEach((l, i) => {
        const a = carried(data.d[l], (C.ms - data.d.time) / 1000);
        gl.uniform4f(p.u.uShift, ...a, ...(data.to ? carried(data.to[l], (C.ms - data.to.time) / 1000) : a));
        gl.bindFramebuffer(gl.FRAMEBUFFER, maps.fb[i]);
        gl.uniform1f(p.u.uWhich, i);
        quad(p);
      });
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      mapped = now;
    }
    if (turned(shaded) || gone(shaded) > SHADE_MOVE) {
      const p = progs.shade;
      gl.useProgram(p.p);
      field(p, f, now, true);
      gl.uniform4f(p.u.uShade, 0, 0, 1.1, SHADE_HALF);
      gl.viewport(0, 0, SHADE_N, SHADE_N);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, shade, 0);
      quad(p);
      shaded = now;
    }
    const Q = PIXELS[C.tier] || PIXELS[2];
    const full = gl.drawingBufferWidth * gl.drawingBufferHeight * (f.scale || 1) ** 2;
    const k = Math.min(0.6, Math.sqrt((C.pixels || (C.moving ? Q.move : Q.rest)) / full)) * (f.scale || 1);
    const w = Math.max(16, Math.round(gl.drawingBufferWidth * k)), h = Math.max(16, Math.round(gl.drawingBufferHeight * k));
    target(w, h);
    // a new view starts afresh; clouds that only drift are blended on, a few
    // pixels a second, so the picture stays fine while they move
    const lamps = f.town && f.town.over ? f.town.k : 0;
    const key = [...f.mvp, light.exposure, Math.round(lamps * 50), C.tier, C.burst ? C.ms : 0].map((v) => Math.round(v * 1e4));
    const air = [...now.up, ...now.low, ...now.blowUp, ...now.blowLow, data.at].map((v) => Math.round(v * 1e3));
    if (!same(key, marched)) {
      marched = key;
      passes = 0;
      gl.bindFramebuffer(gl.FRAMEBUFFER, pic.dfb);
      gl.viewport(0, 0, w, h);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(progs.depth.p);
      gl.uniformMatrix4fv(progs.depth.u.uMVP, false, f.mvp);
      gl.uniform1f(progs.depth.u.uExag, f.exag);
      hooks.ground(progs.depth, h);
      gl.disable(gl.DEPTH_TEST);
    }
    // a still picture gets better with every pass: the same rays sampled in
    // between, all of equal weight
    const drifted = !same(air, drawn);
    drawn = air;
    const want = drifted ? passes + (C.burst || 1) : Math.max(passes, Math.min(PASSES, passes + (C.burst || 1)));
    if (passes < want) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, pic.fb);
      gl.viewport(0, 0, w, h);
      const p = progs.march, u = p.u;
      gl.useProgram(p.p);
      hooks.sky(u, L.atm, f);
      hooks.haze(u, f, L);
      field(p, f, now, true);
      use(9, gl.TEXTURE_3D, volume, u.uV);
      use(14, gl.TEXTURE_2D, maps.upperK, u.uUk);
      use(15, gl.TEXTURE_2D, maps.lowerK, u.uLk);
      use(12, gl.TEXTURE_2D, pic.depth, u.uDepth);
      gl.uniformMatrix4fv(u.uInvVP, false, f.inv);
      gl.uniform3fv(u.uEye, f.eye);
      gl.uniform2f(u.uTexel, 1 / w, 1 / h);
      const span = (l, i) => (l.any ? l.span[i] + (i ? 0.02 : -0.3) : i ? 0 : 0.01);
      const lo = [span(d.lower, 0), span(d.lower, 1)], hi = [span(d.upper, 0), span(d.upper, 1)];
      if (!d.lower.any) lo[0] = lo[1] = hi[0];
      if (!d.upper.any) hi[0] = hi[1] = lo[1];
      gl.uniform4f(u.uSpan, Math.min(lo[0], hi[0]), Math.min(lo[1], hi[1]), Math.max(hi[0], Math.min(lo[1], hi[1])), Math.max(lo[1], hi[1], 0.1));
      gl.uniform3fv(u.uSunE, light.sun);
      gl.uniform3fv(u.uSkyE, light.sky);
      gl.uniform3fv(u.uGroundE, light.ground);
      gl.uniform3fv(u.uTownE, TOWN_LIT.map((v) => (v * lamps) / light.exposure));
      if (lamps) gl.uniform4fv(u.uTowns, f.town.over.flat());
      gl.uniform4fv(u.uMurk, light.murk);
      gl.uniform1f(u.uClear, C.clear || 0.01);
      gl.uniform1f(u.uExpo, light.exposure);
      gl.uniform1f(u.uOver, light.over);
      gl.uniform1f(u.uStep, C.step || Q.step);
      gl.uniform3fv(u.uZenith, L.zenith);
      gl.uniform3fv(u.uHorizon, L.horizon);
      for (; passes < want; passes++) {
        gl.uniform1f(u.uPass, (passes * 0.618034) % 1);
        if (passes) gl.enable(gl.BLEND);
        gl.blendColor(0, 0, 0, 1 / Math.min(PASSES, passes + 1));
        gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
        quad(p);
      }
      gl.disable(gl.BLEND);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }

  // over the finished picture: the sky's part where nothing stands in front,
  // the ground's part everywhere else, told apart by the full-size depth
  const FAR = 0.9998;
  function over(only) {
    const p = progs.over;
    gl.useProgram(p.p);
    gl.uniform2f(p.u.uTexel, 1 / pic.w, 1 / pic.h);
    gl.uniform1f(p.u.uFar, FAR);
    gl.uniform1f(p.u.uOnly, only ? 1 : 0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    if (!only) gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const [t, fn] of [[pic.sky, gl.LESS], [pic.ground, gl.GREATER]]) {
      gl.depthFunc(fn);
      use(12, gl.TEXTURE_2D, t, p.u.uPic);
      quad(p);
    }
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  // the ground shadows for the surface shader (shaders.js uShade*)
  function bindShade(u, unit) {
    use(unit, gl.TEXTURE_2D, shade, u.uShadeMap);
    gl.uniform4f(u.uShadeAt, 0, 0, 1.1, SHADE_HALF);
    gl.uniform3fv(u.uShadeSun, shaded.light.dir);
  }

  function dispose() {
    set(null);
    drop();
    gl.deleteFramebuffer(fb);
    free([noise, shade, ...(maps ? [maps.upper, maps.lower, maps.upperK, maps.lowerK] : [])]);
    for (const f of maps ? maps.fb : []) gl.deleteFramebuffer(f);
    for (const k in progs || {}) gl.deleteProgram(progs[k].p);
    progs = noise = shade = maps = null;
  }
  return { set, prepare, over, bindShade, dispose };
}
