// The towns by day: houses, larger buildings and yard trees where the land
// cover says the ground is built up (NLCD "urban", 250 m cells). That Bend and
// Redmond stand there is measured; where in a cell a house stands, its size,
// shape and colour are not known: they are scattered by a fixed hash, a
// drawing choice, not a survey. Each is one point sprite of its true size on
// screen, so far away they melt into the grey of the town. Pure: points and
// GLSL, no DOM, no GL.
import { header, grid, SHINE } from "./shaders.js";

export const URBAN = 2;
// sprites in a cell whose surroundings are built up all round (6.25 ha)
export const PER_CELL = 22;
// a cell counts when at least this many of the 25 cells around it are urban, so
// a road through the forest does not become a street of houses
export const MIN_NEAR = 8;
export const FLOATS = 5;

// houses line streets: STREETS to a cell (62 m apart), east-west in half of the
// town's square kilometres and north-south in the others, as far as SETBACK
// (share of a cell) on either side
export const STREETS = 4;
export const SETBACK = 0.056;

// a fixed hash, 0..1
export function hash(i, j, k) {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// townPoints: x km east, height km, z km (= -north), kind (0 house, 1 larger
// building, 2 tree) and a seed for each sprite. layer is the wide layer of the
// land cover (landcover.js decodeLandCover), height(x, n) gives metres or null.
export function townPoints(layer, height) {
  const { w, h, data } = layer;
  const urban = (c, r) => (c >= 0 && r >= 0 && c < w && r < h && data[r * w + c] === URBAN ? 1 : 0);
  const out = [];
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      if (!urban(c, r)) continue;
      let near = 0;
      for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) near += urban(c + x, r + y);
      if (near < MIN_NEAR) continue;
      const count = Math.round((PER_CELL * near) / 25);
      for (let k = 0; k < count; k++) {
        const pick = hash(c, r, 3 * k + 2);
        const seed = hash(r, c, k + 7919);
        let [u, v] = [hash(c, r, 3 * k), hash(c, r, 3 * k + 1)];
        if (pick >= 0.42) {
          v = (Math.floor(v * STREETS) + 0.5) / STREETS + (seed < 0.5 ? -SETBACK : SETBACK) + (hash(c, r, k + 104729) - 0.5) * 0.024;
          if (hash(c >> 2, r >> 2, 31) < 0.5) [u, v] = [v, u];
        }
        const x = (layer.x0 + (c + u - 0.5) * layer.cell) / 1000;
        const n = (layer.y0 - (r + v - 0.5) * layer.cell) / 1000;
        out.push(x, (height(x, n) ?? 0) / 1000, -n, pick < 0.42 ? 2 : pick > 0.955 ? 1 : 0, seed);
      }
    }
  }
  return new Float32Array(out);
}

const vs = `
attribute vec3 aPos;
attribute vec2 aKind;
uniform mat4 uMVP;
uniform float uExag;
uniform vec3 uEye;
uniform vec3 uLight;
uniform vec3 uShadowW;
uniform float uHalfH;
${grid("W")}
uniform sampler2D uSW;
varying vec2 vKind;
varying vec2 vHalf;
varying float vShare;
varying float vRoof;
varying float vWall;
varying float vDist;
void main() {
  vec3 p = vec3(aPos.x, aPos.y * uExag, aPos.z);
  vec3 to = uEye - p;
  vDist = length(to);
  // width, height and depth of the thing, km
  float s = 0.75 + 0.5 * aKind.y;
  vec3 size = aKind.x > 1.5 ? vec3(0.007, 0.013, 0.007) : aKind.x > 0.5 ? vec3(0.048, 0.009, 0.04) : vec3(0.016, 0.0065, 0.013);
  size *= s;
  // pixels per km at its distance; from above the depth of the roof shows too
  float sinE = clamp(to.y / vDist, 0.0, 1.0);
  vec4 q = uMVP * vec4(p + to * 0.002 + vec3(0.0, 0.5 * size.y * uExag, 0.0), 1.0);
  float px = length(vec3(uMVP[0][1], uMVP[1][1], uMVP[2][1])) * uHalfH / max(q.w, 1e-3);
  vec2 wh = px * vec2(size.x, size.y * uExag * sqrt(1.0 - sinE * sinE) + size.z * sinE);
  float side = max(max(wh.x, wh.y), 1.5);
  // thinner than a pixel: fainter by as much
  vShare = min(1.0, wh.x / 1.0) * min(1.0, wh.y / 1.0);
  vHalf = max(wh, vec2(1.0)) / side;
  vKind = aKind;
  float lit = dot(texture2D(uSW, uvW(vec2(p.x, -p.z))).rgb, uShadowW);
  vec3 l = normalize(uLight);
  vRoof = max(l.y, 0.0) * lit;
  vWall = max(dot(l, normalize(vec3(to.x, 0.0, to.z))), 0.0) * lit;
  gl_Position = vShare < 0.04 ? vec4(2.0, 2.0, 2.0, 1.0) : q;
  gl_PointSize = min(side, 48.0);
}`;

const fs = `
${SHINE}
uniform vec3 uFog;
uniform vec2 uFogK;
uniform float uRoofSnow;
varying vec2 vKind;
varying vec2 vHalf;
varying float vShare;
varying float vRoof;
varying float vWall;
varying float vDist;
void main() {
  // -1..1 over the thing itself, y up
  vec2 c = (gl_PointCoord - 0.5) * vec2(2.0, -2.0) / vHalf;
  if (abs(c.x) > 1.0 || abs(c.y) > 1.0) discard;
  float seed = fract(vKind.y * 7.31);
  vec3 col;
  if (vKind.x > 1.5) {
    // a yard tree: a rounded cone, lighter on top
    if (abs(c.x) > 1.0 - 0.75 * max(c.y, 0.0) - 0.3 * max(-c.y, 0.0)) discard;
    vec3 alb = mix(vec3(0.13, 0.19, 0.12), vec3(0.2, 0.23, 0.15), seed);
    col = alb * shine(mix(vWall, vRoof, 0.5 + 0.4 * c.y), 0.75 + 0.25 * c.y);
  } else {
    float flat_ = step(0.5, vKind.x);
    // a pitched roof narrows to the top, a flat one does not
    if (c.y > 0.0 && abs(c.x) > 1.0 - 0.4 * c.y * (1.0 - flat_)) discard;
    float roof = smoothstep(-0.12, 0.12, c.y - mix(0.0, -0.25, flat_));
    vec3 tile = seed < 0.4 ? vec3(0.23, 0.23, 0.24) : seed < 0.7 ? vec3(0.31, 0.26, 0.22) : vec3(0.42, 0.41, 0.4);
    vec3 paint = seed < 0.5 ? vec3(0.5, 0.45, 0.38) : vec3(0.58, 0.58, 0.55);
    tile = mix(tile, vec3(0.88, 0.9, 0.93), uRoofSnow);
    col = mix(paint * shine(vWall, 0.6), tile * shine(vRoof, 1.0), roof);
  }
  col = shoulder(col);
  float fog = 1.0 - exp(-max(vDist - uFogK.x, 0.0) * uFogK.y);
  col = mix(col, uFog, clamp(fog, 0.0, 1.0));
  gl_FragColor = vec4(col * vShare, vShare);
}`;

export const townSource = () => ({ vs: header(true, "vs") + vs, fs: header(true, "fs") + fs });
