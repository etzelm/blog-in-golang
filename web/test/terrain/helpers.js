// Shared test doubles for the terrain modules.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const file = (name) => resolve(import.meta.dirname, "../../../blog/public/terrain", name);
export const readBin = (name) => {
  const b = readFileSync(file(name));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
export const peaksDoc = () => JSON.parse(readFileSync(file("peaks.json"), "utf8"));

export const UNIFORMS = [
  "uMVP", "uExag", "uBase", "uPoint", "uEye", "uInk", "uBg", "uWarm", "uLight", "uGlow", "uSnow",
  "uFog", "uNear", "uFade", "uContour", "uAlpha", "uHaze", "uHorizon", "uHazeK", "uScale", "uStars",
];

// mockGL records every call as [name, ...args]. Upper-case names are constants.
export function mockGL({ compileOk = true, linkOk = true, onReadPixels = null } = {}) {
  const calls = [];
  const consts = new Map();
  const K = (n) => {
    if (!consts.has(n)) consts.set(n, consts.size + 1);
    return consts.get(n);
  };
  const impl = {
    drawingBufferWidth: 640,
    drawingBufferHeight: 320,
    createShader: (t) => ({ kind: "shader", t }),
    getShaderParameter: () => compileOk,
    getShaderInfoLog: () => "boom",
    createProgram: () => ({ kind: "program" }),
    getProgramParameter: (p, k) => (k === K("ACTIVE_UNIFORMS") ? UNIFORMS.length : linkOk),
    getProgramInfoLog: () => "linkfail",
    getActiveUniform: (p, i) => ({ name: UNIFORMS[i] }),
    getUniformLocation: (p, n) => "loc:" + n,
    getAttribLocation: (p, n) => "attr:" + n,
    createBuffer: () => ({ kind: "buffer" }),
    getExtension: () => ({}),
    readPixels: () => { if (onReadPixels) onReadPixels(); },
  };
  const gl = new Proxy({}, {
    get(_, prop) {
      if (prop === "calls") return calls;
      if (prop === "K") return K;
      if (prop === "count") return (n) => calls.filter((c) => c[0] === n).length;
      if (typeof prop !== "string") return undefined;
      if (prop in impl && typeof impl[prop] !== "function") return impl[prop];
      if (/^[A-Z][A-Z0-9_]*$/.test(prop)) return K(prop);
      return (...args) => {
        calls.push([prop, ...args]);
        return prop in impl ? impl[prop](...args) : undefined;
      };
    },
  });
  return gl;
}

export function frameUniforms(over = {}) {
  return {
    mvp: new Float32Array(16), eye: [0, 1, 0], exag: 2, base: 1, fade: 1, glow: 0.5, light: [0, 1, 0], snowKm: 2.1,
    fog: [40, 90], near: [8, 30], horizon: 0.5, point: 2.2, dpr: 1, contour: 50, ...over,
  };
}
