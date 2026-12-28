// Ground colour from real land cover. The asset (landcover.bin, built once by
// dev/cmd/landcover from Annual NLCD 2024 and LANDFIRE 2024, format LCV1) holds
// one class per cell on the wide (250 m) and core (75 m) terrain grids, and for
// each class a colour (the median of that class in USGS orthoimagery) and a
// canopy share for the snow. Pure: no GL, no DOM.

import { FormatError } from "./format.js";

// The imagery was taken through air, which adds blue-green light to every
// pixel: its lakes read (44, 67, 79). Dark-object subtraction (Chavez 1988,
// Remote Sensing of Environment 24) takes that light out again: clear lake
// water is known to send back about this share of red, green and blue, and
// whatever the imagery shows above it is haze, the same over every class.
export const WATER = 1;
export const URBAN = 2;
export const PONDEROSA = 6;
export const CONIFER = 7;
export const JUNIPER = 8;
export const SAGE = 9;
export const SHRUB = 10;
export const DRY_GRASS = 14;
export const WATER_REFLECTANCE = [0.005, 0.012, 0.03];

const toLinear = (b) => (b / 255 <= 0.04045 ? b / 255 / 12.92 : ((b / 255 + 0.055) / 1.055) ** 2.4);
const toByte = (v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));

export function decodeLandCover(buf) {
  const v = new DataView(buf);
  if (buf.byteLength < 6 || v.getUint32(0) !== 0x4c435631) throw new FormatError("not a land cover file");
  const n = v.getUint8(4);
  const nl = v.getUint8(5);
  let p = 6 + n * 4;
  if (!n || nl !== 2 || buf.byteLength < p) throw new FormatError("land cover header");
  const palette = new Uint8Array(buf.slice(6, p));
  const layers = [];
  for (let i = 0; i < nl; i++) {
    if (buf.byteLength < p + 16) throw new FormatError("land cover layer header");
    const w = v.getUint16(p, true);
    const h = v.getUint16(p + 2, true);
    const x0 = v.getFloat32(p + 4, true);
    const y0 = v.getFloat32(p + 8, true);
    const cell = v.getFloat32(p + 12, true);
    p += 16;
    if (!(w > 0 && h > 0 && cell > 0 && isFinite(x0) && isFinite(y0)) || buf.byteLength < p + w * h) throw new FormatError("land cover layer");
    const data = new Uint8Array(buf, p, w * h);
    if (data.some((k) => k >= n)) throw new FormatError("land cover class");
    p += w * h;
    layers.push({ w, h, x0, y0, cell, data });
  }
  if (p !== buf.byteLength) throw new FormatError("land cover length");
  return { palette, layers };
}

// classAt: the land cover class at x km east, n km north (decodeLandCover),
// from the fine layer where it reaches
export function classAt(land, x, n) {
  for (const l of [land.layers[1], land.layers[0]]) {
    const c = Math.round((x * 1000 - l.x0) / l.cell), r = Math.round((l.y0 - n * 1000) / l.cell);
    if (c >= 0 && r >= 0 && c < l.w && r < l.h) return l.data[r * l.w + c];
  }
  return 0;
}

// colour and canopy of each class as RGBA bytes, with the haze taken out
export function classColours(palette) {
  const out = Uint8Array.from(palette);
  for (let c = 0; c < 3; c++) {
    const haze = Math.max(0, toLinear(palette[WATER * 4 + c]) - WATER_REFLECTANCE[c]);
    for (let i = c; i < out.length; i += 4) out[i] = toByte(Math.max(0, toLinear(palette[i]) - haze) / (1 - haze));
  }
  return out;
}

// landTexture paints the layers into one RGBA image (colour, canopy in alpha):
// the wide layer on top, the core layer under it. Without core (the lowest
// tier) only the wide layer is kept. geo = (x0 km, y0 km of cell (0,0), cell
// km), like the height grids.
export function landTexture(land, withCore) {
  const rgba = classColours(land.palette);
  const layers = land.layers.slice(0, withCore ? 2 : 1);
  const w = Math.max(...layers.map((l) => l.w));
  const h = layers.reduce((s, l) => s + l.h, 0);
  const px = new Uint8Array(w * h * 4);
  let off = 0;
  const parts = layers.map((l) => {
    for (let r = 0; r < l.h; r++) {
      for (let c = 0; c < l.w; c++) {
        const k = l.data[r * l.w + c] * 4;
        px.set(rgba.subarray(k, k + 4), ((off + r) * w + c) * 4);
      }
    }
    const part = { geo: [l.x0 / 1000, l.y0 / 1000, l.cell / 1000], size: [l.w, l.h], off };
    off += l.h;
    return part;
  });
  return { w, h, px, wide: parts[0], core: parts[1] || null };
}

// the mean ground colour and height (km) of the map's west and east edges, for
// the land drawn beyond them (shaders.js beyond); measured from the assets,
// web/test/terrain/landcover.test.js measures them again
export const EDGES = { west: { rgb: [0.183, 0.243, 0.17], km: 0.76 }, east: { rgb: [0.473, 0.44, 0.382], km: 1.2 } };

export const LAND_TAPS = 4;

// GLSL for the surface fragment shader. landAt returns the class colour (rgb)
// and canopy share (a) at xn (km east, km north), blended between cells. Each
// layer is clamped to its own texel centres so the two never bleed. Needs
// vnoise (shaders.js NOISE).
export const GLSL = `
uniform sampler2D uLand;
uniform float uLandOn;
uniform vec2 uLandSize;
uniform vec3 uLandWGeo;
uniform vec2 uLandWCells;
uniform vec3 uLandCGeo;
uniform vec2 uLandCCells;
uniform float uLandCOff;
vec4 landAt(vec2 xn) {
  vec2 cr = vec2((xn.x - uLandCGeo.x) / uLandCGeo.z, (uLandCGeo.y - xn.y) / uLandCGeo.z);
  float off = uLandCOff;
  if (off < 0.5 || cr.x < 0.0 || cr.y < 0.0 || cr.x > uLandCCells.x - 1.0 || cr.y > uLandCCells.y - 1.0) {
    cr = vec2((xn.x - uLandWGeo.x) / uLandWGeo.z, (uLandWGeo.y - xn.y) / uLandWGeo.z);
    cr = clamp(cr, vec2(0.0), uLandWCells - 1.0);
    off = 0.0;
  }
  return texture2D(uLand, (cr + 0.5 + vec2(0.0, off)) / uLandSize);
}
// the edge of a stand is ragged, not a row of 75 m squares: the place looked
// up is moved by up to 45 m by noise finer than a cell
vec2 landEdge(vec2 xn) {
  vec2 a = vec2(vnoise(xn * 11.0), vnoise(xn * 11.0 + 37.2)) - 0.5;
  vec2 b = vec2(vnoise(xn * 31.0 + 9.1), vnoise(xn * 31.0 + 71.7)) - 0.5;
  return xn + a * 0.06 + b * 0.03;
}
// no stand is one flat colour: age, thinning, brush and bare soil make it
// lighter or darker by up to a half, over 700, 120, 30 and, near the eye, 7 m. Seen from low
// down a pixel is a strip, long away from the eye and narrow across: the finer
// scales are averaged over LAND_TAPS places along it, so they stay sharp across
// (one place where the strip is short, and on the lowest tier, which has no core
// layer).
// Each fades before it is finer than what one place stands for, so nothing
// shimmers. dx, dy: how xn (km) changes to the next pixel. Mean 1; a drawing
// choice, not a measurement.
float landTone(vec2 xn, vec2 dx, vec2 dy) {
  vec2 far = dot(dx, dx) > dot(dy, dy) ? dx : dy;
  int taps = uLandCOff > 0.5 && length(far) > 0.01 ? ${LAND_TAPS} : 1;
  float px = max(min(length(dx), length(dy)), length(far) / float(taps));
  float t = (vnoise(xn * 1.4 + 3.3) - 0.5) * 0.16;
  float a = 0.22 * (1.0 - smoothstep(0.03, 0.12, px)) / float(taps);
  float b = 0.34 * (1.0 - smoothstep(0.008, 0.03, px)) / float(taps);
  float c = 0.4 * (1.0 - smoothstep(0.002, 0.007, length(far)));
  if (a > 0.0) {
    for (int i = 0; i < taps; i++) {
      vec2 q = xn + far * ((float(i) + 0.5) / float(taps) - 0.5);
      t += (vnoise(q * 8.0 + 51.0) - 0.5) * a;
      if (b > 0.0) t += (vnoise(q * 34.0) - 0.5) * b;
      if (c > 0.0) t += (vnoise(q * 150.0 + 19.0) - 0.5) * c;
    }
  }
  return 1.0 + t;
}
`;
