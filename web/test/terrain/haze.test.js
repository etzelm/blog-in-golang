// The air between the eye and the land (shaders.js HAZE, sky.js): blue goes
// first, the haze is brighter toward a low sun, and every program that draws
// something on the ground uses the same one.
import { describe, expect, it } from "vitest";
import { AIR, CLEAR_HAZE, HAZE, HAZE_SHARE, source, thinAir } from "../../../blog/public/js/terrain/shaders.js";
import { createAtmosphere, display, RIM_LOW, rimGain, rimLow, skyRadiance, tinted } from "../../../blog/public/js/terrain/sky.js";
import { inversionSource } from "../../../blog/public/js/terrain/inversion.js";
import { houseSource, roadSource } from "../../../blog/public/js/terrain/town.js";
import { treeSource } from "../../../blog/public/js/terrain/trees.js";
import { waterSource } from "../../../blog/public/js/terrain/water.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { smokeLight } from "../../../blog/public/js/terrain/smoke.js";
import { dim } from "../../../blog/public/js/terrain/wx.js";
import { toward } from "../../../blog/public/js/terrain/astro.js";

// the shader's haze in JS, for a clear day at the desktop's setting
const K = [12, 0.014];
const clearAir = (d, k = K, eyeKm = 2.2) => {
  const [air, dust] = thinAir(eyeKm), haze = k[1] - Math.min(k[1], CLEAR_HAZE) * (1 - dust);
  return AIR.map((a) => Math.exp(-(HAZE_SHARE * Math.max(d - k[0], 0) * haze + d * air * a)));
};
const hazed = (col, d, fog) => clearAir(d).map((t, i) => (fog[i] ** 2.2 + (col[i] ** 2.2 - fog[i] ** 2.2) * t) ** (1 / 2.2));
const day = (alt, az = 230) => createAtmosphere()(resolve(1), { alt, az }, 0, [0, 0, 0], false, undefined);
const at = (L, az) => {
  // the colour of the air at a bearing (degrees from north), as in the shader
  const d = toward({ alt: 0, az });
  const c = d[0] * L.fogSun[0] + d[2] * L.fogSun[1];
  return L.fog.map((v, k) => Math.min(1, Math.max(0, v + L.fogDir[k] + L.fogDir[3 + k] * c + L.fogDir[6 + k] * c * c)));
};
const sum = (v) => v[0] + v[1] + v[2];

describe("haze with distance", () => {
  it("turns dark forest blue on the way to the mountains, and keeps snow white", () => {
    const L = day(19), forest = [0.18, 0.22, 0.15], snow = [0.95, 0.95, 0.95];
    const far = hazed(forest, 30, L.fog);
    expect(forest[2]).toBeLessThan(forest[1]);
    expect(far[2]).toBeGreaterThan(far[1] + 0.04);
    expect(far[1]).toBeGreaterThan(far[0] + 0.02);
    const peak = hazed(snow, 32, L.fog);
    expect(Math.max(...peak) - Math.min(...peak)).toBeLessThan(0.05);
  });
  it("leaves the town as it is, and all but hides the land at the horizon", () => {
    expect(Math.min(...clearAir(4))).toBeGreaterThan(0.9);
    expect(Math.max(...clearAir(300))).toBeLessThan(0.05);
  });
  it("gets thinner with height, the haze sooner than the air, but not fog", () => {
    const low = thinAir(1.2), mid = thinAir(3), high = thinAir(9);
    expect(low[1]).toBeCloseTo(1, 1);
    for (const k of [0, 1]) expect(low[k] > mid[k] && mid[k] > high[k]).toBe(true);
    expect(high[1]).toBeLessThan(0.5 * high[0]);
    expect(clearAir(60, K, 9)[2]).toBeGreaterThan(clearAir(60)[2] * 1.5);
    expect(clearAir(5, [1, 1], 9)[1]).toBeLessThan(0.1);
  });
  it("is the same for all colours in thick air", () => {
    const [r, , b] = clearAir(20, [1, 0.3]);
    expect(Math.abs(r - b)).toBeLessThan(0.01);
  });
});

describe("the colour of the air by direction", () => {
  // the row of the sky that the land fades into, as the shader draws it
  const row = (L, off, alt) => display(skyRadiance(0, off, alt), L.atm.exposure * rimGain(0, alt));
  it("is the sky's own at the horizon there, by day and around sunset", () => {
    for (const alt of [-3, 0, 3, 8, 20, 60]) {
      const L = day(alt, 230);
      // near the sun the aureole is sharper than the curve
      for (const off of [45, 70, 90, 110, 150, 180]) {
        at(L, 230 + off).forEach((v, k) => expect(Math.abs(v - row(L, off, alt)[k])).toBeLessThan(alt < -2 ? 0.2 : 0.06));
      }
    }
  });
  it("is brighter toward a low sun than away from it, and even at noon", () => {
    const low = day(4), high = day(60);
    expect(sum(at(low, 260)) - sum(at(low, 60))).toBeGreaterThan(0.08);
    expect(Math.abs(sum(at(high, 260)) - sum(at(high, 60)))).toBeLessThan(0.1);
  });
  it("goes through cloud and smoke as the sky does", () => {
    const L = day(6);
    // the real maps, at any strength: the haze after them is the map of the haze before
    const both = (x) => smokeLight(dim(x, 0.6), 0.5);
    const out = tinted(L, both);
    const mean = both({ ...L, fog: at(L, 320) }).fog;
    const aureole = out.atm.mieK;
    expect(aureole).toBeGreaterThan(0.1);
    expect(aureole).toBeLessThan(0.9);
    at(out, 320).forEach((v, k) => expect(v).toBeCloseTo(out.fog[k] + aureole * (mean[k] - out.fog[k]), 3));
    // under full cloud the sun's side is as grey as the rest
    const grey = tinted(L, (x) => dim(x, 1));
    if (grey.sunK === 0) expect(sum(at(grey, 230))).toBeCloseTo(sum(at(grey, 50)), 6);
    // no model (night): one colour all round
    expect(tinted(resolve(0), (x) => x).fogDir).toBeUndefined();
  });
});

describe("the rim of the sky near sunset", () => {
  it("is shown brighter only low down and only under a low sun", () => {
    expect(rimLow(3)).toBeCloseTo(RIM_LOW, 6);
    expect(rimLow(20)).toBe(0);
    expect(rimGain(0, 3)).toBeCloseTo(1 + RIM_LOW, 6);
    expect(rimGain(-2, 3)).toBeCloseTo(1 + RIM_LOW, 6);
    expect(rimGain(12, 3)).toBeLessThan(1.03);
    expect(day(3).atm.low).toBeCloseTo(RIM_LOW, 6);
  });
});

describe("one haze for everything on the ground", () => {
  it("is in every program that draws there", () => {
    const uses = (all) => /hazed\(col|hazed\(shoulder|airlight\(|clearAir\(d\)|through\(v/.test(all.split(HAZE.trim()).join(""));
    expect(uses(HAZE)).toBe(false);
    for (const s of [source("surface", true), source("deck", true), source("rain", true), source("sky", true), treeSource(), houseSource(), roadSource(), waterSource("lake"), waterSource("river"), inversionSource()]) {
      const all = s.vs + s.fs;
      expect(all).toContain(HAZE.trim());
      expect(uses(all)).toBe(true);
      // the old one, the same for all colours
      expect(all).not.toContain("float fog = 1.0 - exp");
    }
  });
});
