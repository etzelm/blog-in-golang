// What only the recorded days draw: the storm lights of May 10, 2024 over the
// whole sky, and the wildfires of September 10, 2024 as burning lines with lit
// smoke over them. It loads with the time machine (moments.js), so a visit that
// never opens it pays nothing. Pure, apart from layer().
import { header, NOISE, HAZE } from "./shaders.js";
import { radiusKm } from "./fires.js";
import { toKm } from "./wx.js";

const f1 = (x) => x.toFixed(4);

// ---- the lights
// Curtains of light stand on the magnetic field, which dips 66 degrees at Bend
// and points 14 degrees east of north, so the rays run together at the magnetic
// zenith, a little south of overhead.
// Each curtain is a sheet at a distance to magnetic north (negative: south)
// that a line of sight meets once: how high that is gives the colour (oxygen
// green near 110 km, red from 200 km up, nitrogen's violet over both), and how
// far east the ray. Heights and colours are physics; the pattern is a drawing.
export const CURTAINS = 7;
export const DIP = 66, DECLINATION = 14;
const lightsVS = `
attribute vec2 aPos;
varying vec2 vNdc;
void main() { vNdc = aPos; gl_Position = vec4(aPos, 0.9999, 1.0); }`;
const lightsFS = `
uniform mat4 uInvVP;
uniform float uK;
uniform float uSouth;
uniform float uLow;
uniform float uTime;
varying vec2 vNdc;
${NOISE}
const vec2 MAG = vec2(${f1(Math.cos((DECLINATION * Math.PI) / 180))}, ${f1(Math.sin((DECLINATION * Math.PI) / 180))});
const float TILT = ${f1(1 / Math.tan((DIP * Math.PI) / 180))};
// how much light leaves a height (km): green, red, violet; top: this ray's reach
vec3 glowAt(float h, float top) {
  float g = smoothstep(94.0, 108.0, h) * exp(-max(h - 110.0, 0.0) / 26.0);
  float r = smoothstep(120.0, 230.0, h) * exp(-max(h - 230.0, 0.0) / top);
  float v = smoothstep(100.0, 135.0, h) * exp(-max(h - 135.0, 0.0) / (0.75 * top));
  return g * vec3(0.10, 0.62, 0.30) + r * vec3(0.92, 0.10, 0.26) + v * vec3(0.26, 0.10, 0.30);
}
void main() {
  vec4 a = uInvVP * vec4(vNdc, -1.0, 1.0);
  vec4 b = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(b.xyz / b.w - a.xyz / a.w);
  float up = max(dir.y, 0.004);
  // east and north by the magnetic pole
  float e = dir.x * MAG.x + dir.z * MAG.y;
  float n = dir.x * MAG.y - dir.z * MAG.x;
  float along = n + TILT * up;
  vec3 col = vec3(0.0);
  for (int i = 0; i < ${CURTAINS}; i++) {
    float s = float(i);
    // a slow card draws every second curtain, twice as bright
    if (uLow > 0.5 && mod(s, 2.0) > 0.5) continue;
    float y0 = mix(-uSouth, 640.0, (s + 0.5) / ${CURTAINS.toFixed(1)});
    // the sheet hangs in folds: place it, see where the sight line meets it,
    // and place it again there
    float t = y0 / along;
    float x = t * e;
    y0 += 120.0 * (vnoise(vec2(x * 0.0035 + s * 7.3, s * 3.1 + uTime * 0.004)) - 0.5) + 14.0 * (vnoise(vec2(x * 0.011 + s * 5.1, uTime * 0.012)) - 0.5);
    // never farther south than the storm's Kp puts them
    y0 = max(y0, -uSouth);
    t = y0 / along;
    x = t * e;
    float px = abs(dFdx(x)) + abs(dFdy(x));
    if (t <= 0.0 || t > 2600.0) continue;
    // the ground falls away with distance
    float h = t * up + t * t * (1.0 - up * up) / 12742.0;
    // rays: fine ones inside broad ones, melting together where they are
    // narrower than a pixel
    float drift = uTime * (0.10 + 0.05 * s);
    float broad = vnoise(vec2((x + drift) * 0.012 + s * 11.0, uTime * 0.010));
    float fine = vnoise(vec2((x + drift) * 0.034 + s * 23.0, uTime * 0.015));
    float ray = mix(broad * (0.62 + 0.6 * fine), broad * 0.88, smoothstep(4.0, 16.0, px));
    ray = mix(0.15, 1.35, smoothstep(0.15, 0.85, ray));
    // a sheet seen along its own plane is a blur without rays, not a line
    float edge = smoothstep(0.12, 1.0, abs(along)) * (1.0 - smoothstep(8.0, 36.0, px));
    float thick = min(0.60 / (abs(along) + 0.14), 1.25) * edge;
    col += glowAt(h, 70.0 + 190.0 * vnoise(vec2(x * 0.008 + s * 3.0, 4.0))) * ray * thick * (1.0 + 0.7 * uLow);
  }
  // the glow between the curtains: red, at 280 km, as far south as the curtains
  // reach up there, and green low in the north
  float el = asin(clamp(dir.y, 0.0, 1.0));
  float north = 0.5 + 0.5 * n / max(length(vec2(n, e)), 1e-4);
  col += vec3(0.30, 0.07, 0.15) * smoothstep(-uSouth - 120.0, -uSouth + 120.0, 280.0 * along / up) * (0.45 + 0.8 * vnoise(vec2(e, n) / (up + 0.35) * 1.3 + uTime * 0.002));
  col += vec3(0.05, 0.42, 0.20) * north * north * exp(-el * el / 0.05);
  // more air low down
  col *= exp(-0.10 / (sin(el) + 0.06)) * smoothstep(-0.01, 0.03, dir.y);
  // patches: brighter here, nearly gone there, slowly changing places
  vec2 sky = vec2(e, n) / (up + 0.35);
  float patchy = 0.6 * vnoise(sky * 1.2 + vec2(uTime * 0.0016, 3.0)) + 0.4 * vnoise(sky * 3.1 + vec2(9.0, -uTime * 0.0023));
  col *= 0.55 + 0.75 * smoothstep(0.25, 0.72, patchy);
  // as the eye has it, not a camera: night vision is nearly blind to red and to
  // colour, so most of it is a pale veil and only the brightest parts show a hint
  float seen = dot(col, vec3(0.28, 0.80, 0.10));
  vec3 hue = col / max(max(col.r, max(col.g, col.b)), 1e-4);
  col = mix(vec3(0.80, 0.92, 0.96), 0.35 + 0.65 * hue, 0.10 + 0.55 * smoothstep(0.14, 0.60, seen)) * 0.40 * (1.0 - exp(-1.6 * uK * seen));
  // and the veil takes some of what shines behind it (world.js drops the faint stars)
  float veil = 1.0 - exp(-4.0 * max(col.r, col.g));
  col += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  gl_FragColor = vec4(col, veil);
}`;

// ---- the fires
// The satellite says which pixels were hot and how hot; a front burns along the
// edge of what they mark. fronts() smooths the marks into one field, follows its
// edge and puts a point of fire every STEP_KM, as bright as the heat measured
// around it. Only marks of the last ACTIVE_MIN burn; older ones are burnt ground.
export const CELL_KM = 0.1;
export const STEP_KM = 0.022;
export const ACTIVE_MIN = 12 * 60;
export const MAX_FRONT = 9000;
export const MAX_PLUMES = 24;
export const SPACE_KM = 1.1;
const EDGE = 0.55;

const hash = (a, b) => {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
const noise = (x, y) => {
  const i = Math.floor(x), j = Math.floor(y), s = x - i, t = y - j;
  const u = s * s * (3 - 2 * s), v = t * t * (3 - 2 * t);
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
};

// d: detections as fires.validFires gives them; ground(x, n) in metres or null.
// front: x, n, height km, heat 0..1; plumes: the same with the heat in MW
export function fronts(d, lon0, lat0, ground) {
  const marks = d.filter((v) => v[4] <= ACTIVE_MIN).map((v) => [...toKm(v[1], v[0], lon0, lat0), radiusKm(v[2], v[3]), v[6]]);
  if (!marks.length) return { front: new Float32Array(0), plumes: new Float32Array(0) };
  const pad = 2;
  const x0 = Math.min(...marks.map((m) => m[0])) - pad, x1 = Math.max(...marks.map((m) => m[0])) + pad;
  const n0 = Math.min(...marks.map((m) => m[1])) - pad, n1 = Math.max(...marks.map((m) => m[1])) + pad;
  const w = Math.ceil((x1 - x0) / CELL_KM) + 1, h = Math.ceil((n1 - n0) / CELL_KM) + 1;
  const field = new Float32Array(w * h), heat = new Float32Array(w * h);
  for (const [x, n, r, mw] of marks) {
    const s = r * 0.9, reach = 2.6 * s;
    for (let j = Math.max(0, Math.floor((n - reach - n0) / CELL_KM)); j <= Math.min(h - 1, (n + reach - n0) / CELL_KM); j++) {
      for (let i = Math.max(0, Math.floor((x - reach - x0) / CELL_KM)); i <= Math.min(w - 1, (x + reach - x0) / CELL_KM); i++) {
        const q = ((x0 + i * CELL_KM - x) ** 2 + (n0 + j * CELL_KM - n) ** 2) / (s * s);
        const k = Math.exp(-q);
        field[j * w + i] += k;
        heat[j * w + i] = Math.max(heat[j * w + i], k * mw);
      }
    }
  }
  // the edge wanders within the pixel, as nobody knows where in it the fire was
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) field[j * w + i] += field[j * w + i] > 0.05 ? 0.7 * (noise(i * 0.21, j * 0.21) - 0.5) : 0;
  const pts = [];
  // marching squares: where a field crosses a level on the sides of each cell;
  // gone: the share of the edge that has gone out
  const follow = (f, level, gone, dim) => {
    for (let j = 0; j + 1 < h; j++) {
      for (let i = 0; i + 1 < w; i++) {
        const k = j * w + i;
        const v = [f[k], f[k + 1], f[k + w + 1], f[k + w]].map((q) => q - level);
        const cut = [];
        for (let c = 0; c < 4; c++) {
          const a = v[c], b = v[(c + 1) % 4], u = a / (a - b);
          if (a > 0 !== b > 0) cut.push([[u, 0], [1, u], [1 - u, 1], [0, 1 - u]][c]);
        }
        const alight = noise(i * 0.10 + 50 * level, j * 0.10) - gone;
        if (cut.length < 2 || alight < 0) continue;
        const [a, b] = cut;
        const m = Math.max(1, Math.round((Math.hypot(a[0] - b[0], a[1] - b[1]) * CELL_KM) / STEP_KM));
        for (let c = 0; c < m; c++) {
          const u = (c + hash(i + c, j)) / m;
          const x = x0 + (i + a[0] + (b[0] - a[0]) * u) * CELL_KM + 0.12 * (hash(j, i + c) - 0.5);
          const n = n0 + (j + a[1] + (b[1] - a[1]) * u) * CELL_KM + 0.12 * (hash(i, j + 9 * c) - 0.5);
          const g = ground(x, n);
          // it flares up and dies down along its length: a few hundred metres
          // of flames, then a stretch that only smoulders
          const flare = noise(x * 4.5 + 80, n * 4.5 + 80) * (0.6 + 0.4 * hash(i + 31, j + c));
          pts.push(x, n, (g === null ? 0 : g / 1000) + 0.05 * flare * hash(c, i + 3 * j), Math.min(1, 0.25 + Math.sqrt(heat[k] / 60)) * dim * Math.min(1, 0.2 + alight * 3) * Math.min(1, 1.9 * flare * flare + 0.06));
        }
      }
    }
  };
  follow(field, EDGE, 0.66, 1);
  // and single trees and logs still burning behind the front
  marks.forEach(([x, n, r, mw], i) => {
    for (let c = 0; c < 1; c++) {
      const a = 6.283 * hash(i, c), q = r * Math.sqrt(hash(c, i));
      const px = x + q * Math.cos(a), pn = n + q * Math.sin(a), g = ground(px, pn);
      pts.push(px, pn, g === null ? 0 : g / 1000, 0.4 * hash(i + 7, c) ** 2 * Math.min(1, 0.25 + Math.sqrt(mw / 60)));
    }
  });
  // smoke stands where the front burns, over its brightest points first, one
  // column every SPACE_KM at most; pts: x, n, height, heat
  const plumes = [];
  const order = [];
  for (let i = 0; i < pts.length; i += 4) order.push(i);
  order.sort((a, b) => pts[b + 3] - pts[a + 3]);
  for (const i of order) {
    const [x, n, h, q] = pts.slice(i, i + 4);
    const near = plumes.find((p) => Math.hypot(p[0] - x, p[1] - n) < SPACE_KM);
    if (!near && plumes.length < MAX_PLUMES) plumes.push([x, n, h, 700 * q]);
  }
  const step = Math.ceil(pts.length / 4 / MAX_FRONT);
  return { front: new Float32Array(step > 1 ? pts.filter((_, i) => Math.floor(i / 4) % step === 0) : pts), plumes: new Float32Array(plumes.flat()) };
}

// a point of the front: a quad that faces the eye, at least a pixel or two wide
const frontVS = `
attribute vec2 aCorner;
attribute vec4 aInst;
uniform mat4 uMVP;
uniform vec3 uEye;
uniform float uExag;
uniform float uPixel;
uniform float uBase;
varying vec2 vUv;
varying float vHeat;
varying float vCore;
varying float vShow;
varying float vDist;
varying vec2 vTo;
void main() {
  vec3 p = vec3(aInst.x, (aInst.z + 0.02) * uExag, -aInst.y);
  vec3 to = p - uEye;
  vDist = length(to);
  vec3 right = normalize(vec3(-to.z, 0.0, to.x));
  float half_ = max(0.10, uPixel * vDist * 5.0);
  vCore = max(0.016, uPixel * vDist * 1.3) / half_;
  p += right * aCorner.x * half_ + vec3(0.0, 1.0, 0.0) * aCorner.y * half_;
  // in front of the slope it burns on
  p -= to / vDist * 0.12;
  vUv = aCorner;
  // a hill inside the clouds hides its fires
  vHeat = aInst.w;
  vShow = 1.0 - smoothstep(uBase - 0.05, uBase, aInst.z);
  vTo = to.xz;
  gl_Position = uMVP * vec4(p, 1.0);
}`;
const frontFS = `
uniform float uNight;
varying vec2 vUv;
varying float vHeat;
varying float vCore;
varying float vShow;
varying float vDist;
varying vec2 vTo;
${HAZE}
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  float core = 1.0 - smoothstep(0.0, vCore * 1.7, r);
  float halo = (1.0 - r) * (1.0 - r);
  vec3 col = mix(vec3(0.34, 0.11, 0.03), vec3(1.0, 0.70, 0.30), min(1.5 * vHeat, 1.0)) * core + vec3(0.40, 0.13, 0.04) * halo * vHeat * 0.75;
  gl_FragColor = vec4(col * uNight * vShow * clearAir(vDist).r, 1.0);
}`;

// a column of smoke: a tall quad that faces the eye and leans with the wind
const plumeVS = `
attribute vec2 aCorner;
attribute vec4 aInst;
uniform mat4 uMVP;
uniform vec3 uEye;
uniform float uExag;
uniform vec2 uWind;
uniform float uNight;
varying vec2 vUv;
varying float vHeat;
varying float vSeed;
varying float vDist;
varying float vUp;
varying vec2 vTo;
void main() {
  float v = aCorner.y * 0.5 + 0.5;
  float big = clamp(pow(aInst.w / 200.0, 0.3), 0.55, 1.7);
  vec3 p = vec3(aInst.x, aInst.z * uExag, -aInst.y);
  vec3 to = p - uEye;
  vec3 right = normalize(vec3(-to.z, 0.0, to.x));
  // in the heat of the day the columns rise high and lean far; at night they lie low
  p += right * aCorner.x * mix(2.2, 1.6, uNight) * big;
  p.y += (v * mix(2.7, 1.1, uNight) - 0.12) * big * uExag;
  p.xz += vec2(uWind.x, -uWind.y) * pow(v, 1.2) * mix(2.6, 1.0, uNight) * big;
  vUp = p.y / uExag;
  vUv = vec2(aCorner.x, v);
  vHeat = clamp(sqrt(aInst.w / 500.0), 0.35, 1.5);
  vSeed = fract(aInst.x * 3.7 + aInst.y * 1.3) * 50.0;
  vDist = length(to);
  vTo = to.xz;
  gl_Position = uMVP * vec4(p, 1.0);
}`;
const plumeFS = `
uniform float uNight;
uniform float uTime;
uniform vec3 uSun;
uniform vec3 uAmb;
uniform float uBase;
varying vec2 vUv;
varying float vHeat;
varying float vSeed;
varying float vDist;
varying float vUp;
varying vec2 vTo;
${NOISE}
${HAZE}
float billow(vec2 p) {
  return 0.5 * vnoise(p) + 0.28 * vnoise(p * 2.1 + 7.0) + 0.15 * vnoise(p * 4.3 + 3.0) + 0.07 * vnoise(p * 8.7);
}
void main() {
  float v = vUv.y;
  vec2 q = vec2(vUv.x * 2.2, v * 3.4 - uTime * 0.02) + vSeed;
  float n = billow(q + 0.7 * billow(q * 0.7 + 11.0));
  // narrow over the fire, wide and torn above
  float wide = mix(0.24, 0.62, pow(v, 0.7));
  float d = 1.0 - abs(vUv.x + 0.35 * (billow(vec2(v * 3.0 - uTime * 0.02, vSeed)) - 0.5)) / wide;
  float a = smoothstep(0.0, mix(0.32, 0.95, uNight), d + mix(1.7, 1.0, uNight) * (n - 0.5)) * smoothstep(0.0, 0.16, v) * pow(1.0 - v, mix(1.0, 1.5, uNight)) * (1.0 - smoothstep(0.62, 0.98, abs(vUv.x)));
  // it goes into the clouds, whose undersides hide the rest
  a *= 1.0 - smoothstep(uBase - 0.35, uBase, vUp);
  // lit from below by the fire, from above by what light the sky has
  float lit = exp(-v * 5.0) * (0.25 + 1.1 * n) * vHeat * uNight;
  vec3 col = vec3(0.62, 0.57, 0.50) * (uAmb + uSun * 0.45) * mix(smoothstep(0.15, 0.85, n) * 0.9 + 0.55, 0.6 + 0.8 * n, uNight) + vec3(0.58, 0.23, 0.09) * lit;
  gl_FragColor = vec4(hazed(col, vDist, vTo), clamp(a * mix(0.80, 0.7, uNight), 0.0, 1.0));
}`;

export const sources = { lights: [lightsVS, lightsFS], front: [frontVS, frontFS], plume: [plumeVS, plumeFS] };

// layer: the three passes for the renderer (gl.js setRecord). o: { gl, link,
// check, setHaze }: how gl.js starts and finishes a program, and its haze
export function layer({ gl, link, check, setHaze }) {
  const started = {}, done = {};
  for (const k in sources) started[k] = link({ vs: header(true, "vs") + sources[k][0], fs: header(true, "fs") + sources[k][1] });
  const program = (k) => (done[k] = done[k] || check(started[k], ["aPos", "aCorner", "aInst"]));
  const make = (data) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  };
  const quad = make(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
  let made = null;
  const drop = () => {
    if (made) for (const k of ["front", "plumes"]) gl.deleteBuffer(made[k].b);
    made = null;
  };
  function instances(p, m) {
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(p.a.aCorner);
    gl.vertexAttribPointer(p.a.aCorner, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.b);
    gl.enableVertexAttribArray(p.a.aInst);
    gl.vertexAttribPointer(p.a.aInst, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(p.a.aInst, 1);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, m.n);
    gl.vertexAttribDivisor(p.a.aInst, 0);
    gl.disableVertexAttribArray(p.a.aInst);
    gl.disableVertexAttribArray(p.a.aCorner);
  }
  return {
    // f: what fronts() gives, or null
    setFires(f) {
      drop();
      if (f && f.front.length) made = { front: { b: make(f.front), n: f.front.length / 4 }, plumes: { b: make(f.plumes), n: f.plumes.length / 4 }, list: f.plumes, from: "" };
    },
    // over the finished sky, only where nothing stands before it
    sky(f, L) {
      if (!L.auroraKm || !(L.aurora[0] > 0)) return;
      const p = program("lights");
      gl.useProgram(p.p);
      gl.uniformMatrix4fv(p.u.uInvVP, false, f.inv);
      gl.uniform1f(p.u.uK, L.aurora[0]);
      gl.uniform1f(p.u.uSouth, L.auroraKm);
      gl.uniform1f(p.u.uLow, f.low ? 1 : 0);
      gl.uniform1f(p.u.uTime, (f.time || 0) + (f.moment || 0));
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      // the stars before it wrote their depth
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.enableVertexAttribArray(p.a.aPos);
      gl.vertexAttribPointer(p.a.aPos, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(p.a.aPos);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    },
    // over the finished ground
    over(f, L) {
      if (!made || !f.fire) return;
      const night = f.fire.lit;
      gl.enable(gl.BLEND);
      gl.depthMask(false);
      // the far columns first
      const from = `${f.eye[0].toFixed(1)} ${f.eye[2].toFixed(1)}`;
      if (from !== made.from) {
        made.from = from;
        const rows = [];
        for (let i = 0; i < made.list.length; i += 4) rows.push([...made.list.subarray(i, i + 4)]);
        const far = (r) => Math.hypot(r[0] - f.eye[0], -r[1] - f.eye[2]);
        rows.sort((a, b) => far(b) - far(a));
        gl.bindBuffer(gl.ARRAY_BUFFER, made.plumes.b);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(rows.flat()), gl.STATIC_DRAW);
      }
      const q = program("plume");
      gl.useProgram(q.p);
      gl.uniformMatrix4fv(q.u.uMVP, false, f.mvp);
      gl.uniform3fv(q.u.uEye, f.eye);
      gl.uniform1f(q.u.uExag, f.exag);
      gl.uniform2fv(q.u.uWind, f.fire.wind);
      gl.uniform1f(q.u.uBase, f.fire.baseKm);
      gl.uniform1f(q.u.uNight, night);
      gl.uniform1f(q.u.uTime, (f.time || 0) + (f.moment || 0));
      gl.uniform3fv(q.u.uSun, L.sun);
      gl.uniform3fv(q.u.uAmb, L.amb);
      setHaze(q.u, f, L);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      instances(q, made.plumes);
      // the flames shine through their smoke
      if (night > 0.02) {
        const p = program("front");
        gl.useProgram(p.p);
        gl.uniformMatrix4fv(p.u.uMVP, false, f.mvp);
        gl.uniform3fv(p.u.uEye, f.eye);
        gl.uniform1f(p.u.uExag, f.exag);
        gl.uniform1f(p.u.uPixel, (2 * Math.tan((f.fovY || 1) / 2)) / gl.drawingBufferHeight);
        gl.uniform1f(p.u.uNight, night);
        gl.uniform1f(p.u.uBase, f.fire.baseKm);
        setHaze(p.u, f, L);
        // the brightest of the points that share a pixel, not their sum
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.blendEquation(gl.MAX);
        instances(p, made.front);
        gl.blendEquation(gl.FUNC_ADD);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    },
    free() {
      drop();
      gl.deleteBuffer(quad);
      for (const k in started) gl.deleteProgram(started[k].p);
    },
  };
}
