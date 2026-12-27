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

// one height grid: texture, geo = (x0 km, y0 km north of cell (0,0), cell km),
// size = (w, h), range = (min km, step km)
const grid = (n) => `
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

const surfaceVS = `
attribute vec3 aPos;
uniform mat4 uMVP;
uniform float uExag;
uniform float uLower;
uniform vec3 uEye;
${grid("W")}
${grid("C")}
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

const surfaceFS = `
uniform float uExag;
uniform vec3 uLight;
uniform vec3 uSun;
uniform vec3 uAmb;
uniform vec3 uFog;
uniform vec2 uFogK;
uniform vec3 uInk;
uniform float uInkK;
uniform float uSnowKm;
uniform float uGlow;
uniform vec3 uGlowCol;
uniform float uContour;
${grid("W")}
${grid("C")}
uniform float uHasCore;
uniform sampler2D uSW;
uniform sampler2D uSC;
uniform vec3 uShadowW;
uniform float uTime;
uniform vec2 uWind;
uniform float uCloud;
uniform float uValley;
varying vec3 vPos;
varying float vDist;
// cheap hash without sin (after Dave Hoskins, "Hash without Sine")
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
}
float hAt(vec2 xn) { return uHasCore > 0.5 && inC(xn, 1.0) ? hC(xn) : hW(xn); }
void main() {
  vec2 xn = vec2(vPos.x, -vPos.z);
  bool core = uHasCore > 0.5 && inC(xn, 1.0);
  float e = core ? uCGeo.z : uWGeo.z;
  float hx = hAt(xn + vec2(e, 0.0)) - hAt(xn - vec2(e, 0.0));
  float hn = hAt(xn + vec2(0.0, e)) - hAt(xn - vec2(0.0, e));
  // normal in exaggerated world space (x east, y up, z south)
  vec3 n = normalize(vec3(-hx * uExag, 2.0 * e, hn * uExag));
  float h = vPos.y;
  float slope = 1.0 - n.y;
  // tone bands: high desert, forest, rock, snow (kept low in chroma)
  vec3 desert = vec3(0.4, 0.38, 0.34);
  vec3 forest = vec3(0.19, 0.22, 0.2);
  vec3 rock = vec3(0.4, 0.39, 0.38);
  vec3 snow = vec3(0.93, 0.95, 0.98);
  vec3 alb = mix(desert, forest, smoothstep(1.2, 1.45, h));
  alb = mix(alb, rock, smoothstep(1.95, 2.25, h) * 0.85 + smoothstep(0.35, 0.6, slope) * 0.4);
  float sn = smoothstep(uSnowKm - 0.12, uSnowKm + 0.08, h + (0.5 - slope) * 0.25);
  alb = mix(alb, snow, clamp(sn, 0.0, 1.0));
  // baked cast shadows for the night, day and dusk lights, blended by theme
  vec3 shs = core ? texture2D(uSC, uvC(xn)).rgb : texture2D(uSW, uvW(xn)).rgb;
  float lam = max(dot(n, normalize(uLight)), 0.0) * dot(shs, uShadowW);
  // drifting cloud shadows (procedural, not weather data)
  if (uCloud > 0.0) {
    vec2 q = xn * 0.12 - uWind * uTime;
    float cl = vnoise(q) * 0.65 + vnoise(q * 2.3 + 7.1) * 0.35;
    lam *= 1.0 - uCloud * 0.5 * smoothstep(0.5, 0.72, cl);
  }
  float sky = 0.55 + 0.45 * n.y;
  vec3 col = alb * (uSun * lam + uAmb * sky);
  // alpenglow: warm light on the high snow faces
  col += uGlowCol * uGlow * 0.55 * sn * lam * smoothstep(2.55, 2.9, h);
  // the drawn signature: thin contour strokes on the surface
  float v = h * 1000.0 / uContour;
  float d = fwidth(v);
  float f = abs(fract(v - 0.5) - 0.5) / max(d, 1e-4);
  float major = step(abs(mod(floor(v + 0.5), 5.0)), 0.5);
  float line = (1.0 - clamp(f, 0.0, 1.0)) * mix(0.55, 1.0, major) * (1.0 - smoothstep(0.25, 0.8, d));
  // strokes belong to the mountains: faded near the eye and on the plateau
  line *= smoothstep(3.0, 9.0, vDist) * mix(0.25, 1.0, smoothstep(1.45, 1.9, h)) * smoothstep(0.015, 0.06, slope);
  col = mix(col, uInk, line * uInkK);
  // valley fog: low in the basins, thinning with height, drifting slowly
  if (uValley > 0.0 && h < 1.4) {
    float dn = vnoise(xn * 0.35 + uWind * uTime * 0.6);
    float vf = uValley * smoothstep(1.32, 1.08, h + (dn - 0.5) * 0.12);
    col = mix(col, uFog * 1.15 + 0.03, clamp(vf, 0.0, 0.85));
  }
  // aerial perspective
  float fog = 1.0 - exp(-max(vDist - uFogK.x, 0.0) * uFogK.y);
  col = mix(col, uFog, clamp(fog, 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
}`;

// sky: full-screen triangle; ray direction from the inverse view-projection
const skyVS = `
attribute vec2 aPos;
varying vec2 vNdc;
void main() { vNdc = aPos; gl_Position = vec4(aPos, 0.9999, 1.0); }`;

const skyFS = `
uniform mat4 uInvVP;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uLight;
uniform vec3 uSunCol;
uniform float uSunK;
uniform vec3 uGlowCol;
uniform float uGlow;
varying vec2 vNdc;
void main() {
  vec4 a = uInvVP * vec4(vNdc, -1.0, 1.0);
  vec4 b = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(b.xyz / b.w - a.xyz / a.w);
  float up = clamp(dir.y, -0.2, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(smoothstep(-0.02, 0.6, up), 0.6));
  float s = max(dot(dir, normalize(uLight)), 0.0);
  col += uSunCol * (pow(s, 900.0) * 3.0 + pow(s, 12.0) * 0.25) * uSunK;
  // first-light band along the eastern horizon
  col += uGlowCol * uGlow * exp(-abs(up) * 14.0) * smoothstep(0.0, 1.0, dir.x * 0.5 + 0.5);
  gl_FragColor = vec4(col, 1.0);
}`;

// stars: one point sprite per catalogue star. aDir is the J2000 equatorial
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
void main() {
  vec3 w = uStarRot * aDir;
  gl_Position = uMVP * vec4(uEye + w * 150.0, 1.0);
  // brightness relative to a magnitude 2 star; the limit fades the faintest out
  float flux = pow(10.0, -0.4 * (aMag - 2.0));
  float fade = (1.0 - smoothstep(uLim - 1.0, uLim, aMag)) * smoothstep(0.0, 0.07, w.y);
  vA = fade * uDim * clamp(0.35 + 0.65 * pow(flux, 0.35), 0.0, 1.0);
  gl_PointSize = uScale * (1.8 + 0.7 * clamp(3.0 - aMag, 0.0, 4.5));
  // B-V: blue white below 0.3, white near 0.6, orange above 1.2; a light tint
  vec3 hot = vec3(0.72, 0.82, 1.0);
  vec3 warm = vec3(1.0, 0.78, 0.55);
  vec3 tint = mix(mix(hot, vec3(1.0), smoothstep(-0.1, 0.5, aBv)), warm, smoothstep(0.6, 1.5, aBv));
  vCol = mix(vec3(1.0), tint, 0.6);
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
const routeVS = `
attribute vec3 aPos;
attribute float aK;
uniform mat4 uMVP;
uniform float uExag;
varying float vK;
void main() { vK = aK; gl_Position = uMVP * vec4(aPos.x, aPos.y * uExag + 0.012, aPos.z, 1.0); }`;

const routeFS = `
uniform vec3 uRouteCol;
uniform float uProgress;
varying float vK;
void main() {
  float done = step(vK, uProgress);
  gl_FragColor = vec4(uRouteCol * mix(0.55, 1.0, done), 1.0);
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
