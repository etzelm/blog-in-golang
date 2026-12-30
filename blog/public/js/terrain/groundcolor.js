// The colour of the ground from pictures of it (ground.webp, built once by
// dev/ground/groundcolor.py). Around Bend it is the open ground between the
// trees, 25 m a cell, from the aerial photos of summer 2024 with the trees and
// their shadows left out, and beside it (100 m a cell) the colour of the whole
// land there, trees and shade too, and how much of it the crowns cover.
// Beyond, it is the whole land as Sentinel-2 sees it in July, 250 m a
// cell. The photos' strips and haze were taken out by fitting them to the same
// satellite's surface reflectance, and the slope's share of the sun was divided
// out, so the scene's own light falls on it. Pure: no GL, no DOM.

// where the parts lie in the picture (pixels: x, y of the corner, width,
// height) and on the ground (km: middle of the north west cell, cell size). The
// small picture for phones is the same at half the size
export const SIZE = [2048, 1760];
export const FINE = { at: [0, 0], size: [2048, 1408], geo: [-15.3475, 14.7075, 0.025] };
export const FINE_COVER = { at: [0, 1408], size: [512, 352], geo: [-15.31, 14.67, 0.1] };
export const FINE_WHOLE = { at: [512, 1408], size: [512, 352], geo: [-15.31, 14.67, 0.1] };
export const WIDE = { at: [1024, 1408], size: [464, 334], geo: [-62.316, 42.254, 0.25] };
export const WIDE_COVER = { at: [1488, 1408], size: [232, 167], geo: [-62.191, 42.129, 0.5] };

// matches: is this the picture the numbers above belong to?
export const matches = (img) => [1, 2].some((k) => img.width * k === SIZE[0] && img.height * k === SIZE[1]);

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
export const UNDER = 0.8;

// sunlit needles in the photos: the pines and junipers of the lower ground, the
// firs and hemlocks above
export const CROWN_LOW = [0.24, 0.265, 0.215], CROWN_HIGH = [0.19, 0.225, 0.185];

// The picture holds how much light the land gives back. A camera set for this
// land, not for the snow above it, shows it lighter and a little greener: how
// much, from the 2024 photos laid over the same view. Dark ground (lava, closed
// forest: DIM) keeps its own tone, or it would turn to sand. A drawing choice
export const EXPOSE = [1.32, 1.33, 1.24];
export const DIM = [0.24, 0.36];
export const exposed = (rgb) => rgb.map((v, i) => v * EXPOSE[i]);

// how much lighter or darker the open ground is inside a cell, light to dark, at
// 30 m and at 7 m, and the places along a pixel it is averaged over
export const GRAIN = [0.2, 0.22];
export const LAND_TAPS = 4;

const vec = (a) => `vec${a.length}(${a.map((v) => (Number.isInteger(v) ? v.toFixed(1) : v)).join(", ")})`;
const part = (p) => `${vec([...p.at, ...p.size])}, ${vec(p.geo)}`;

// GLSL for the surface fragment shader. landAt gives the colour of the open
// ground at xn (km east, km north) and the share of it under crowns; beyond the
// fine part gFineLand is 0 and the colour holds the trees already. gWhole is the
// colour of all of it from above, trees too. Needs vnoise (shaders.js NOISE).
export const GLSL = `
uniform sampler2D uLand;
uniform float uLandOn;
uniform vec3 uSeason;
float gFineLand = 0.0;
vec3 gWhole;
// one part of the picture, kept off its rim so the parts never bleed
vec3 landPart(vec2 xn, vec4 at, vec3 geo) {
  vec2 cr = clamp(vec2(xn.x - geo.x, geo.y - xn.y) / geo.z, vec2(0.5), at.zw - 1.5);
  return texture2D(uLand, (at.xy + cr + 0.5) / ${vec(SIZE)}).rgb;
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
