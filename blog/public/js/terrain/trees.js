// Standing trees in front of the camera. From the page's low views a 20 m
// pine three kilometres away is about ten pixels tall, so there the ground
// colour alone reads as a map. Where they stand follows the land cover: each
// cell of a fixed ground grid holds a tree if its random number is under the
// canopy share there (landcover.js). Which cells, sizes and shapes are a
// drawing choice, not a survey: about 24 m conifers in closed forest down to
// 7 m junipers in the open. Everything is worked out on the GPU from the
// instance number; the only data are the grids already loaded. Pure, apart
// from the GLSL text.

import { header, grid, NOISE, SHINE } from "./shaders.js";
import { GLSL as LAND } from "./landcover.js";

// bands of trees by quality tier: grid spacing (km), the most cells to draw
// and how much wider than life the trees are, as the far band is sparser. The
// lowest tier has none.
export const BANDS = {
  1: [],
  2: [{ s: 0.026, max: 12000, wide: 1.15 }, { s: 0.05, max: 12000, wide: 1.6 }],
  3: [{ s: 0.02, max: 36000, wide: 1 }, { s: 0.036, max: 36000, wide: 1.4 }],
};
// a mean tree (km) and the smallest size on screen (pixels) worth drawing
export const TREE_KM = 0.018;
export const MIN_PX = 3;
// higher above the ground than this, the ground colour does the job
export const MAX_ABOVE_KM = 2.2;

// the view ray through a point of the picture (-1..1 each way), render space
export function viewRay(inv, eye, x, y) {
  const p = [0, 1, 2, 3].map((k) => inv[k] * x + inv[4 + k] * y + inv[8 + k] + inv[12 + k]);
  return [p[0] / p[3] - eye[0], p[1] / p[3] - eye[1], p[2] / p[3] - eye[2]];
}

// the grid cells that hold a stretch of the view from a to b km ahead: a
// trapezoid with the eye at its apex; tan = its half width per km
function box(eye, dir, tan, a, b, s) {
  const xs = [], ns = [];
  for (const d of [a, b]) for (const side of [-1, 1]) {
    xs.push(eye[0] + d * (dir[0] - side * tan * dir[1]));
    ns.push(-eye[2] + d * (dir[1] + side * tan * dir[0]));
  }
  const i0 = Math.floor(Math.min(...xs) / s), j0 = Math.floor(Math.min(...ns) / s);
  return { i0, j0, nx: Math.floor(Math.max(...xs) / s) - i0 + 1, ny: Math.floor(Math.max(...ns) / s) - j0 + 1 };
}

// treeBands: where the bands lie for a camera ({ eye, inv, fovY, exag }, render
// space: x east, y up times exag, z south). groundKm is the real height under
// the eye. Each band is a stretch along the view (from, to km from the eye)
// and the block of cells that holds it, as far as its number of cells goes.
export function treeBands(cam, groundKm, tier, screenH) {
  const { eye, inv, fovY, exag } = cam;
  const above = eye[1] - groundKm * exag;
  if (!(above > 0) || above > MAX_ABOVE_KM * exag) return [];
  // the picture's lower corners: which way they look and where they meet the
  // ground (taken as flat; hills only hide some of it)
  const [l, r] = [-1, 1].map((x) => viewRay(inv, eye, x, -1));
  const [fl, fr] = [l, r].map((v) => Math.hypot(v[0], v[2]));
  if (!(fl > 1e-9 && fr > 1e-9) || !(l[1] < 0 && r[1] < 0)) return [];
  const a = [l[0] / fl, -l[2] / fl], b = [r[0] / fr, -r[2] / fr];
  const mid = [a[0] + b[0], a[1] + b[1]], m = Math.hypot(mid[0], mid[1]);
  if (!(m > 0.2)) return [];
  const dir = [mid[0] / m, mid[1] / m];
  const cos = a[0] * dir[0] + a[1] * dir[1];
  const tan = Math.sqrt(Math.max(0, 1 - cos * cos)) / cos + 0.02;
  let from = Math.min((above * fl) / -l[1], (above * fr) / -r[1]) * cos * 0.95;
  const px = (d) => (TREE_KM * exag * screenH) / (Math.hypot(d, above) * 2 * Math.tan(fovY / 2));
  const out = [];
  for (const { s, max, wide } of BANDS[tier]) {
    if (px(from) < MIN_PX) break;
    let lo = from, hi = from + 40;
    for (let i = 0; i < 14; i++) {
      const to = (lo + hi) / 2;
      const q = box(eye, dir, tan, from, to, s);
      if (q.nx * q.ny > max || px(to) < MIN_PX) hi = to;
      else lo = to;
    }
    if (lo - from < 4 * s) break;
    out.push({ s, wide, dir, from, to: lo, ...box(eye, dir, tan, from, lo, s) });
    from = lo;
  }
  return out;
}

const vs = `
attribute vec2 aPos;
uniform mat4 uMVP;
uniform float uExag;
uniform vec3 uEye;
uniform vec3 uLight;
uniform vec3 uShadowW;
uniform vec4 uBand;
uniform float uWide;
uniform float uLast;
uniform vec3 uAlong;
uniform vec2 uDir;
uniform float uCast;
${grid("W")}
${grid("C")}
uniform float uHasCore;
uniform sampler2D uSW;
uniform sampler2D uSC;
${NOISE}
${LAND}
varying vec2 vUv;
varying vec3 vCol;
varying vec4 vTree;
varying vec3 vRight;
varying float vDist;
float ground(vec2 xn) { return uHasCore > 0.5 && inC(xn, 1.0) ? hC(xn) : hW(xn); }
void main() {
  int n = int(uBand.w);
  vec2 cell = uBand.xy + vec2(float(gl_InstanceID % n), float(gl_InstanceID / n));
  float s = uBand.z;
  float r1 = vhash(cell), r2 = vhash(cell + 17.31), r3 = vhash(cell + 41.7), r4 = vhash(cell + 73.9);
  vec2 xn = (cell + 0.1 + 0.8 * vec2(r1, r2)) * s;
  vec4 land = landAt(landEdge(xn));
  // stands have gaps and thickets; open woodland comes in clumps
  float clump = vnoise(xn * 5.0) * 0.6 + vnoise(xn * 17.0 + 3.1) * 0.4;
  float share = land.a * mix(smoothstep(0.38, 0.72, clump) * 1.3, 0.6 + 0.6 * clump, land.a);
  float k = smoothstep(0.12, 0.6, land.a);
  float tall = mix(0.007, 0.025, k) * (0.45 + 0.8 * sqrt(r4));
  // bands hand over by size, so nothing pops
  float along = dot(xn - vec2(uEye.x, -uEye.z), uDir);
  float edge = (uAlong.y - uAlong.x) * 0.12;
  tall *= smoothstep(uAlong.x - 1e-4, uAlong.x + edge * uAlong.z, along + edge * uAlong.z * 0.5) * (1.0 - smoothstep(uAlong.y - edge * (1.0 + 2.5 * uLast), uAlong.y, along));
  vUv = vec2(aPos.x * 2.0 - 1.0, aPos.y);
  if (r3 > share || tall < 0.002) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float half_ = tall * mix(0.42, 0.21, k) * (0.8 + 0.4 * r1) * uWide;
  vec3 at = vec3(xn.x, (ground(xn) - 0.0012) * uExag, -xn.y);
  vec3 to = uEye - at;
  vRight = normalize(vec3(to.z, 0.0, -to.x));
  vec3 shs = uHasCore > 0.5 && inC(xn, 1.0) ? texture2D(uSC, uvC(xn)).rgb : texture2D(uSW, uvW(xn)).rgb;
  float sunny = dot(shs, uShadowW);
  vTree = vec4(k, r1, sunny, land.a);
  // juniper is grey-green, pine and fir darker; no two trees or stands the same
  vCol = mix(vec3(0.265, 0.28, 0.21), vec3(0.195, 0.24, 0.17), k) * (0.8 + 0.4 * r2) * (0.78 + 0.44 * vnoise(xn * 1.9 + 7.7));
  vCol.r += 0.02 * r4 * (1.0 - k);
  vec3 p = at + vRight * vUv.x * half_ + vec3(0.0, aPos.y * tall * uExag, 0.0);
  if (uCast > 0.5) {
    vec3 sun = normalize(uLight);
    vec2 away = -normalize(sun.xz + 1e-5) * vec2(1.0, -1.0);
    float reach = tall * min(5.0, length(sun.xz) / max(sun.y, 0.05)) * aPos.y;
    vec2 q = xn + away * reach + vec2(-away.y, away.x) * vUv.x * half_;
    p = vec3(q.x, (ground(q) + 0.0006) * uExag, -q.y);
  }
  vDist = distance(p, uEye);
  gl_Position = uMVP * vec4(p, 1.0);
}`;

const fs = `
uniform vec3 uEye;
uniform vec3 uLight;
uniform vec3 uFog;
uniform vec2 uFogK;
uniform float uCast;
uniform float uCut;
uniform float uCastK;
${SHINE}
varying vec2 vUv;
varying vec3 vCol;
varying vec4 vTree;
varying vec3 vRight;
varying float vDist;
void main() {
  float v = vUv.y;
  // a conifer is a ragged spire on a bare foot, a juniper a rounded crown
  float tier = fract(v * 6.0 + vTree.y * 3.0);
  float spire = pow(1.0 - v, 0.85) * (0.72 + 0.28 * (1.0 - tier)) * smoothstep(0.03, 0.12, v) + 0.06 * step(v, 0.12);
  float crown = sqrt(max(0.0, 1.0 - pow(abs(v * 1.9 - 0.95), 2.4))) * (0.86 + 0.14 * tier);
  float w = mix(crown, spire, vTree.x);
  float d = w - abs(vUv.x);
  float a = clamp(d / max(fwidth(vUv.x), 1e-4) + 0.5, 0.0, 1.0);
  if (a < uCut) discard;
  float fog = clamp(1.0 - exp(-max(vDist - uFogK.x, 0.0) * uFogK.y), 0.0, 1.0);
  if (uCast > 0.5) {
    // in closed forest the class colour already holds the shade
    gl_FragColor = vec4(vec3(0.02, 0.03, 0.05), a * uCastK * vTree.z * (1.0 - 0.75 * vTree.w) * (1.0 - fog));
    return;
  }
  float x = vUv.x / max(w, 0.05);
  vec3 face = normalize(vec3(-vRight.z, 0.0, vRight.x));
  vec3 n = normalize(vRight * x * 0.95 + face * sqrt(max(0.0, 1.0 - x * x)) * 0.8 + vec3(0.0, 0.45, 0.0));
  // needles let some light through: the sun wraps round the crown
  float lam = max(0.0, (dot(n, normalize(uLight)) + 0.3) / 1.3) * vTree.z;
  float sky = (0.4 + 0.6 * v) * (0.75 + 0.25 * abs(x));
  vec3 col = shoulder(vCol * shine(lam * (0.6 + 0.4 * v), sky));
  gl_FragColor = vec4(mix(col, uFog, fog), a);
}`;

export const treeSource = () => ({ vs: header(true, "vs") + vs, fs: header(true, "fs") + fs });
