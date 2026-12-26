// GLSL for the terrain. One source per program, written in ESSL 1.00 style;
// header() turns it into ESSL 3.00 for WebGL2.

export function header(gl2, stage) {
  if (gl2) {
    return stage === "vs"
      ? "#version 300 es\n#define attribute in\n#define varying out\nprecision highp float;\n"
      : "#version 300 es\nprecision highp float;\n#define varying in\nout vec4 fragColor;\n#define gl_FragColor fragColor\n";
  }
  return stage === "vs" ? "precision highp float;\n" : "#extension GL_OES_standard_derivatives : enable\nprecision highp float;\n";
}

const terrainVS = `
attribute vec3 aPos;
attribute vec3 aNor;
uniform mat4 uMVP;
uniform float uExag;
uniform float uBase;
uniform float uPoint;
uniform vec3 uEye;
varying vec3 vPos;
varying vec3 vNor;
varying float vDist;
void main() {
  vec3 p = vec3(aPos.x, (aPos.y - uBase) * uExag, aPos.z);
  vPos = aPos;
  vNor = normalize(vec3(aNor.x * uExag, aNor.y, aNor.z * uExag));
  vDist = distance(p, uEye);
  gl_Position = uMVP * vec4(p, 1.0);
  gl_PointSize = clamp(uPoint * 18.0 / vDist, 1.0, uPoint);
}`;

// shared lighting: one low light, depth haze, snow above a fixed elevation,
// a warm alpenglow on the high faces that fades out after load.
const shade = `
uniform vec3 uInk;
uniform vec3 uBg;
uniform vec3 uWarm;
uniform vec3 uLight;
uniform float uGlow;
uniform float uSnow;
uniform vec2 uFog;
uniform vec2 uNear;
uniform float uFade;
uniform float uGamma;
varying vec3 vPos;
varying vec3 vNor;
varying float vDist;
vec4 tone(float line) {
  float lit = clamp(dot(normalize(vNor), uLight), 0.0, 1.0);
  float snow = smoothstep(uSnow - 0.06, uSnow + 0.04, vPos.y);
  float k = line * mix(0.38, 1.0, lit) * mix(0.62, 1.0, snow);
  k *= 1.0 - 0.75 * smoothstep(uFog.x, uFog.y, vDist);
  k *= mix(0.1, 1.0, smoothstep(uNear.x, uNear.y, vDist));
  k *= mix(0.55, 1.0, smoothstep(1.4, 2.4, vPos.y));
  k = pow(clamp(k, 0.0, 1.0), uGamma) * uFade;
  vec3 ink = mix(uInk, uWarm, uGlow * lit * smoothstep(uSnow - 0.3, uSnow + 0.2, vPos.y));
  return vec4(mix(uBg, ink, clamp(k, 0.0, 1.0)), 1.0);
}`;

const fillFS = `
uniform float uContour;
${shade}
void main() {
  if (uContour <= 0.0) { gl_FragColor = vec4(uBg, 1.0); return; }
  float v = vPos.y * 1000.0 / uContour;
  float d = fwidth(v);
  float f = abs(fract(v - 0.5) - 0.5) / max(d, 1e-4);
  float major = step(abs(mod(floor(v + 0.5), 5.0)), 0.5);
  float line = (1.0 - clamp(f / (1.0 + major * 0.6), 0.0, 1.0));
  line *= mix(0.72, 1.0, major) * (1.0 - smoothstep(0.35, 0.9, d));
  gl_FragColor = tone(line);
}`;

const lineFS = `
uniform float uAlpha;
${shade}
void main() { gl_FragColor = tone(uAlpha); }`;

const pointFS = `
uniform float uAlpha;
${shade}
void main() { gl_FragColor = tone(uAlpha); }`;

// Sky: full-screen triangle; a horizon haze band and nothing else.
const skyVS = `
attribute vec2 aPos;
varying vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.999, 1.0); }`;

const skyFS = `
uniform vec3 uBg;
uniform vec3 uHaze;
uniform float uHorizon;
uniform float uHazeK;
varying vec2 vUv;
void main() {
  float d = abs(vUv.y - uHorizon);
  float h = exp(-d * 9.0) * uHazeK;
  gl_FragColor = vec4(mix(uBg, uHaze, h), 1.0);
}`;

const starVS = `
attribute vec3 aStar;
uniform float uScale;
varying float vB;
void main() { vB = aStar.z; gl_Position = vec4(aStar.xy, 0.998, 1.0); gl_PointSize = uScale * (0.8 + aStar.z); }`;

const starFS = `
uniform vec3 uInk;
uniform vec3 uBg;
uniform float uStars;
varying float vB;
void main() { gl_FragColor = vec4(mix(uBg, uInk, vB * uStars), 1.0); }`;

export const programs = {
  fill: { vs: terrainVS, fs: fillFS },
  line: { vs: terrainVS, fs: lineFS },
  point: { vs: terrainVS, fs: pointFS },
  sky: { vs: skyVS, fs: skyFS },
  star: { vs: starVS, fs: starFS },
};

export function source(name, gl2) {
  const p = programs[name];
  return { vs: header(gl2, "vs") + p.vs, fs: header(gl2, "fs") + p.fs };
}
