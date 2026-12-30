// The Milky Way: the diffuse light of the Galaxy, at its true place in the sky
// over Bend. A small brightness map in galactic coordinates (MWY2, written by
// blog/dev/cmd/milkyway from the ESO/S. Brunier panorama) is added to the sky
// by its own pass, after the sky and before the stars, so it stays separate
// from the sky colour. Pure, apart from the shader text.
import { header } from "./shaders.js";
import { EXTINCTION_GLSL, K_EYE } from "./extinction.js";
import { FormatError, viewOf } from "./format.js";
import { TOWN_GLSL } from "./lights.js";

const RAD = Math.PI / 180;
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function decodeMilkyWay(buf) {
  const v = viewOf(buf);
  if (buf.byteLength < 8 || v.getUint32(0, false) !== 0x4d575932) throw new FormatError("not a Milky Way file");
  const w = v.getUint16(4, true);
  const h = v.getUint16(6, true);
  if (!w || !h || w > 4096 || h > 2048 || buf.byteLength !== 8 + w * h) throw new FormatError("Milky Way file has the wrong size");
  // each cell is stored as its step from the mean of the cells left and above
  const data = new Uint8Array(buf.slice(8));
  for (let i = 0; i < data.length; i++) data[i] += ((i % w && data[i - 1]) + (i < w ? 0 : data[i - w])) >> 1;
  return { w, h, data };
}

// J2000 equatorial to galactic coordinates, rows: the directions of l = 0, of
// l = 90 and of the north galactic pole (ESA, The Hipparcos and Tycho
// Catalogues, SP-1200, vol. 1, section 1.5.3)
export const EQ_TO_GAL = [
  [-0.0548755604, -0.8734370902, -0.4838350155],
  [0.4941094279, -0.44482963, 0.7469822445],
  [-0.867666149, -0.1980763734, 0.4559837762],
];

// the matrix (column major, for a uniform mat3) from the world frame to
// galactic axes, from stars.js starFrame() (J2000 equatorial to world, so its
// transpose goes back)
export function galacticFrame(M) {
  const out = new Float32Array(9);
  for (let k = 0; k < 3; k++) for (let r = 0; r < 3; r++) out[3 * r + k] = EQ_TO_GAL[k][0] * M[r] + EQ_TO_GAL[k][1] * M[3 + r] + EQ_TO_GAL[k][2] * M[6 + r];
  return out;
}

// where a world direction falls on the map: u, v in 0..1 (the shader's maths)
export function mapPlace(G, d) {
  const g = [0, 1, 2].map((r) => G[r] * d[0] + G[3 + r] * d[1] + G[6 + r] * d[2]);
  const l = Math.atan2(g[1], g[0]);
  const b = Math.asin(Math.max(-1, Math.min(1, g[2])));
  return { l: (l / RAD + 360) % 360, b: b / RAD, u: 0.5 - l / (2 * Math.PI), v: 0.5 - b / Math.PI };
}

// how much brighter than the dark sky the moonlit sky is. Full moon: about 33
// times (3.8 magnitudes, K. Krisciunas and B. Schaefer, PASP 103, 1033, 1991).
// Other phases by the Moon's brightness with phase angle i (Allen,
// Astrophysical Quantities): 0.026 |i| + 4e-9 i^4 magnitudes below full.
export const FULL_MOON_SKY = 33;
export function moonSky(moon) {
  const i = Math.acos(Math.max(-1, Math.min(1, 2 * moon.frac - 1))) / RAD;
  return FULL_MOON_SKY * 10 ** (-0.4 * (0.026 * i + 4e-9 * i ** 4)) * smooth(-1, 20, moon.alt);
}

// the display brightness added by the map's brightest cell (the Sagittarius
// star cloud) under a dark sky at the zenith; the Cassiopeia band is about a
// fifth of it, a faint veil
export const MW_PEAK = 0.22;

// the strength of the pass: nothing until the sky is properly dark (the Sun 12
// to 18 degrees down), lost in moonlight and cloud, weakened by smoke. The
// glow of the towns depends on the direction, so the shader takes it off.
export function mwStrength(sky, cover, smoke) {
  const clear = (1 - Math.min(1, Math.max(0, cover || 0))) * (1 - 0.8 * Math.min(1, Math.max(0, smoke || 0)));
  return (MW_PEAK * smooth(12, 18, -sky.sun.alt) * clear) / (1 + moonSky(sky.moon));
}

const vs = `
attribute vec2 aPos;
varying vec2 vNdc;
void main() { vNdc = aPos; gl_Position = vec4(aPos, 0.9999, 1.0); }`;

// an extended light dims with airmass like a star does, in display terms, and
// a little noise keeps the faint gradient from banding
const fs = `
uniform mat4 uInvVP;
uniform mat3 uGal;
uniform sampler2D uMap;
uniform float uK;
varying vec2 vNdc;
${EXTINCTION_GLSL}
${TOWN_GLSL}
void main() {
  vec4 a = uInvVP * vec4(vNdc, -1.0, 1.0);
  vec4 b = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(b.xyz / b.w - a.xyz / a.w);
  if (dir.y <= 0.0) discard;
  vec3 g = uGal * dir;
  vec2 uv = vec2(0.5 - atan(g.y, g.x) * 0.15915494, 0.5 - asin(clamp(g.z, -1.0, 1.0)) * 0.31830989);
  float x = airmass(dir.y) - 1.0;
  float v = texture2D(uMap, uv).r * uK * exp(-x * ${(K_EYE * 0.4 * Math.LN10 / 2.2).toFixed(5)});
  // the band keeps its light but the sky behind it is brighter by the towns'
  // glow (townI, in units of the natural sky), so it stands out by that much less
  v /= 1.0 + townI(dir);
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  gl_FragColor = vec4(max(v * reddening(x) + n * min(v, 1.0 / 255.0), 0.0), 1.0);
}`;

export function milkyWaySource(gl2) {
  return { vs: header(gl2, "vs") + vs, fs: header(gl2, "fs") + fs };
}
