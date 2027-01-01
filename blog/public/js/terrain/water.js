// Lakes and rivers of the Bend box. Pure: the WTR1 asset (USGS National
// Hydrography Dataset, pulled once and built by blog/dev/cmd/water) in,
// vertex arrays and shader source for the water programs out.
//
// Lakes are flat at the surface height our own terrain grid gives them (the
// 3DEP grids are hydro-flattened: a lake's cells share one height); rivers are
// lines draped on the finest grid loaded, a fixed number of pixels wide.

import { FormatError, viewOf } from "./format.js";
import { header, HAZE } from "./shaders.js";

export const UNIT_M = 2;
const HEADER = 24;
// rivers follow the terrain at this spacing (km) at most
export const RIVER_STEP_KM = 0.1;

// the WTR1 file (blog/dev/terrain/water.go EncodeWater), little endian
export function decodeWater(buf) {
  const v = viewOf(buf);
  if (buf.byteLength < HEADER || v.getUint32(0, false) !== 0x57545231) throw new FormatError("water: bad magic");
  if (v.getUint16(4, true) !== 1) throw new FormatError("water: unsupported version");
  const [nl, nr, nn] = [v.getUint16(6, true), v.getUint16(8, true), v.getUint16(10, true)];
  const [nv, ni, np] = [v.getUint32(12, true), v.getUint32(16, true), v.getUint32(20, true)];
  let o = HEADER;
  const need = (n) => {
    if (o + n > buf.byteLength) throw new FormatError("water: truncated");
  };
  const names = [];
  const text = new TextDecoder();
  for (let i = 0; i < nn; i++) {
    need(1);
    const len = v.getUint8(o++);
    need(len);
    names.push(text.decode(Uint8Array.from({ length: len }, (_, j) => v.getUint8(o + j))));
    o += len;
  }
  const rest = nl * 12 + nv * 4 + ni * 2 + nr * 4 + np * 4;
  need(rest);
  if (o + rest !== buf.byteLength) throw new FormatError("water: wrong length");
  const name = (k) => {
    if (k === 0xffff) return "";
    if (k >= nn) throw new FormatError("water: bad name");
    return names[k];
  };
  const lakes = [];
  let vs = 0;
  let is = 0;
  for (let i = 0; i < nl; i++, o += 12) {
    const l = { name: name(v.getUint16(o, true)), heightM: v.getUint16(o + 2, true), areaHa: v.getUint16(o + 4, true), v0: vs, nv: v.getUint16(o + 6, true), i0: is, ni: v.getUint32(o + 8, true) };
    if (l.ni % 3 !== 0) throw new FormatError("water: bad triangles");
    vs += l.nv;
    is += l.ni;
    lakes.push(l);
  }
  if (vs !== nv || is !== ni) throw new FormatError("water: counts do not add up");
  const xy = new Float32Array(2 * nv);
  for (let i = 0; i < 2 * nv; i++, o += 2) xy[i] = v.getInt16(o, true) * UNIT_M;
  const idx = new Uint32Array(ni);
  for (const l of lakes) {
    for (let i = 0; i < l.ni; i++, o += 2) {
      const k = v.getUint16(o, true);
      if (k >= l.nv) throw new FormatError("water: bad index");
      idx[l.i0 + i] = l.v0 + k;
    }
  }
  const rivers = [];
  let ps = 0;
  for (let i = 0; i < nr; i++, o += 4) {
    const r = { name: name(v.getUint16(o, true)), p0: ps, np: v.getUint16(o + 2, true) };
    if (r.np < 2) throw new FormatError("water: short river");
    ps += r.np;
    rivers.push(r);
  }
  if (ps !== np) throw new FormatError("water: counts do not add up");
  const rxy = new Float32Array(2 * np);
  for (let i = 0; i < 2 * np; i++, o += 2) rxy[i] = v.getInt16(o, true) * UNIT_M;
  return { lakes, rivers, xy, idx, rxy };
}

// the lakes as one mesh: x km east, surface km, z km (= -north)
export function lakeMesh(w) {
  const verts = new Float32Array(3 * (w.xy.length / 2));
  for (const l of w.lakes) {
    for (let k = l.v0; k < l.v0 + l.nv; k++) verts.set([w.xy[2 * k] / 1000, l.heightM / 1000, -w.xy[2 * k + 1] / 1000], 3 * k);
  }
  return { verts, idx: w.idx, count: w.idx.length };
}

// the banks of the Deschutes round Bend and the small ponds (river.bin, the
// same format; blog/dev/ground/river.py) as one mesh like the lakes': a shape
// marked DRAPED follows the ground, one marked LOWEST is flat at the lowest
// ground of its shore
const DRAPED = 65535, LOWEST = 65534;
// what the river lies under its drawn ground, km: the grid is coarser than it
const LIFT = 0.0012;
export function banksMesh(w, height) {
  const m = lakeMesh(w);
  const y = (k) => (height(w.xy[2 * k] / 1000, w.xy[2 * k + 1] / 1000) ?? 0) / 1000;
  for (const l of w.lakes) {
    if (l.heightM < LOWEST) continue;
    const ys = Array.from({ length: l.nv }, (_, i) => y(l.v0 + i));
    const low = l.heightM === LOWEST ? ys.reduce((a, b) => Math.min(a, b), Infinity) : null;
    for (let i = 0; i < l.nv; i++) m.verts[3 * (l.v0 + i) + 1] = (low ?? ys[i]) + LIFT;
  }
  return m;
}
// where those banks are, by squares of BANK_KM: there a river's line is only
// drawn while the banks are too close together to see
const BANK_KM = 0.1;
const bankKey = (x, n) => `${Math.floor(x / BANK_KM)},${Math.floor(n / BANK_KM)}`;
export function banksAt(w) {
  const s = new Set();
  for (const l of w.lakes) {
    if (l.heightM === DRAPED) for (let k = l.v0; k < l.v0 + l.nv; k++) s.add(bankKey(w.xy[2 * k] / 1000, w.xy[2 * k + 1] / 1000));
  }
  return s;
}

// how wide the rivers are on the ground, km. The asset has no widths: these are
// rounded estimates, not surveyed
export const RIVER_KM = { "Deschutes River": 0.03, "McKenzie River": 0.03, "Metolius River": 0.025, "Little Deschutes River": 0.015, "Whychus Creek": 0.009, "Tumalo Creek": 0.009, "Paulina Creek": 0.005 };
const OTHER_KM = 0.01;

// the rivers as quads, one per segment after following the terrain every
// RIVER_STEP_KM: each corner carries its point, the segment's other end and
// a side (minus or plus half the river's width, km); the vertex shader widens
// it, to at least a few screen pixels. height(x,
// n) gives metres or null (outside the grids: 0). segs names each quad's
// river and its midpoint (km), for flow.riverAttr.
// A segment between drawn banks (banks: banksAt) has 1 added to its half width
export function riverMesh(w, height, step = RIVER_STEP_KM, banks = null) {
  const pts = [];
  for (const r of w.rivers) {
    const line = [];
    for (let k = r.p0; k < r.p0 + r.np; k++) {
      const x = w.rxy[2 * k] / 1000;
      const n = w.rxy[2 * k + 1] / 1000;
      if (line.length) {
        const [px, pn] = line[line.length - 1];
        const parts = Math.ceil(Math.hypot(x - px, n - pn) / step);
        for (let j = 1; j < parts; j++) line.push([px + ((x - px) * j) / parts, pn + ((n - pn) * j) / parts]);
      }
      line.push([x, n]);
    }
    pts.push(line.map(([x, n]) => [x, (height(x, n) ?? 0) / 1000, -n]));
  }
  const n = pts.reduce((s, l) => s + l.length - 1, 0);
  const verts = new Float32Array(n * 4 * 7);
  const idx = new Uint32Array(n * 6);
  const segs = [];
  let s = 0;
  for (const [r, l] of pts.entries()) {
    const half0 = (RIVER_KM[w.rivers[r].name] ?? OTHER_KM) / 2;
    for (let i = 0; i + 1 < l.length; i++, s++) {
      const [a, b] = [l[i], l[i + 1]];
      const half = half0 + (banks && banks.has(bankKey((a[0] + b[0]) / 2, -(a[2] + b[2]) / 2)) ? 1 : 0);
      // the far end's corners see the segment backwards, so their side flips
      verts.set([...a, ...b, -half, ...a, ...b, half, ...b, ...a, half, ...b, ...a, -half], s * 28);
      const q = s * 4;
      idx.set([q, q + 1, q + 2, q, q + 2, q + 3], s * 6);
      segs.push({ r, x: (a[0] + b[0]) / 2, n: -(a[2] + b[2]) / 2 });
    }
  }
  return { verts, idx, count: idx.length, segs };
}

// lakes: flat at their height times the vertical scale
const lakeVS = `
attribute vec3 aPos;
attribute vec2 aIce;
uniform mat4 uMVP;
uniform float uExag;
uniform vec3 uEye;
varying vec2 vLook;
varying vec3 vPos;
varying float vDist;
varying float vEdge;
varying float vShare;
void main() {
  vShare = 1.0;
  vec3 p = vec3(aPos.x, aPos.y * uExag, aPos.z);
  vPos = p;
  vDist = distance(p, uEye);
  vEdge = 0.0;
  vLook = aIce;
  gl_Position = uMVP * vec4(p, 1.0);
}`;

// a river too thin for its pixels fades, but not below this, so its course can
// still be followed from high up
export const RIVER_MIN = 0.22;

// rivers: each corner moves sideways across the segment as it appears on
// screen, by the river's true width there or uWidth pixels if that is more
// (then it is fainter by as much); lifted like the route so the terrain does
// not cut it
const riverVS = `
attribute vec3 aPos;
attribute vec3 aOther;
attribute float aSide;
attribute vec2 aFlow;
uniform mat4 uMVP;
uniform float uExag;
uniform vec3 uEye;
uniform vec2 uView;
uniform float uWidth;
varying float vShare;
varying vec2 vLook;
varying vec3 vPos;
varying float vDist;
varying float vEdge;
void main() {
  vec3 p = vec3(aPos.x, aPos.y * uExag + 0.012, aPos.z);
  vec3 q = vec3(aOther.x, aOther.y * uExag + 0.012, aOther.z);
  vec4 a = uMVP * vec4(p, 1.0);
  vec4 b = uMVP * vec4(q, 1.0);
  vec2 d = (b.xy / max(b.w, 1e-4) - a.xy / max(a.w, 1e-4)) * uView;
  float l = length(d);
  vec2 n = l > 1e-5 ? vec2(-d.y, d.x) / l : vec2(0.0);
  // the banks: how far apart they look on screen, across the segment
  vec2 along = q.xz - p.xz;
  float banked = step(0.5, abs(aSide));
  vec3 bank = p + vec3(-along.y, 0.0, along.x) / max(length(along), 1e-5) * (abs(aSide) - banked);
  vec4 k = uMVP * vec4(bank, 1.0);
  float half_ = abs(dot((k.xy / max(k.w, 1e-4) - a.xy / max(a.w, 1e-4)) * uView, n));
  float wide = max(half_, uWidth) * aFlow.x;
  vShare = mix(${RIVER_MIN.toFixed(2)}, 1.0, min(1.0, half_ / uWidth));
  // its banks are drawn (banksMesh): the line goes once they can be told apart
  vShare *= 1.0 - banked * smoothstep(0.6, 1.4, half_);
  a.xy += n * sign(aSide) * wide / uView * a.w;
  vLook = vec2(aFlow.y, 0.0);
  vPos = p;
  vDist = distance(p, uEye);
  vEdge = sign(aSide);
  gl_Position = a;
}`;

// both: the sky reflected (Fresnel), a body colour lit like the ground, the
// sun's or moon's glint on slow ripples, live flow and ice (flow.js; with no
// data vLook is zero), the terrain's distance fog
const waterFS = `
uniform vec3 uEye;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uLight;
uniform vec3 uSunCol;
uniform float uSunK;
uniform vec3 uSun;
uniform vec3 uAmb;
${HAZE}
uniform float uTime;
uniform float uRiver;
varying float vShare;
varying vec2 vLook;
varying vec3 vPos;
varying float vDist;
varying float vEdge;
void main() {
  vec3 v = normalize(uEye - vPos);
  vec2 q = vPos.xz * 9.0;
  // hardly moving: from this far the eye sees a texture, not the waves running
  float t = uTime * 0.02;
  // ripples fade with distance: far water is a smooth mirror, not stripes
  float amp = 0.025 * exp(-vDist / 5.0);
  vec3 n = normalize(vec3(amp * sin(q.x * 3.1 + t + sin(q.y * 2.3)), 1.0, amp * cos(q.y * 2.7 - t * 0.8 + sin(q.x * 1.9))));
  float c = clamp(dot(v, n), 0.0, 1.0);
  // a river is a few pixels wide: what reads is the sky it reflects, so it
  // never drops below half reflection (a lake shows its dark body from above)
  float fres = max(0.02 + 0.98 * pow(1.0 - c, 5.0), 0.5 * uRiver);
  vec3 r = reflect(-v, n);
  vec3 sky = mix(uHorizon, uZenith, pow(smoothstep(-0.02, 0.6, clamp(r.y, -0.2, 1.0)), 0.6));
  // with no sun up (uSunK is the moon's 0.35 at most) open water is a dark slate
  // of the light the snow beside it shows, not the black hole the day body gives
  vec3 body = mix(vec3(0.035, 0.075, 0.09), vec3(0.4, 0.45, 0.5), 1.0 - smoothstep(0.35, 0.7, uSunK)) * (uAmb * 1.3 + uSun * 0.3);
  vec3 col = mix(body, sky * 0.92, fres);
  float s = max(dot(r, normalize(uLight)), 0.0);
  col += uSunCol * (pow(s, 500.0) * 2.5 + pow(s, 60.0) * 0.12) * uSunK;
  // a river: brighter above its normal flow, duller below (flow.flowLook)
  if (uRiver > 0.5) col *= 1.0 + vLook.x;
  // a lake: ice (vLook.x, how much) lit like flat ground, white where snow
  // lies on it (vLook.y); bare ice keeps a little of the sky
  else if (vLook.x > 0.0) {
    vec3 lit = uAmb * 1.3 + uSun * max(normalize(uLight).y, 0.0);
    vec3 ice = mix(vec3(0.36, 0.47, 0.54), vec3(0.84, 0.87, 0.91), vLook.y) * lit;
    col = mix(col, mix(ice, sky * 0.92, fres * 0.4 * (1.0 - vLook.y)), vLook.x);
  }
  col = hazed(col, vDist, vPos.xz - uEye.xz);
  float a = mix(1.0, 0.9 * (1.0 - smoothstep(0.35, 1.0, abs(vEdge))) * vShare, uRiver);
  gl_FragColor = vec4(col * a, a);
}`;

// the water programs are compiled only when the asset arrives (gl.js setWater)
export function waterSource(kind) {
  return { vs: header(true, "vs") + (kind === "river" ? riverVS : lakeVS), fs: header(true, "fs") + waterFS };
}
