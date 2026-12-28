// How the snow looks where no data says (shaders.js SNOW): the ragged edge,
// bare rock and the wind's relief. The functions are GLSL; the few lines that
// decide are run here as JS, taken from the shader itself.
import { describe, expect, it } from "vitest";
import { DEPTH_MM, source } from "../../../blog/public/js/terrain/shaders.js";

const { fs } = source("surface", true);
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// a float function of the shader as JS: declarations lose their type
const fn = (name, ...args) => {
  const body = new RegExp(`float ${name}\\([^)]*\\) \\{([\\s\\S]*?)\\n?\\}`).exec(fs)[1];
  return new Function("smoothstep", "uSnowKm", ...args, body.replace(/\/\/.*$/gm, "").replace(/\bfloat (\w+) =/g, "const $1 ="));
};
const rock = fn("bareRock", "r", "slope"), line = fn("snowLine", "bareRock", "r", "h", "slope", "n"), depth = fn("depthCover", "bareRock", "max", "mm", "patchy", "r", "slope");
const bare = (r, slope) => rock(smoothstep, 2.0, r, slope);
const cover = (r, h, slope, north = 0) => line(smoothstep, 2.0, bare, r, h, slope, { z: -north });
const deep = (mm, patchy = 0.5, r = 0, slope = 0.05) => depth(smoothstep, 2.0, bare, Math.max, mm, patchy, r, slope);
// the noise of ragged() at its strongest
const R = 0.55;

describe("the edge of the snow", () => {
  it("lies about the snow line, up and down by a couple of hundred metres", () => {
    expect(cover(0, 2.2, 0.1)).toBe(1);
    expect(cover(0, 1.7, 0.1)).toBe(0);
    // the same height is white in one place and bare in the next
    expect(cover(0.4, 1.9, 0.1)).toBe(1);
    expect(cover(-0.4, 1.9, 0.1)).toBe(0);
  });
  it("comes lower on a north face than on a south one", () => {
    const at = (north) => { let h = 1.4; while (cover(0, h, 0.1, north) < 0.5) h += 0.005; return h; };
    expect(at(0.4)).toBeLessThan(at(-0.4) - 0.1);
  });
  it("is worked out only near or above the line", () => {
    expect(fs).toContain("if (uSnowMode < 0.5 && h < uSnowKm - 0.6) return 0.0;");
    // the lowest the edge can come: all of the noise, a due north wall
    expect(cover(R, 1.39, 0, 1)).toBe(0);
    // and no measured depth under this shows either
    expect(deep(DEPTH_MM, 1, R)).toBe(0);
    expect(deep(DEPTH_MM + 1, 1, R)).toBeGreaterThan(0);
    expect(fs).toContain(`if (mm < ${DEPTH_MM.toFixed(1)}) return 0.0;`);
  });
  it("covers as much ground on average as before, for any depth", () => {
    const mean = (f) => { let s = 0; for (let i = 0; i <= 40; i++) for (let j = -10; j <= 10; j++) s += f(i / 40, (j / 10) * 0.3); return s / 41 / 21; };
    for (const mm of [10, 20, 30, 40, 60, 100, 500]) {
      expect(Math.abs(mean((p, r) => deep(mm, p, r)) - mean((p) => smoothstep(15, 60, mm * (0.6 + 0.8 * p))))).toBeLessThan(0.02);
    }
    expect(deep(0)).toBe(0);
    expect(deep(400, 0, -R)).toBe(1);
  });
});

describe("rock", () => {
  it("shows on steep faces and never on gentle ones", () => {
    expect(bare(0, 0.15)).toBe(0);
    expect(bare(-0.55, 0.19)).toBe(0);
    expect(bare(0, 0.6)).toBeCloseTo(0.9, 9);
    // ribs and gullies between
    expect(bare(-0.3, 0.45)).toBeGreaterThan(0.7);
    expect(bare(0.4, 0.45)).toBe(0);
  });
});

describe("rock under deep snow", () => {
  it("stays bare on a steep face, with a measured depth as with the fixed line", () => {
    for (const mm of [300, 1500, 4000]) expect(deep(mm, 0.5, 0, 0.6)).toBeCloseTo(0.1, 9);
    expect(cover(0, 2.9, 0.6)).toBeCloseTo(0.1, 9);
  });
});

describe("detail and distance", () => {
  it("goes before it is finer than a pixel", () => {
    for (const f of ["ragged", "drifts"]) {
      const body = fs.slice(fs.indexOf(f + "(vec2 xn) {"), fs.indexOf("}\n", fs.indexOf("return", fs.indexOf(f + "(vec2 xn) {"))));
      const guards = [...body.matchAll(/if \(gPx < ([\d.]+)/g)].map((m) => m[1]);
      const fades = [...body.matchAll(/smoothstep\([\d.]+, ([\d.]+), gPx\)/g)].map((m) => m[1]);
      expect(guards.length).toBe(2);
      expect(fades.slice(-2)).toEqual(guards);
    }
  });
  it("tilts only ground that has snow on it, before the light falls on it", () => {
    const at = (s) => { expect(fs).toContain(s); return fs.lastIndexOf(s); };
    expect(at("float sn = snowCover(xn, h, slope, n);")).toBeLessThan(at("if (sn > 0.05) {"));
    expect(at("if (sn > 0.05) {")).toBeLessThan(at("float lam = max(dot(n, normalize(uLight)), 0.0)"));
    // a surface rising to the east leans its normal west; north is -z
    at("n = normalize(n + vec3(-g.x, 0.0, g.y));");
    expect(at("gPx = max(min(")).toBeLessThan(at("float sn = snowCover(xn, h, slope, n);"));
  });
});
