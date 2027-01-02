import { GLSL as DETAIL } from "./detail.js";
import { HALO } from "./moon.js";
import { MAG_NORTH_DEG } from "./aurora.js";
import { EXTINCTION_GLSL, K_EYE } from "./extinction.js";
import { TOWN_GLSL } from "./lights.js";
import { ATMOS, RIM_DEG } from "./sky.js";
import { SHADOW_KM } from "./snow.js";
import { SHARE_MAX, PATCH_KM } from "./fires.js";

// GLSL for the world. Written once in ESSL 1.00 style; header() turns it into
// ESSL 3.00 for WebGL2. Heights live in RGBA8 textures (R = high byte, G = low
// byte of the quantised value); decoding is linear, so LINEAR filtering stays
// exact.

export function header(gl2, stage, defines = "") {
  if (gl2) {
    return stage === "vs"
      ? "#version 300 es\n#define attribute in\n#define varying out\n#define texture2D texture\nprecision highp float;\n" + defines
      : "#version 300 es\nprecision highp float;\n#define varying in\n#define texture2D texture\nout vec4 fragColor;\n#define gl_FragColor fragColor\n" + defines;
  }
  return stage === "vs" ? "precision highp float;\n" + defines : "#extension GL_OES_standard_derivatives : enable\nprecision highp float;\n" + defines;
}

// ---- the colour of the ground ----
// (here and not in a script of its own, because every script costs a request
// with its headers: limit W4)
// The colour of the ground from pictures of it (ground.webp, built once by
// dev/ground/groundcolor.py). Around Bend it is the open ground between the
// trees, 25 m a cell, from the aerial photos of summer 2024 with the trees and
// their shadows left out, and beside it (100 m a cell) the colour of the whole
// land there, trees and shade too, and how much of it the crowns cover.
// Beyond, it is the whole land as Sentinel-2 sees it in July, 250 m a
// cell. The photos' strips and haze were taken out by fitting them to the same
// satellite's surface reflectance, and the slope's share of the sun was divided
// out, so the scene's own light falls on it.

// where the parts lie in the picture (pixels: x, y of the corner, width,
// height) and on the ground (km: middle of the north west cell, cell size). The
// small picture for phones is the same at half the size
export const LAND_SIZE = [2048, 1760];
export const FINE = { at: [0, 0], size: [2048, 1408], geo: [-15.3475, 14.7075, 0.025] };
export const FINE_COVER = { at: [0, 1408], size: [512, 352], geo: [-15.31, 14.67, 0.1] };
export const FINE_WHOLE = { at: [512, 1408], size: [512, 352], geo: [-15.31, 14.67, 0.1] };
export const WIDE = { at: [1024, 1408], size: [464, 334], geo: [-62.316, 42.254, 0.25] };
export const WIDE_COVER = { at: [1488, 1408], size: [232, 167], geo: [-62.191, 42.129, 0.5] };

// landMatches: is this the picture the numbers above belong to?
export const landMatches = (img) => [1, 2].some((k) => img.width * k === LAND_SIZE[0] && img.height * k === LAND_SIZE[1]);

// What the months do to green open ground (fields, lawns, meadows, not trees):
// red, green and blue against July, from the irrigated fields around Bend in one
// clear Sentinel-2 scene of every month of 2024 to 2026, for display values
// (the reflectance ratio to the power 1/2.2)
export const MONTHS = [
  [1.4, 0.99, 1.09], [1.51, 1.07, 1.15], [1.44, 1.02, 1.1], [1.25, 1.04, 1.12], [1.22, 1.04, 1.13], [1.13, 1.05, 1.06],
  [1, 1, 1], [1.04, 0.97, 0.96], [0.93, 0.88, 0.9], [1.09, 0.93, 0.92], [1.19, 0.91, 0.96], [1.33, 0.95, 1],
];
// season: the same for a moment (ms), from the middle of one month to the next
export function season(ms) {
  const d = new Date(ms);
  const at = d.getUTCMonth() + (d.getUTCDate() - 15) / 30 + 12;
  const i = Math.floor(at), f = at - i;
  return MONTHS[i % 12].map((v, c) => v * (1 - f) + MONTHS[(i + 1) % 12][c] * f);
}

// the mean ground colour and height (km) of the map's west and east edges, for
// the land drawn beyond them (shaders.js beyond); measured from the picture
export const EDGES = { west: { rgb: [0.236, 0.281, 0.217], km: 0.76 }, east: { rgb: [0.394, 0.36, 0.311], km: 1.2 } };

// a mean tree (km) and the sizes on screen (pixels) between which the far trees
// (trees.js) melt into the ground colour
export const TREE_KM = 0.018;
export const FADE_PX = [0.5, 1.2];
// where trees are drawn but small, this much of what the crowns hide of the
// ground keeps the forest's colour: the trees between and under them
const UNDER = 0.8;

// sunlit needles in the photos: the pines and junipers of the lower ground, the
// firs and hemlocks above
const CROWN_LOW = [0.24, 0.265, 0.215], CROWN_HIGH = [0.19, 0.225, 0.185];

// The picture holds how much light the land gives back. A camera set for this
// land, not for the snow above it, shows it lighter and a little greener: how
// much, from the 2024 photos laid over the same view. Dark ground (lava, closed
// forest: DIM) keeps its own tone, or it would turn to sand. A drawing choice
const EXPOSE = [1.32, 1.33, 1.24];
const DIM = [0.24, 0.36];
export const exposed = (rgb) => rgb.map((v, i) => v * EXPOSE[i]);

// how much lighter or darker the open ground is inside a cell, light to dark, at
// 30 m and at 7 m, and the places along a pixel it is averaged over
const GRAIN = [0.2, 0.22];
const LAND_TAPS = 4;

const vec = (a) => `vec${a.length}(${a.map((v) => (Number.isInteger(v) ? v.toFixed(1) : v)).join(", ")})`;
const part = (p) => `${vec([...p.at, ...p.size])}, ${vec(p.geo)}`;

// GLSL for the surface fragment shader. landAt gives the colour of the open
// ground at xn (km east, km north) and the share of it under crowns; beyond the
// fine part gFineLand is 0 and the colour holds the trees already. gWhole is the
// colour of all of it from above, trees too. Needs vnoise (shaders.js NOISE).
export const LAND = `
uniform sampler2D uLand;
uniform float uLandOn;
uniform vec3 uSeason;
float gFineLand = 0.0;
vec3 gWhole;
// one part of the picture, kept off its rim so the parts never bleed
vec3 landPart(vec2 xn, vec4 at, vec3 geo) {
  vec2 cr = clamp(vec2(xn.x - geo.x, geo.y - xn.y) / geo.z, vec2(0.5), at.zw - 1.5);
  return texture2D(uLand, (at.xy + cr + 0.5) / ${vec(LAND_SIZE)}).rgb;
}
vec3 turned(vec3 c, float green) {
  vec3 t = c * uSeason;
  t.r = min(t.r, max(c.r, t.g * 1.06));
  return mix(c, t, green);
}
vec4 landAt(vec2 xn) {
  vec2 e = min(xn - ${vec([FINE.geo[0], FINE.geo[1] - FINE.size[1] * FINE.geo[2]])}, ${vec([FINE.geo[0] + FINE.size[0] * FINE.geo[2], FINE.geo[1]])} - xn);
  // the fine part gives way over its last kilometre
  gFineLand = clamp(min(e.x, e.y), 0.0, 1.0);
  vec4 land = vec4(0.0);
  if (gFineLand < 1.0) land = vec4(landPart(xn, ${part(WIDE)}), landPart(xn, ${part(WIDE_COVER)}).g);
  gWhole = land.rgb;
  if (gFineLand > 0.0) gWhole = mix(gWhole, landPart(xn, ${part(FINE_WHOLE)}), gFineLand);
  if (gFineLand > 0.0) land = mix(land, vec4(landPart(xn, ${part(FINE)}), landPart(xn, ${part(FINE_COVER)}).g), gFineLand);
  // green open ground turns with the year, but never past straw to red
  float green = smoothstep(0.01, 0.1, (land.g - land.r) / (land.g + land.r + 1e-3)) * (1.0 - land.a);
  land.rgb = turned(land.rgb, green);
  gWhole = turned(gWhole, green);
  return land;
}
// the edge of a meadow is ragged, not a row of 25 m squares: the place looked
// up is moved by up to 12 m by noise finer than a cell
vec2 landEdge(vec2 xn) {
  vec2 a = vec2(vnoise(xn * 47.0), vnoise(xn * 47.0 + 37.2)) - 0.5;
  return xn + a * 0.024;
}
// inside a cell the ground is not one flat colour: brush, bare soil and tracks
// make it lighter or darker over 30 and, near the eye, 7 m, by as much as the
// 1 m photos show (GRAIN; where it is lighter is a drawing choice). Seen from
// low down a pixel is a strip, long away from the eye and narrow across: the
// tone is averaged over LAND_TAPS places along it, so it stays sharp across. It
// fades before it is finer than what one place stands for, so nothing shimmers.
// dx, dy: how xn (km) changes to the next pixel. Mean 1
float landTone(vec2 xn, vec2 dx, vec2 dy) {
  vec2 far = dot(dx, dx) > dot(dy, dy) ? dx : dy;
  int taps = length(far) > 0.01 ? ${LAND_TAPS} : 1;
  float px = max(min(length(dx), length(dy)), length(far) / float(taps));
  float t = 0.0;
  float b = ${GRAIN[0]} * (1.0 - smoothstep(0.008, 0.03, px)) / float(taps);
  float c = ${GRAIN[1]} * (1.0 - smoothstep(0.002, 0.007, length(far)));
  if (b > 0.0) {
    for (int i = 0; i < taps; i++) {
      vec2 q = xn + far * ((float(i) + 0.5) / float(taps) - 0.5);
      t += (vnoise(q * 34.0) - 0.5) * b;
    }
  }
  if (c > 0.0) t += (vnoise(xn * 150.0 + 19.0) - 0.5) * c;
  return 1.0 + t;
}
`;

// ---- the programs' parts ----
// one height grid: texture, geo = (x0 km, y0 km north of cell (0,0), cell km),
// size = (w, h), range = (min km, step km)
export const grid = (n) => `
uniform sampler2D u${n};
uniform vec3 u${n}Geo;
uniform vec2 u${n}Size;
uniform vec2 u${n}Range;
vec2 uv${n}(vec2 xn) {
  vec2 cr = vec2((xn.x - u${n}Geo.x) / u${n}Geo.z, (u${n}Geo.y - xn.y) / u${n}Geo.z);
  return (cr + 0.5) / u${n}Size;
}
float h${n}(vec2 xn) {
  vec4 c = texture2D(u${n}, uv${n}(xn));
  return u${n}Range.x + (c.r * 65280.0 + c.g * 255.0) * u${n}Range.y;
}
bool in${n}(vec2 xn, float m) {
  vec2 uv = uv${n}(xn);
  vec2 e = m / u${n}Size;
  return uv.x > e.x && uv.y > e.y && uv.x < 1.0 - e.x && uv.y < 1.0 - e.y;
}`;

// The fine grid ("C") is one texture of two places with the same cells: the
// mountains (uCGeo, uCSize) and, in the rows under them, the ground around Bend
// (uCTown: x0, y0 km of its first cell, then its width and height in cells; no
// width, no town). The functions keep the names of grid(), so nothing that
// reads the fine grid has to know.
export const coreGrid = `
uniform sampler2D uC;
uniform vec3 uCGeo;
uniform vec2 uCSize;
uniform vec2 uCRange;
uniform vec4 uCTown;
uniform vec2 uCAtlas;
bool inTown(vec2 xn, float m) {
  vec2 cr = vec2(xn.x - uCTown.x, uCTown.y - xn.y) / uCGeo.z + 0.5;
  return uCTown.z > 0.0 && cr.x > m && cr.y > m && cr.x < uCTown.z - m && cr.y < uCTown.w - m;
}
vec2 uvC(vec2 xn) {
  bool town = inTown(xn, 0.0);
  vec2 from = town ? uCTown.xy : uCGeo.xy;
  vec2 cr = vec2(xn.x - from.x, from.y - xn.y) / uCGeo.z + 0.5;
  if (town) cr.y += uCSize.y;
  return cr / uCAtlas;
}
float hC(vec2 xn) {
  vec4 c = texture2D(uC, uvC(xn));
  return uCRange.x + (c.r * 65280.0 + c.g * 255.0) * uCRange.y;
}
bool inC(vec2 xn, float m) {
  vec2 cr = vec2(xn.x - uCGeo.x, uCGeo.y - xn.y) / uCGeo.z + 0.5;
  return (cr.x > m && cr.y > m && cr.x < uCSize.x - m && cr.y < uCSize.y - m) || inTown(xn, m);
}`;

const surfaceVS = `
attribute vec3 aPos;
uniform mat4 uMVP;
uniform float uExag;
uniform float uLower;
uniform vec3 uEye;
${grid("W")}
${coreGrid}
uniform float uHasCore;
varying vec3 vPos;
varying float vDist;
void main() {
  vec2 xn = vec2(aPos.x, -aPos.z);
  float h = aPos.y;
  // the wide mesh dips under the core grid so the finer mesh wins the depth test
  float lower = uLower > 0.0 && uHasCore > 0.5 && inC(xn, 2.0) ? uLower : 0.0;
  vec3 p = vec3(aPos.x, h * uExag - lower, aPos.z);
  vPos = vec3(aPos.x, h, aPos.z);
  vDist = distance(p, uEye);
  gl_Position = uMVP * vec4(p, 1.0);
}`;

// cheap hash without sin (after Dave Hoskins, "Hash without Sine")
export const NOISE = `
float vhash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 s = f * f * (3.0 - 2.0 * f);
  return mix(mix(vhash(i), vhash(i + vec2(1.0, 0.0)), s.x), mix(vhash(i + vec2(0.0, 1.0)), vhash(i + vec2(1.0, 1.0)), s.x), s.y);
}`;

// live weather: precipitation texture over the radar box (wx.precipTexture);
// geo = (x0 km, n0 km, km per column, km per row)
const WX = `
uniform sampler2D uWx;
uniform vec4 uWxGeo;
uniform vec2 uWxSize;
uniform float uWxOn;
vec4 wxAt(vec2 xn) {
  vec2 uv = vec2((xn.x - uWxGeo.x) / uWxGeo.z, (uWxGeo.y - xn.y) / uWxGeo.w) / uWxSize;
  if (uWxOn < 0.5 || uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture2D(uWx, uv);
}`;

// cloud placement from the satellite (sat.js): R = cover, north row first;
// box = (west, south, east, north) km
const SAT = `
uniform sampler2D uSat;
uniform vec4 uSatBox;
uniform float uSatOn;
float satAt(vec2 xn) {
  vec2 uv = (xn - uSatBox.xy) / (uSatBox.zw - uSatBox.xy);
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
  return texture2D(uSat, vec2(uv.x, 1.0 - uv.y)).r;
}`;

// Relief finer than the 10 m maps, made up (tier 3 only): the eye comes close
// enough to slopes that the 25 m picture and the 10 m slopes go soft. Steep
// ground gets ribs and gullies down the fall line (90 and 30 m apart, and
// wandering a little as gullies do; rock is lighter on the ribs and sheds its
// snow there), dark bare ground (lava, cinders) gets hummocks 30 m across, and
// forest too far for its trees to be drawn gets crowns with gaps between them. The noise is fixed to the ground, so it is the same on every visit
// and never repeats. Each scale goes before it is finer than a few pixels (px,
// km), so it adds nothing that shimmers and costs nothing far away.
// micro returns the slope to add (east, north) and the factor for the colour;
// gRib is what the ribs take off the snow's ragged edge (ragged), so rock on
// a rib sheds its snow. Needs NOISE.
const MICRO = `
uniform float uMicro;
float gRib = 0.0;
vec3 vnoiseD(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  float a = vhash(i), b = vhash(i + vec2(1.0, 0.0)), c = vhash(i + vec2(0.0, 1.0)), k = a - b - c + vhash(i + 1.0);
  return vec3(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, 6.0 * f * (1.0 - f) * vec2(b - a + k * u.y, c - a + k * u.x));
}
vec3 rib(vec2 xn, float j, float f, float m) {
  float t = mod(j, 4.0) * 0.7854;
  vec2 ax = vec2(cos(t), sin(t)), pr = vec2(-ax.y, ax.x);
  vec3 v = vnoiseD(vec2(dot(xn, pr) * f + m, dot(xn, ax) * 0.4 * f));
  float c = 2.0 * v.x - 1.0;
  return vec3(1.0 - c * c, -4.0 * c * f * (pr * v.y + ax * 0.4 * v.z));
}
vec3 ribs(vec2 xn, vec3 n, float f) {
  float s = mod(atan(n.z, -n.x), 3.1416) / 0.7854;
  float w = smoothstep(0.35, 0.65, fract(s)), m = vnoise(xn * f * 0.3 + 5.0) * 1.2;
  vec3 r = rib(xn, floor(s), f, m);
  if (w > 0.0) r = mix(r, rib(xn, floor(s) + 1.0, f, m), w);
  return r;
}
vec3 micro(vec2 xn, vec3 n, float px, float canopy, float lum) {
  if (uMicro < 0.5 || px > 0.03) return vec3(0.0, 0.0, 1.0);
  float f1 = 1.0 - smoothstep(0.015, 0.03, px), f2 = 1.0 - smoothstep(0.005, 0.01, px), f3 = 1.0 - smoothstep(0.0013, 0.0027, px);
  float kr = smoothstep(0.08, 0.3, 1.0 - n.y) * (1.0 - 0.7 * canopy);
  float bare = (1.0 - gCrown) * (1.0 - smoothstep(0.1, 0.18, lum));
  float ridge = 0.0;
  vec2 g = vec2(0.0);
  if (kr > 0.01) {
    vec3 a = ribs(xn, n, 11.0) * f1;
    ridge = (a.x - 0.8 * f1) * 0.6;
    g = a.yz * 0.0045;
    if (f2 > 0.0) {
      a = ribs(xn, n, 33.0) * f2;
      ridge += (a.x - 0.8 * f2) * 0.4;
      g += a.yz * 0.0022;
    }
    g *= kr;
  }
  if (f2 > 0.0 && bare > 0.01) g += vnoiseD(xn * 33.0 + 71.0).yz * 0.0025 * bare * f2;
  gRib = kr * ridge;
  float c = 1.0 + 0.3 * kr * ridge;
  // a forest too far for its trees to be drawn: clumps 25 m across, and crowns
  // with dark gaps between them 8 m across, light or not
  if (canopy > 0.05 && f2 > 0.0) c *= 1.0 + 0.35 * canopy * ((vnoise(xn * 40.0 + 13.0) - 0.5) * 0.5 * f2 + (smoothstep(0.3, 0.7, vnoise(xn * 120.0 + 3.0)) - 0.5) * f3);
  return vec3(g * uExag, c);
}`;

// no depth under this (mm) shows, by the largest the noise can make it: 15 / 1.68
export const DEPTH_MM = 8.5;
// snow on the ground (snow.js): mode 0 the fixed line at uSnowKm, 1 the
// SNODAS depth grid (texture R = depth / 10 mm, G = has data; geo as WX),
// 2 the SNOTEL fit (depth = (h - zero km) * mm per km). Depth becomes cover
// with our own terrain: within a 1 km model cell more snow higher up and
// less lower down, more on north faces, none on steep rock, patchy where
// thin, and partly hidden under the forest canopy. Needs hAt and vnoise.
// What a model cell or a fixed line cannot know is drawn, not measured: the
// ragged edge, rock showing on steep faces, and the wind's work on the surface.
const SNOW = `
uniform float uSnowMode;
uniform sampler2D uSnowTex;
uniform vec4 uSnowGeo;
uniform vec2 uSnowSize;
uniform vec3 uSnowFit;
// noise about zero over 200, 60 and 16 m; each scale goes before it is finer than
// the pixel (gPx, km)
float gPx = 0.0;
float ragged(vec2 xn) {
  float r = (vnoise(xn * 5.0 + 2.7) - 0.5) * 0.5 * (1.0 - smoothstep(0.06, 0.2, gPx));
  if (gPx < 0.05) r += (vnoise(xn * 17.0 + 8.1) - 0.5) * 0.34 * (1.0 - smoothstep(0.018, 0.05, gPx));
  if (gPx < 0.014) r += (vnoise(xn * 61.0) - 0.5) * 0.26 * (1.0 - smoothstep(0.005, 0.014, gPx));
  return r - gRib;
}
// steep rock sheds its snow, in ribs and gullies, however much has fallen
float bareRock(float r, float slope) { return 0.9 * smoothstep(0.36, 0.56, slope - 0.3 * r); }
// lower on north faces and in hollows, broken up where it ends
float snowLine(float r, float h, float slope, vec3 n) {
  float at = h + (0.5 - slope) * 0.25 - 0.18 * n.z + 0.34 * r;
  return smoothstep(uSnowKm - 0.05, uSnowKm + 0.05, at) * (1.0 - bareRock(r, slope));
}
// the share of the ground that a depth (mm) hides: patchy where it is thin
// (patchy 0 to 1, about 0.5). Below DEPTH_MM it is none, whatever the noise
float depthCover(float mm, float patchy, float r, float slope) {
  float c = smoothstep(15.0, 60.0, mm * max(0.6 + 0.8 * patchy + 0.5 * r, 0.0));
  return c * (1.0 - bareRock(r, slope));
}
// how the wind leaves the surface: the slope (east, north) of drifts and
// ripples some tens of metres long
vec2 drifts(vec2 xn) {
  vec2 g = vec2(0.0);
  if (gPx < 0.03) {
    vec2 q = xn * vec2(13.0, 21.0);
    float a = vnoise(q);
    g += vec2(vnoise(q + vec2(0.25, 0.0)) - a, vnoise(q + vec2(0.0, 0.25)) - a) * 0.8 * (1.0 - smoothstep(0.01, 0.03, gPx));
  }
  if (gPx < 0.009 && uHasCore > 0.5) {
    vec2 q = xn * vec2(47.0, 83.0) + 5.0;
    float a = vnoise(q);
    g += vec2(vnoise(q + vec2(0.25, 0.0)) - a, vnoise(q + vec2(0.0, 0.25)) - a) * 0.6 * (1.0 - smoothstep(0.003, 0.009, gPx));
  }
  return g;
}
float snowCover(vec2 xn, float h, float slope, vec3 n) {
  // well under the line nothing is worked out
  if (uSnowMode < 0.5 && h < uSnowKm - 0.6) return 0.0;
  if (uSnowMode < 0.5) return snowLine(ragged(xn), h, slope, n);
  float mm;
  if (uSnowMode < 1.5) {
    vec2 cell = vec2((xn.x - uSnowGeo.x) / uSnowGeo.z, (uSnowGeo.y - xn.y) / uSnowGeo.w);
    vec2 uv = cell / uSnowSize;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return snowLine(ragged(xn), h, slope, n);
    vec4 t = texture2D(uSnowTex, uv);
    if (t.g < 0.5) return snowLine(ragged(xn), h, slope, n);
    vec2 cc = floor(cell) + 0.5;
    float hc = hAt(vec2(uSnowGeo.x + cc.x * uSnowGeo.z, uSnowGeo.y - cc.y * uSnowGeo.w));
    mm = t.r * 2550.0 * clamp(1.0 + (h - hc) * 2.0, 0.3, 2.0);
  } else {
    mm = max(h - uSnowFit.x, 0.0) * uSnowFit.y;
    // the rain shadow east of the crest (snow.js rainShadow)
    float east = max(xn.x - uSnowFit.z, 0.0) / ${SHADOW_KM.toFixed(1)};
    mm /= 1.0 + east * east * east;
  }
  float horiz = length(n.xz);
  mm *= 1.0 - 0.35 * (n.z / max(horiz, 1e-3)) * clamp(horiz * 3.0, 0.0, 1.0);
  mm *= 1.0 - smoothstep(0.55, 0.85, slope);
  if (mm < ${DEPTH_MM.toFixed(1)}) return 0.0;
  float c = depthCover(mm, vnoise(xn * 3.0) * 0.6 + vnoise(xn * 9.0) * 0.4, ragged(xn), slope);
  // the forest canopy (the band between the high desert and the tree line)
  // stands over the snow: seen from above about half shows through, and less
  // the lower the eye (gLook = 1 / sin of its angle over the ground), because
  // the line of sight then crosses more crowns (Beer-Lambert gap fraction).
  // With land cover the share comes from the class here (gCanopy), else from
  // height and slope
  float canopy = gCanopy >= 0.0 ? gCanopy : smoothstep(1.2, 1.45, h) * (1.0 - smoothstep(1.9, 2.2, h)) * (1.0 - smoothstep(0.35, 0.6, slope));
  return c * pow(1.0 - canopy * (0.35 + 0.3 * vnoise(xn * 14.0)), gLook);
}`;

// active fires (fires.js): R the satellite pixel footprints, G the share of
// 30 m patches alight in them (of SHARE_MAX); box = (west x km, north n km,
// width km, height km). A flame is thousands of times brighter than the night
// ground, so even a patch far smaller than a screen pixel shows; in daylight
// it is only a glint and the burnt ground shows instead.
const FIRE = `
uniform float uFireOn;
uniform float uFireNight;
uniform sampler2D uFire;
uniform vec4 uFireBox;
vec2 fireAt(vec2 xn, float blur) {
  return texture2D(uFire, vec2((xn.x - uFireBox.x) / uFireBox.z, (uFireBox.y - xn.y) / uFireBox.w), blur).rg;
}
vec3 burnt(vec3 col, vec2 xn) {
  return col * (1.0 - fireAt(xn, 0.0).r * (0.3 + 0.3 * vnoise(xn * 9.0)));
}
vec3 fireGlow(vec3 col, vec2 xn, float fog) {
  float share = fireAt(xn, 0.0).g * ${SHARE_MAX.toFixed(2)};
  vec2 q = xn / ${PATCH_KM.toFixed(3)};
  // patches smaller than a screen pixel melt into their average
  float far = smoothstep(0.5, 2.0, max(length(dFdx(q)), length(dFdy(q))));
  vec2 cell = floor(q);
  float r = length(fract(q) - 0.5);
  float spot = vhash(cell) < share ? (1.0 - smoothstep(0.15, 0.5, r)) : 0.0;
  float lit = mix(spot, share, far);
  float gain = mix(0.5, 25.0, uFireNight);
  float k = (1.0 - exp(-gain * lit)) * (1.0 - 0.5 * fog);
  vec3 hot = mix(vec3(1.0, 0.36, 0.08), vec3(1.0, 0.7, 0.32), k);
  // light on the smoke and ground around it, at night
  float around = 1.0 - exp(-12.0 * fireAt(xn, 2.5).g * ${SHARE_MAX.toFixed(2)});
  col += vec3(0.20, 0.065, 0.012) * around * uFireNight * (1.0 - fog);
  return mix(col, hot, k);
}`;

// Aerial perspective, for everything that stands or lies on the ground. Haze
// (droplets and dust, uFogK: its start and density) takes all colours alike.
// Clean air takes blue far more than red (Rayleigh scattering: AIR, per km at
// sea level), so dark land goes blue with distance and snow stays warm. It adds
// up as light, not as screen values, or dark land far off comes out too dark.
// Both get thinner with height, haze sooner (AIR_KM, HAZE_KM: the height that
// leaves 1 / e), so from high up there is less in the way (thinAir). AIR adds
// to the haze, whose own share is HAZE_SHARE. What the air sends back is the
// colour of the sky at the horizon in that direction: bright toward a low sun,
// duller and redder opposite it (uFogDir, sky.js; zero keeps one colour all
// round).
export const AIR = [0.0058, 0.0135, 0.029], HAZE_SHARE = 0.85;
const AIR_KM = 8, HAZE_KM = 2, LAND_KM = 1.2;
// the haze of a clear day at most; what is denser (fog, smoke) stays as measured
export const CLEAR_HAZE = 0.022;
// what is left of clean air (of sea level's) and of a clear day's haze (of that
// over the high desert) on the mean way from the eye, km above sea level, to
// the land
export function thinAir(eyeKm) {
  const up = Math.max(0.01, eyeKm - LAND_KM);
  const mean = (h) => (h * (1 - Math.exp(-up / h))) / up;
  return [Math.exp(-LAND_KM / AIR_KM) * mean(AIR_KM), mean(HAZE_KM)];
}
// a colour through the air, light added up as light
export const THROUGH = `
vec3 through(vec3 air, vec3 col, vec3 left) {
  return pow(mix(pow(air, vec3(2.2)), pow(max(col, 0.0), vec3(2.2)), left), vec3(1.0 / 2.2));
}`;
export const HAZE = `${THROUGH}
uniform vec3 uFog;
uniform vec2 uFogK;
uniform mat3 uFogDir;
uniform vec2 uFogSun;
uniform vec2 uThin;
// to: the way there from the eye, x and z in render space
vec3 airlight(vec2 to) {
  float c = dot(normalize(to + 1e-6), uFogSun);
  return clamp(uFog + uFogDir * vec3(1.0, c, c * c), 0.0, 1.0);
}
vec3 clearAir(float d) {
  float haze = uFogK.y - min(uFogK.y, ${CLEAR_HAZE}) * (1.0 - uThin.y);
  return exp(-(${HAZE_SHARE.toFixed(2)} * max(d - uFogK.x, 0.0) * haze + d * uThin.x * vec3(${AIR.map((v) => v.toFixed(4)).join(", ")})));
}
vec3 hazed(vec3 col, float d, vec2 to) { return through(airlight(to), col, clearAir(d)); }`;

// the sunlight the volumes of cloud leave (clouds.js) on the ground and on what
// stands on it, 1 without them: points on one ray of the sun share a texel, at
// two heights. Needs uExag
export const SHADE = `
uniform float uShadeOn;
uniform sampler2D uShadeMap;
uniform vec4 uShadeAt;
uniform vec3 uShadeSun;
float sunLeft(vec2 xn, float h) {
  if (uShadeOn < 0.5) return 1.0;
  vec2 per = uShadeSun.xz * vec2(1.0, -1.0) / max(uShadeSun.y, 0.03) * uExag;
  vec2 lo = (xn - per * (h - uShadeAt.z) - uShadeAt.xy) / uShadeAt.w;
  vec2 hi = (xn - per * (h - uShadeAt.z - 1.6) - uShadeAt.xy) / uShadeAt.w;
  return mix(texture2D(uShadeMap, lo * 0.5 + 0.5).r, texture2D(uShadeMap, hi * 0.5 + 0.5).g, clamp((h - uShadeAt.z) / 1.6, 0.0, 1.0));
}`;

// sunlight and skylight on a surface, and the picture's bright end; shared by
// the ground and the trees (trees.js)
export const SHINE = `
uniform vec3 uSun;
uniform vec3 uAmb;
uniform float uLin;
vec3 shineIn(float lam, float sky, vec3 amb) {
  // sun and sky add up as light, not as screen values; back on the screen
  // with the extra contrast a camera gives a picture (2.2 / 1.65 = 1.33)
  vec3 s = uSun * lam + amb * sky;
  if (uLin > 0.0) s = mix(s, pow(pow(uSun, vec3(2.2)) * lam + pow(amb, vec3(2.2)) * sky, vec3(1.0 / 1.65)) * 1.12, uLin);
  return s;
}
vec3 shine(float lam, float sky) { return shineIn(lam, sky, uAmb); }
// a film-like shoulder: sunlit snow keeps its shape instead of clipping
vec3 shoulder(vec3 col) {
  return min(col, 0.7) + 0.3 * (1.0 - exp(-max(col - 0.7, 0.0) / 0.36));
}`;

const surfaceFS = `
uniform float uExag;
uniform vec3 uLight;
${SHINE}
${HAZE}
uniform vec3 uInk;
uniform float uInkK;
uniform float uSnowKm;
uniform float uGlow;
uniform vec3 uGlowCol;
uniform float uContour;
${grid("W")}
${coreGrid}
uniform float uHasCore;
uniform sampler2D uSW;
uniform sampler2D uSC;
uniform vec3 uShadowW;
uniform vec2 uDrift;
uniform float uCloud;
uniform vec3 uAmbOpen;
uniform float uValley;
uniform float uCover;
uniform float uDeckKm;
varying vec3 vPos;
varying float vDist;
${NOISE}
${WX}
${SAT}
${DETAIL}
${LAND}
${SHADE}
uniform vec3 uEye;
// a mean tree's height in pixels a kilometre from the eye, and whether trees stand
uniform float uTreePx;
uniform float uStand;
float gCanopy = -1.0;
// the crowns' share of the ground by the land cover, drawn trees or not
float gCrown = 0.0;
float gLook = 1.0;
float hAt(vec2 xn) { return uHasCore > 0.5 && inC(xn, 1.0) ? hC(xn) : hW(xn); }
${MICRO}
${SNOW}
${FIRE}
void main() {
  vec2 xn = vec2(vPos.x, -vPos.z);
  bool core = uHasCore > 0.5 && inC(xn, 1.0);
  // normal in exaggerated world space (x east, y up, z south), from the one
  // worked out for each cell (gl.js packHeights)
  vec2 q = ((core ? texture2D(uC, uvC(xn)) : texture2D(uW, uvW(xn))).ba * 255.0 - 128.0) / 127.0;
  vec3 n = normalize(vec3(q.x * uExag, sqrt(max(1.0 - dot(q, q), 0.0)), q.y * uExag));
  // 1/3 arc-second detail over the core (tiers 2 and 3): the 10 m slope
  // beyond the 75 m mesh, and sky view from the 10 m horizons
  float dAO = 1.0;
  if (core && uDetailAmt > 0.0) {
    vec3 dt = detailTexel(xn);
    float da = detailAmount(vDist, xn);
    n = detailNormal(n, dt, da);
    dAO = detailAO(dt, da);
  }
  float h = vPos.y;
  float slope = 1.0 - n.y;
  // tone bands: high desert, forest, rock, snow (kept low in chroma)
  vec3 desert = vec3(0.4, 0.38, 0.34);
  vec3 forest = vec3(0.19, 0.22, 0.2);
  vec3 rock = vec3(0.4, 0.39, 0.38);
  vec3 snow = vec3(0.93, 0.95, 0.98);
  vec3 alb = mix(desert, forest, smoothstep(1.2, 1.45, h));
  alb = mix(alb, rock, smoothstep(1.95, 2.25, h) * 0.85 + smoothstep(0.35, 0.6, slope) * 0.4);
  gLook = clamp(length(uEye - vPos) / max(uEye.y - vPos.y, 1e-3), 1.0, 6.0);
  // the pictures' colour replaces the height bands. Up close the trees stand on
  // the open ground themselves (trees.js); where they are too far to be drawn,
  // the ground takes on their colour, and the lower the eye the more of it,
  // because the line of sight then crosses more crowns
  if (uLandOn > 0.5) {
    vec4 land = landAt(landEdge(xn));
    float px = uTreePx / max(length(uEye - vPos), 1e-3);
    // of a closed forest much is finer than what is drawn, less of it near: as
    // much of the ground takes on the forest's colour as crowns hide of it
    float seen = 1.0 - pow(1.0 - min(land.a, 0.98), min(gLook, 3.0));
    float stand = (1.0 - ${UNDER.toFixed(2)} * seen * (1.0 - smoothstep(4.0, 24.0, px))) * smoothstep(${FADE_PX[0].toFixed(1)}, ${FADE_PX[1].toFixed(1)}, px);
    float far = gFineLand * (1.0 - uStand * stand);
    vec3 crowns = mix(vec3(${CROWN_LOW.join(", ")}), vec3(${CROWN_HIGH.join(", ")}), smoothstep(1.35, 1.75, h));
    // gWhole holds the crowns' share from above: what is still missing of it
    float more = max(0.0, seen - land.a) / (1.0 - min(land.a, 0.98));
    alb = mix(land.rgb, mix(gWhole, crowns, more), far);
    alb *= mix(vec3(1.0), vec3(${EXPOSE.join(", ")}), smoothstep(${DIM[0]}, ${DIM[1]}, dot(alb, vec3(0.3, 0.6, 0.1))));
    gCanopy = land.a * mix(1.0, far, gFineLand);
    gCrown = land.a;
  }
  if (uFireOn > 0.5) alb = burnt(alb, xn);
  // what a pixel covers: narrow across the view, long away from it
  vec2 dx = dFdx(xn), dy = dFdy(xn);
  vec2 across = vec2(length(dx), length(dy));
  gPx = max(min(across.x, across.y), max(across.x, across.y) / 3.0);
  vec3 mi = micro(xn, n, gPx, max(gCanopy, 0.0), dot(alb, vec3(0.3, 0.6, 0.1)));
  alb *= mi.z;
  float sn = snowCover(xn, h, slope, n);
  // the ground's own tone, where the snow leaves any of it to see
  if (uLandOn > 0.5 && sn < 0.97) alb *= landTone(xn, dx, dy);
  alb = mix(alb, snow, clamp(sn, 0.0, 1.0));
  // snow lies smoother than the ground under it
  n = normalize(n + vec3(-mi.x, 0.0, mi.y) * (1.0 - 0.6 * clamp(sn, 0.0, 1.0)));
  if (sn > 0.05) {
    vec2 g = drifts(xn) * sn;
    n = normalize(n + vec3(-g.x, 0.0, g.y));
  }
  // baked cast shadows for the night, day and dusk lights, blended by theme
  vec3 shs = core ? texture2D(uSC, uvC(xn)).rgb : texture2D(uSW, uvW(xn)).rgb;
  float lam = max(dot(n, normalize(uLight)), 0.0) * dot(shs, uShadowW);
  // drifting cloud shadows (procedural, not weather data)
  // with live weather (uCover >= 0) their share follows the measured cover
  // and ground above the reported cloud base stays in the sun
  // with weather uSun is the sun where no cloud is in the way, uAmb the light
  // under the clouds and uAmbOpen the light above their base
  vec3 amb = uAmb;
  if (uShadeOn > 0.5) lam *= sunLeft(xn, h);
  else if (uCloud > 0.0 || uCover >= 0.0) {
    vec2 q = (xn - uDrift) * 0.12;
    // the made-up cloud only where the satellite does not place it
    float cl = uSatOn > 0.5 && uCover >= 0.0 ? 0.0 : vnoise(q) * 0.65 + vnoise(q * 2.3 + 7.1) * 0.35;
    if (uCover < 0.0) {
      lam *= 1.0 - uCloud * 0.5 * smoothstep(0.5, 0.72, cl);
    } else {
      float t = mix(0.86, 0.12, uCover);
      // peaks stand in the open above the base only when seen from up there;
      // from under it they are in the cloud
      float below = uDeckKm > 0.0 && uEye.y > uDeckKm * uExag ? 1.0 - smoothstep(uDeckKm - 0.08, uDeckKm + 0.08, h) : 1.0;
      float shade = uSatOn > 0.5 ? satAt(xn) : smoothstep(t - 0.07, t + 0.07, cl);
      lam *= 1.0 - mix(0.85, 1.0, uCover) * shade * below;
      amb = mix(uAmbOpen, uAmb, below);
    }
  }
  float sky = (0.55 + 0.45 * n.y) * dAO;
  vec3 col = alb * shineIn(lam, sky, amb);
  // alpenglow: warm light on the high snow faces
  col += uGlowCol * uGlow * 0.55 * sn * lam * smoothstep(2.55, 2.9, h);
  col = shoulder(col);
  // the drawn signature: thin contour strokes on the surface
  float v = h * 1000.0 / uContour;
  float d = fwidth(v);
  float f = abs(fract(v - 0.5) - 0.5) / max(d, 1e-4);
  float major = step(abs(mod(floor(v + 0.5), 5.0)), 0.5);
  float line = (1.0 - clamp(f, 0.0, 1.0)) * mix(0.55, 1.0, major) * (1.0 - smoothstep(0.25, 0.8, d));
  // strokes belong to the mountains: faded near the eye and on the plateau
  line *= smoothstep(3.0, 9.0, vDist) * mix(0.25, 1.0, smoothstep(1.45, 1.9, h)) * smoothstep(0.015, 0.06, slope);
  // on snow they would read as scratches
  line *= 1.0 - 0.7 * clamp(sn, 0.0, 1.0);
  col = mix(col, uInk, line * uInkK);
  // valley fog: low in the basins, thinning with height, drifting slowly
  if (uValley > 0.0 && h < 1.4) {
    float dn = vnoise((xn - uDrift) * 0.35);
    float vf = uValley * smoothstep(1.32, 1.08, h + (dn - 0.5) * 0.12);
    col = mix(col, uFog * 1.15 + 0.03, clamp(vf, 0.0, 0.85));
  }
  // live precipitation (radar or station): wet, darker ground under rain,
  // and the haze of falling rain or snow over it
  vec4 w = wxAt(xn);
  if (w.r > 0.0) {
    float snowy = max(step(0.45, w.g) * step(w.g, 0.8), step(0.5, sn));
    col *= 1.0 - 0.28 * w.r * (1.0 - snowy);
    col = mix(col, uFog * 1.04 + 0.02 * snowy, w.r * 0.5);
  }
  // aerial perspective
  col = hazed(col, vDist, vPos.xz - uEye.xz);
  if (uFireOn > 0.5) col = fireGlow(col, xn, 1.0 - clearAir(vDist).r);
  gl_FragColor = vec4(col, 1.0);
}`;

// cloud deck: one sheet at the reported cloud base (real km above sea level,
// exaggerated like the terrain), over the radar box. Its share of the sky
// follows the measured cover; its texture is procedural. On the lowest tier
// the cloud grid (cloudsheet.js) gives each place its own base and top (G, B
// in steps of 0.125 km): the sheet lies at the base seen from below and goes
// over to the top as the eye rises past it. Where it would stand up steeply (a
// lower layer ending under an upper one) it is not drawn: a flat sheet cannot
// show a wall of cloud.
const deckVS = `
attribute vec2 aPos;
uniform mat4 uMVP;
uniform float uExag;
uniform float uDeckKm;
uniform vec4 uBox;
uniform vec3 uEye;
uniform float uGrid;
uniform sampler2D uSat;
varying vec2 vXn;
varying vec2 vEdge;
varying float vDist;
varying vec2 vTo;
varying float vRel;
varying float vThick;
varying float vWall;
float sheetKm(vec2 at, float e) {
  vec4 s = texture2D(uSat, vec2(at.x, 1.0 - at.y));
  float b = s.g * 31.875, t = max(s.b * 31.875, b);
  return mix(b, t, smoothstep(-0.2, 0.2, e - t));
}
void main() {
  vec2 xn = mix(uBox.xy, uBox.zw, aPos);
  float h = uDeckKm;
  vThick = 0.0;
  vWall = 1.0;
  if (uGrid > 0.5) {
    float e = uEye.y / uExag;
    vec4 s = texture2D(uSat, vec2(aPos.x, 1.0 - aPos.y));
    h = sheetKm(aPos, e);
    vThick = max(s.b - s.g, 0.0) * 31.875;
    float rise = max(abs(sheetKm(aPos + vec2(0.0078, 0.0), e) - h), abs(sheetKm(aPos + vec2(0.0, 0.0078), e) - h));
    vWall = 1.0 - smoothstep(0.2, 0.6, rise);
  }
  // the eye's height over the sheet (km): exact between the corners
  vRel = uEye.y / uExag - h;
  vec3 p = vec3(xn.x, h * uExag, -xn.y);
  vXn = xn;
  vEdge = aPos;
  vDist = distance(p, uEye);
  vTo = p.xz - uEye.xz;
  gl_Position = uMVP * vec4(p, 1.0);
}`;

const deckFS = `
uniform float uCover;
uniform vec2 uDrift;
uniform vec3 uSun;
uniform vec3 uAmb;
varying vec2 vTo;
${HAZE}
uniform float uBelow;
uniform float uNear;
varying float vRel;
varying float vThick;
varying float vWall;
uniform float uGrid;
uniform sampler2D uSat;
uniform float uSatOn;
uniform float uSatDetail;
uniform vec3 uLight;
varying vec2 vXn;
varying vec2 vEdge;
varying float vDist;
${NOISE}
// billows on the cloud tops, 0..1 (a look: the satellite gives their place,
// not their shape)
float puff(vec2 p) {
  float a = 1.0 - abs(2.0 * vnoise(p * 0.45) - 1.0);
  float b = 1.0 - abs(2.0 * vnoise(p * 1.15 + 9.7) - 1.0);
  return a * 0.55 + b * 0.3 + vnoise(p * 3.1 + 4.2) * 0.15;
}
void main() {
  // the grid's sheet is below or above the eye, and fades near it, here and now
  float vBelow = uGrid > 0.5 ? step(vRel, 0.0) : uBelow;
  float vNear = uGrid > 0.5 ? smoothstep(0.02, 0.12, abs(vRel)) * vWall : uNear;
  vec2 q = (vXn - uDrift) * 0.12;
  float cl = 0.5;
  if (uSatOn < 0.5 || uSatDetail > 0.5) cl = vnoise(q) * 0.5 + vnoise(q * 2.3 + 7.1) * 0.3 + vnoise(q * 5.1 + 3.3) * 0.2;
  float t = mix(0.86, 0.12, uCover);
  float a = smoothstep(t - 0.1, t + 0.1, cl);
  // where the satellite shows cloud; the noise only breaks up its pixels
  if (uSatOn > 0.5) {
    float s = texture2D(uSat, vec2(vEdge.x, 1.0 - vEdge.y)).r;
    a = smoothstep(0.05, 0.95, s + (cl - 0.5) * 0.8 * min(s * 4.0, 1.0));
  }
  // soft edges: the box is the radar's, the clouds do not end there
  vec2 e = min(vEdge, 1.0 - vEdge);
  a *= smoothstep(0.0, 0.12, min(e.x, e.y));
  // seen from below: grey base, darker where thick; from above: lit tops
  vec3 lit = uSun * 0.55 + uAmb * 1.3;
  vec3 col = vBelow > 0.5 ? lit * mix(0.95, 0.62, cl) * (1.0 - 0.3 * smoothstep(0.3, 3.0, vThick)) : lit * mix(0.9, 1.1, cl);
  // from above it stays see-through where only a base is known; where the
  // satellite sees the cloud it is solid, with tops lit from the sun's side
  float solid = vBelow > 0.5 ? 0.82 : uGrid > 0.5 ? 0.9 : 0.45;
  if (vBelow < 0.5 && uSatOn > 0.5 && uSatDetail > 0.5) {
    vec2 p = vXn - uDrift;
    // finer than the screen can show: flatten instead of shimmering
    float fade = 1.0 - smoothstep(0.25, 1.2, max(length(dFdx(p)), length(dFdy(p))));
    float h = puff(p);
    float side = (h - puff(p + normalize(uLight.xz * vec2(1.0, -1.0) + 1e-4) * 0.35)) * fade;
    float lam = clamp(max(uLight.y, 0.0) * 0.75 + 0.2 + side * 1.6, 0.0, 1.0);
    col = uSun * 0.8 * lam + uAmb * mix(0.85, 1.15, mix(0.5, h, fade));
    solid = 0.95;
  }
  col = hazed(col, vDist, vTo);
  gl_FragColor = vec4(col, a * solid * vNear);
}`;

// from here to there (km) the streaks of a shower melt into a veil
const STREAK_KM = [2, 12];
// precipitation curtains: one camera-facing vertical quad per radar block
// with echo, from the ground to the cloud base, leaning with the wind; rain
// below the snow level, snow above it (or snow all the way where MRMS says
// snow). Streaks and flakes are procedural.
const rainVS = `
attribute vec2 aCorner;
attribute vec4 aInst;
uniform mat4 uMVP;
uniform float uExag;
uniform vec3 uEye;
uniform float uTopKm;
uniform float uWidth;
uniform vec2 uSlant;
${grid("W")}
varying vec2 vUV;
varying float vH;
varying float vD;
varying float vKind;
varying float vDist;
varying float vSeed;
varying vec2 vTo;
void main() {
  vec2 c = aInst.xy;
  float g = hW(c);
  float top = uTopKm > g + 0.3 ? uTopKm : g + 1.8;
  float hk = mix(g - 0.03, top, aCorner.y);
  vec2 lean = uSlant * (top - hk);
  vec3 to = uEye - vec3(c.x, 0.0, -c.y);
  vec3 right = normalize(vec3(-to.z, 0.0, to.x) + vec3(1e-5, 0.0, 0.0));
  vec3 p = vec3(c.x + lean.x, hk * uExag, -(c.y + lean.y)) + right * aCorner.x * uWidth * (0.7 + 0.5 * aInst.z);
  vUV = aCorner;
  vH = hk;
  vD = aInst.z;
  vKind = aInst.w;
  vSeed = fract(c.x * 0.137 + c.y * 0.731);
  vDist = distance(p, uEye);
  vTo = p.xz - uEye.xz;
  gl_Position = uMVP * vec4(p, 1.0);
}`;

const rainFS = `
uniform float uTime;
uniform float uSnowKm;
uniform vec3 uSun;
uniform vec3 uAmb;
varying vec2 vTo;
${HAZE}
varying vec2 vUV;
varying float vH;
varying float vD;
varying float vKind;
varying float vDist;
varying float vSeed;
${NOISE}
void main() {
  float snow = max(step(1.5, vKind) * step(vKind, 2.5), smoothstep(uSnowKm - 0.1, uSnowKm + 0.1, vH));
  // rain: fine dashes falling at 8 m/s; snow: soft flakes at 1.2 m/s. From
  // kilometres away both seem to hang in the air
  float x = vUV.x * clamp(300.0 / vDist, 22.0, 120.0) + vSeed * 40.0;
  float rain = 0.5 + 0.2 * vnoise(vec2(x, vH * 1.6 + uTime * 0.0128)) * (0.4 + 0.6 * vnoise(vec2(x, vH * 30.0 + uTime * 0.24)));
  float flake = vnoise(vec2(vUV.x * 9.0 + vSeed * 40.0 + sin(vH * 9.0 + uTime * 0.05) * 0.4, vH * 9.0 + uTime * 0.011));
  // the streaks belong to the shower one stands beside: from ten kilometres on it
  // is a soft grey veil, not a comb
  float near = 1.0 - 0.85 * smoothstep(${STREAK_KM.map((v) => v.toFixed(1)).join(", ")}, vDist);
  float tex = mix(0.6 + (smoothstep(0.3, 0.8, rain) * 0.75 - 0.35) * near, 0.68 + (flake - 0.5) * 0.65 * near, snow);
  float edge = 1.0 - smoothstep(0.35, 1.0, abs(vUV.x));
  float ends = smoothstep(0.0, 0.08, vUV.y) * (1.0 - smoothstep(0.8, 1.0, vUV.y));
  // rain shafts read darker than the air around them, snow lighter
  float a = (0.25 + 0.75 * vD) * edge * ends * tex * mix(0.55, 0.5, snow);
  vec3 lit = uSun * 0.35 + uAmb * 1.1;
  // falling snow is never brighter than the sky behind it
  vec3 col = mix(lit * vec3(0.36, 0.4, 0.46), min(lit * 1.2 + 0.06, uFog * 0.98 + 0.01), snow);
  col = hazed(col, vDist, vTo);
  gl_FragColor = vec4(col, a * (0.4 + 0.6 * clearAir(vDist).g));
}`;

// sky: full-screen triangle; ray direction from the inverse view-projection
const skyVS = `
attribute vec2 aPos;
varying vec2 vNdc;
void main() { vNdc = aPos; gl_Position = vec4(aPos, 0.9999, 1.0); }`;

// the moon's halo profile (moon.js HALO) in GLSL, t in degrees from the centre
const haloGLSL = HALO.map(([w, g]) => `${w.toFixed(2)} * exp(-(t / ${g.toFixed(2)}) * (t / ${g.toFixed(2)}))`).join(" + ");

// the atmosphere (sky.js): in-scatter from the baked table, phase functions per
// pixel, the same exposure and sRGB curve as sky.js display(). Below the
// horizon the horizon row repeats.
export const atmosGLSL = `
uniform sampler2D uAtm;
uniform vec2 uAtmSize;
uniform float uAtmW;
uniform float uAtmE;
uniform float uMieK;
// the colour smoke gives the sky's light (smoke.js smokeTint), white without
uniform vec3 uSmokeTint;
uniform vec3 uAtmSun;
uniform mat3 uTintZ;
uniform mat3 uTintH;
uniform vec3 uDisc;
uniform vec2 uDiscR;
uniform float uLow;
vec3 skyLight(vec3 dir) {
  vec2 h = dir.xz / max(length(dir.xz), 1e-5);
  vec2 s = uAtmSun.xz / max(length(uAtmSun.xz), 1e-5);
  float az = acos(clamp(dot(h, s), -1.0, 1.0)) / 3.14159265;
  float el = sqrt(asin(clamp(dir.y, 0.0, 1.0)) / 1.57079633);
  vec2 uv = vec2((az * (uAtmSize.x - 1.0) + 0.5) / uAtmSize.x, (el * (uAtmSize.y - 1.0) + 0.5) / (2.0 * uAtmSize.y));
  float mu = dot(dir, uAtmSun);
  float pr = 0.0596831 * (1.0 + mu * mu);
  float g = ${ATMOS.g.toFixed(2)};
  float pm = 0.119366 * (1.0 - g * g) * (1.0 + mu * mu) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  return (texture2D(uAtm, uv).rgb * pr + texture2D(uAtm, uv + vec2(0.0, 0.5)).rgb * mix(0.0795775, pm, uMieK)) * uSmokeTint;
}
// exposed light to the screen, for the sky and the clouds in it (clouds.js)
vec3 shown(vec3 c) {
  c += 0.45 * pow(min(c.r, c.g), 3.0) * (max(max(c.r, c.g), c.b) - c);
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 atmosphere(vec3 dir) {
  vec3 L = skyLight(dir);
  // the eye adapts to the bright rim of the sky by itself (sky.js rimGain)
  float gain = 1.0 + uLow * exp(-degrees(asin(clamp(dir.y, 0.0, 1.0))) / ${RIM_DEG.toFixed(1)});
  return shown(1.0 - exp(-uAtmE * gain * max(L, 0.0)));
}`;

const skyFS = `
uniform mat4 uInvVP;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uLight;
uniform vec3 uSunCol;
uniform float uSunK;
uniform vec3 uGlowCol;
uniform float uGlow;
uniform vec3 uMoon;
uniform vec3 uMoonSun;
uniform vec3 uMoonCol;
uniform float uMoonHalo;
uniform vec2 uMoonR;
// northern lights (aurora.js): strength, elevation of the green and of the red
// band (radians); strength 0 nearly always
uniform vec3 uAurora;
// the land beyond the map: eye and vertical scale (render space), haze
uniform vec3 uEye;
uniform float uExag;
varying vec2 vNdc;
${HAZE}
${NOISE}
${SHINE}
const float MAG = ${((MAG_NORTH_DEG * Math.PI) / 180).toFixed(4)};
// a soft arc around geomagnetic north, green below and red above, with faint
// rays; added on top of whatever the sky is
vec3 aurora(vec3 dir) {
  if (uAurora.x <= 0.0) return vec3(0.0);
  float el = asin(clamp(dir.y, -1.0, 1.0));
  float az = atan(dir.x, -dir.z) - MAG;
  az = atan(sin(az), cos(az));
  // the green arc fades faster below than above; the red sits over it
  float g = (el - uAurora.y) / (el < uAurora.y ? 0.5 * uAurora.y + 0.01 : 0.6 * uAurora.y + 0.02);
  float r = (el - uAurora.z) / (0.3 * uAurora.z + 0.02);
  float ray = 0.9 + 0.1 * sin(az * 17.0 + 2.0 * sin(az * 5.0)) * sin(az * 41.0 + 1.7);
  vec3 c = vec3(0.03, 0.20, 0.10) * exp(-g * g) + vec3(0.17, 0.025, 0.06) * exp(-r * r) * ray;
  return uAurora.x * exp(-az * az) * ray * c;
}
${TOWN_GLSL}
${atmosGLSL}
// the moon (moon.js): a disc of radius uMoonR.x radians, antialiased over one
// pixel (uMoonR.y radians), lit where its sphere faces the sun, so the lit
// fraction and the bright limb follow the real geometry; a trace of earthshine
// on the dark side and a small halo
vec3 moon(vec3 dir) {
  vec3 dm = dir - uMoon * dot(dir, uMoon);
  float th = length(dir - uMoon);
  float cov = clamp((uMoonR.x - th) / uMoonR.y + 0.5, 0.0, 1.0);
  vec3 q = dm / max(uMoonR.x, length(dm));
  vec3 n = q - uMoon * sqrt(max(0.0, 1.0 - dot(q, q)));
  float w = clamp(uMoonR.y / uMoonR.x, 0.03, 1.0);
  float lit = smoothstep(-w, w, dot(n, uMoonSun));
  float t = degrees(th);
  return uMoonCol * (cov * (lit + 0.012) + uMoonHalo * (${haloGLSL}));
}
// The terrain ends about 100 km out, the land does not. A ray below the
// horizon that misses the terrain meets a plain at the height of the map's
// edge there, in the edge's mean colour (forest to the west, sage to the
// east) with patches some kilometres wide, under the same light and haze as the
// terrain. col: the sky in that direction
vec3 beyond(vec3 dir, vec3 col) {
  if (dir.y >= 0.0) return col;
  float east = smoothstep(-0.4, 0.4, dir.x / max(length(dir.xz), 1e-5));
  float above = max(uEye.y - mix(${EDGES.west.km.toFixed(2)}, ${EDGES.east.km.toFixed(2)}, east) * uExag, 0.0);
  float d = above / max(-dir.y, 1e-5);
  vec3 alb = mix(vec3(${exposed(EDGES.west.rgb).join(", ")}), vec3(${exposed(EDGES.east.rgb).join(", ")}), east);
  vec2 q = uEye.xz + dir.xz * d;
  alb *= 1.0 + 0.5 * (vnoise(q * 0.07) - 0.5) + 0.4 * (vnoise(q * 0.21 + 5.0) - 0.5) * (1.0 - smoothstep(60.0, 160.0, d));
  return through(col, alb * shine(max(uLight.y, 0.0), 1.0), clearAir(d));
}
void main() {
  vec4 a = uInvVP * vec4(vNdc, -1.0, 1.0);
  vec4 b = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(b.xyz / b.w - a.xyz / a.w);
  float up = clamp(dir.y, -0.2, 1.0);
  // the sun and the moon set behind the land
  float open = smoothstep(-0.0008, 0.0008, dir.y);
  vec3 col = mix(uHorizon, uZenith, pow(smoothstep(-0.02, 0.6, up), 0.6));
  float s = max(dot(dir, normalize(uLight)), 0.0);
  col += uSunCol * (pow(s, 900.0) * 3.0 + pow(s, 12.0) * 0.25) * uSunK;
  // by day and in twilight the model replaces the gradient and the sun's lobe:
  // its aureole comes from the aerosol, and the sun is a disc of its true size
  if (uAtmW > 0.0) {
    float t = pow(smoothstep(-0.02, 0.6, up), 0.6);
    vec3 sky = atmosphere(dir);
    sky = mix(uTintH * sky, uTintZ * sky, t);
    float cov = clamp((uDiscR.x - length(dir - uAtmSun)) / uDiscR.y + 0.5, 0.0, 1.0);
    col = mix(col, sky + uDisc * cov * open * uSunK, uAtmW);
  }
  // first-light band along the eastern horizon
  col += uGlowCol * uGlow * exp(-abs(up) * 14.0) * smoothstep(0.0, 1.0, dir.x * 0.5 + 0.5);
  col += aurora(dir);
  // the glow over towns (lights.js), added on top of the sky's own colour
  col += townGlow(dir);
  // over a bright sky the moon turns it white, not brighter than white
  col += moon(dir) * open * (1.0 - clamp(col, 0.0, 1.0));
  col = beyond(dir, col);
  // in smoke as thick as sightFog (smoke.js) makes it, the low sky is that smoke
  if (uFogK.x <= 0.0) col = mix(airlight(dir.xz), col, smoothstep(0.02, 0.32, dir.y));
  // half a step of noise either way, so the dark sky shows no bands
  col += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

// star and planet sprites: size in pixels (before uScale) and peak
// brightness for a magnitude, one curve for both. The size is linear in
// magnitude down to -1.5 (Sirius, -1.46, is the brightest catalogue star),
// then eases toward a cap of 1.5 times the Sirius sprite with the same slope
// at the join, so Venus (about -4.6) is the largest point and still a point.
// The brightness saturates at magnitude 2. The GLSL below uses these numbers.
export const SPRITE = { base: 1.8, slope: 0.7, bright: -1.5, extra: 2.43 };
export function spriteOf(mag) {
  const { base, slope, bright, extra } = SPRITE;
  const over = Math.max(0, bright - mag);
  const size = base + slope * Math.min(3 - bright, Math.max(0, 3 - mag)) + extra * (1 - Math.exp((-slope * over) / extra));
  const flux = Math.pow(10, -0.4 * (mag - 2));
  return { size, peak: Math.min(1, 0.35 + 0.65 * Math.pow(flux, 0.35)) };
}
const glf = (x) => x.toFixed(2);

// stars: one point sprite per catalogue star (and one per planet, planets.js). aDir is the J2000 equatorial
// unit vector; uStarRot turns it into the world frame (stars.js starFrame);
// the star sits on a sphere of 150 km about the eye. Drawn after the sky and
// before the terrain, so every mountain pixel covers the stars behind it.
const starsVS = `
attribute vec3 aDir;
attribute float aMag;
attribute float aBv;
uniform mat4 uMVP;
uniform mat3 uStarRot;
uniform vec3 uEye;
uniform float uLim;
uniform float uDim;
uniform float uScale;
varying vec3 vCol;
varying float vA;
${EXTINCTION_GLSL}
// the size curve of spriteOf(), for the magnitude as seen through the air
float spriteSize(float aMag) {
  float over = max(0.0, ${glf(SPRITE.bright)} - aMag);
  return (${glf(SPRITE.base)} + ${glf(SPRITE.slope)} * clamp(3.0 - aMag, 0.0, ${glf(3 - SPRITE.bright)}) + ${glf(SPRITE.extra)} * (1.0 - exp(-${glf(SPRITE.slope)} * over / ${glf(SPRITE.extra)})));
}
${TOWN_GLSL}
void main() {
  vec3 w = uStarRot * aDir;
  gl_Position = uMVP * vec4(uEye + w * 150.0, 1.0);
  // the air near the horizon dims the star (extinction.js); everything below,
  // limit, brightness and size, uses the magnitude it has left
  float x = airmass(w.y) - 1.0;
  float mag = aMag + ${K_EYE.toFixed(5)} * x;
  // brightness relative to a magnitude 2 star; the limit fades the faintest out
  float flux = pow(10.0, -0.4 * (mag - 2.0));
  // a sky lit by towns hides the faintest stars there
  float lim = uLim - townLoss(w);
  float fade = (1.0 - smoothstep(lim - 1.0, lim, mag)) * smoothstep(0.0, 0.01, w.y);
  vA = fade * uDim * clamp(0.35 + 0.65 * pow(flux, 0.35), 0.0, 1.0);
  gl_PointSize = uScale * spriteSize(mag);
  // B-V: blue white below 0.3, white near 0.6, orange above 1.2; a light tint
  vec3 hot = vec3(0.72, 0.82, 1.0);
  vec3 warm = vec3(1.0, 0.78, 0.55);
  vec3 tint = mix(mix(hot, vec3(1.0), smoothstep(-0.1, 0.5, aBv)), warm, smoothstep(0.6, 1.5, aBv));
  vCol = mix(vec3(1.0), tint, 0.6) * reddening(x);
}`;

const starsFS = `
varying vec3 vCol;
varying float vA;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = vA * (1.0 - smoothstep(0.1, 1.0, r));
  gl_FragColor = vec4(vCol * a, 1.0);
}`;

// the route: a ribbon draped on the terrain, drawn after it
// a line on a map, not a road: far away it stays wide enough to see, and close by
// it does not grow into a blue motorway between the trees
const routeVS = `
attribute vec3 aPos;
attribute float aK;
attribute vec2 aOff;
uniform mat4 uMVP;
uniform float uExag;
// least and most reach to one side, km for each km of distance
uniform vec2 uWide;
varying float vK;
void main() {
  vK = aK;
  vec4 p = vec4(aPos.x, aPos.y * uExag + 0.012, aPos.z, 1.0);
  float d = max((uMVP * p).w, 0.05), reach = max(length(aOff), 1e-5);
  p.xz += aOff * clamp(reach, uWide.x * d, uWide.y * d) / reach;
  gl_Position = uMVP * p;
}`;

const routeFS = `
uniform vec3 uRouteCol;
uniform float uProgress;
uniform float uSeen;
varying float vK;
void main() {
  float done = step(vK, uProgress);
  gl_FragColor = vec4(uRouteCol * mix(0.55, 1.0, done), uSeen);
}`;


// bake: one texel per grid cell; marches toward three lights (night, day,
// dusk) over the wide grid and stores soft shadow factors in RGB
const bakeVS = `
attribute vec2 aPos;
varying vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const bakeFS = `
uniform float uExag;
uniform vec3 uL0;
uniform vec3 uL1;
uniform vec3 uL2;
uniform vec3 uTGeo;
uniform vec2 uTSize;
${grid("W")}
varying vec2 vUv;
float march(vec3 p, vec3 L) {
  if (L.y <= 0.0) return 0.0;
  vec3 l = normalize(vec3(L.x, L.y / uExag, L.z));
  float sh = 1.0;
  float t = 0.1;
  for (int i = 0; i < 28; i++) {
    vec3 q = p + l * t;
    float g = hW(vec2(q.x, -q.z));
    sh = min(sh, clamp(8.0 * (q.y - g) / t + 0.5, 0.0, 1.0));
    t *= 1.24;
  }
  return sh;
}
void main() {
  // texel centre of the target grid -> local km (texture row 0 = north row)
  vec2 cr = vUv * uTSize - 0.5;
  vec2 xn = vec2(uTGeo.x + cr.x * uTGeo.z, uTGeo.y - cr.y * uTGeo.z);
  vec3 p = vec3(xn.x, hW(xn) + 0.005, -xn.y);
  gl_FragColor = vec4(march(p, uL0), march(p, uL1), march(p, uL2), 1.0);
}`;

export const programs = {
  surface: { vs: surfaceVS, fs: surfaceFS },
  sky: { vs: skyVS, fs: skyFS },
  route: { vs: routeVS, fs: routeFS },
  bake: { vs: bakeVS, fs: bakeFS },
  deck: { vs: deckVS, fs: deckFS },
  rain: { vs: rainVS, fs: rainFS },
};

export function source(name, gl2) {
  const p = programs[name];
  return { vs: header(gl2, "vs") + p.vs, fs: header(gl2, "fs") + p.fs };
}

// the star sprites are compiled only when a night sky needs them (gl.js
// setStars), so they stay out of `programs`
export function starsSource(gl2) {
  return { vs: header(gl2, "vs") + starsVS, fs: header(gl2, "fs") + starsFS };
}
