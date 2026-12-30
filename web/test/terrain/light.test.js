// The light on the ground by the sun's height (light.js daylight), derived
// again here from the sky's own atmosphere and compared.
import { describe, expect, it } from "vitest";
import { daylight, resolve, resolveSky, PRESETS, moonPhaseLight, MOON_SKY } from "../../../blog/public/js/terrain/light.js";
import { ATMOS, OBSERVER_KM, columns, skyRadiance, toRgb, transmit } from "../../../blog/public/js/terrain/sky.js";

const RAD = Math.PI / 180;
const lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
const sin = (d) => Math.sin(Math.max(0, d) * RAD);

// direct beam and the sky summed over the hemisphere, sunlight above the air = 1
function irradiance(alt, n = 12) {
  const sun = alt > 0 ? toRgb(transmit(columns(ATMOS.ground + OBSERVER_KM, sin(alt), 200))).map((v) => Math.max(0, v)) : [0, 0, 0];
  const sky = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const e = ((i + 0.5) * 90) / n;
    const w = Math.sin(e * RAD) * Math.cos(e * RAD) * ((90 / n) * RAD) * ((180 / n) * RAD) * 2;
    for (let j = 0; j < n; j++) skyRadiance(e, ((j + 0.5) * 180) / n, alt, 20).forEach((v, k) => { sky[k] += Math.max(0, v) * w; });
  }
  return { sun, sky };
}
const scene = (x, alt) => lum(x.sky) + lum(x.sun) * (0.65 * sin(alt) + 0.35);

describe("daylight on the ground", () => {
  const noon = irradiance(40);
  const white = noon.sun.map((v, k) => v * sin(40) + noon.sky[k]);
  const at4 = scene(irradiance(4), 4), at20 = scene(irradiance(20), 20);
  const adapt = (r, alt) => (alt >= 4 ? (r / at20) ** 0.15 : (at4 / at20) ** 0.15 * (r / at4) ** 0.4) / r;

  it("is what the sky's atmosphere lets through", () => {
    for (const alt of [-4, 2, 8, 20, 45, 70]) {
      const x = irradiance(alt);
      const k = adapt(scene(x, alt), alt);
      const screen = (v) => v.map((c, i) => (((c * lum(white)) / white[i]) * k) ** (1 / 2.2));
      const got = daylight(alt);
      screen(x.sun).forEach((v, i) => expect(Math.abs(got.sun[i] - v)).toBeLessThan(0.03));
      screen(x.sky).forEach((v, i) => expect(Math.abs(got.amb[i] - v)).toBeLessThan(0.03));
    }
  });
  it("runs smoothly between its rows and stops at its ends", () => {
    let was = daylight(-6);
    for (let alt = -6; alt <= 70; alt += 0.25) {
      const now = daylight(alt);
      now.sun.concat(now.amb).forEach((v, i) => expect(Math.abs(v - was.sun.concat(was.amb)[i])).toBeLessThan(0.27));
      was = now;
    }
    expect(daylight(-30)).toEqual(daylight(-6));
    expect(daylight(89)).toEqual(daylight(70));
    expect(daylight(-30).sun).toEqual([0, 0, 0]);
  });
  it("matches the hand-made winter noon it replaces", () => {
    const l = daylight(21);
    PRESETS.day.sun.forEach((v, i) => expect(Math.abs(l.sun[i] - v)).toBeLessThan(0.1));
    PRESETS.day.amb.forEach((v, i) => expect(Math.abs(l.amb[i] - v)).toBeLessThan(0.03));
  });
});

describe("the light for the real sky", () => {
  const sky = (alt, dayK, moonAlt = -20) => ({ dayK, sun: { alt, az: 180 }, moon: { alt: moonAlt, az: 90, frac: 1 } });
  it("follows the sun's height by day and leaves the night alone", () => {
    expect(resolveSky(sky(50, 1)).sun).toEqual(daylight(50).sun);
    expect(lum(resolveSky(sky(65, 1)).sun)).toBeLessThan(lum(resolveSky(sky(21, 1)).sun));
    // low sun is redder than high sun
    const [r, , b] = resolveSky(sky(3, 1)).sun;
    expect(r / b).toBeGreaterThan(2);
    expect(resolveSky(sky(-30, 0)).amb).toEqual(PRESETS.night.amb);
    expect([resolveSky(sky(50, 1)).lin, resolveSky(sky(-30, 0)).lin, resolve(1).lin]).toEqual([1, 0, undefined]);
  });
  it("goes by the turned sun in the last section", () => {
    expect(resolveSky(sky(50, 1), 1).sun[2]).toBeCloseTo(daylight(4).sun[2], 6);
    const half = resolveSky(sky(50, 1), 0.5).sun[2];
    expect(half).toBeGreaterThan(daylight(4).sun[2]);
    expect(half).toBeLessThan(daylight(50).sun[2] + 0.05);
    expect(resolveSky(sky(-30, 0), 1).amb).toEqual(PRESETS.night.amb);
  });
});

describe("moonlight", () => {
  const at = (frac, moonAlt = 50, sunAlt = -40) => resolveSky({ sun: { alt: sunAlt, az: 300 }, moon: { alt: moonAlt, az: 180, frac }, dayK: 0 });
  it("falls off with the phase as measured: a half moon gives about a tenth", () => {
    expect(moonPhaseLight(1)).toBe(1);
    expect(moonPhaseLight(0.5)).toBeGreaterThan(0.08);
    expect(moonPhaseLight(0.5)).toBeLessThan(0.12);
    expect(moonPhaseLight(0)).toBeLessThan(0.001);
    expect(moonPhaseLight(1.0001)).toBe(1);
  });
  it("turns the air blue with the ground: full moon, half moon, none", () => {
    const [full, half, none, set] = [at(1), at(0.5), at(0), at(1, -5)];
    for (const k of ["zenith", "horizon", "fog", "sun"]) {
      expect(full[k][2]).toBeGreaterThan(half[k][2]);
      expect(half[k][2]).toBeGreaterThan(none[k][2]);
      expect(set[k][2]).toBeLessThanOrEqual(none[k][2]);
    }
    expect(set.zenith).toEqual(PRESETS.night.zenith);
    expect(full.zenith[2]).toBeGreaterThan(3 * full.zenith[0]);
    full.zenith.forEach((v, i) => expect(v).toBeCloseTo(PRESETS.night.zenith[i] + MOON_SKY.zenith[i], 9));
  });
  it("waits for twilight to end before it lights the air", () => {
    expect(at(1, 50, -6).zenith).toEqual(PRESETS.night.zenith);
    expect(at(1, 50, -10).zenith[2]).toBeGreaterThan(PRESETS.night.zenith[2]);
    expect(at(1, 50, -10).zenith[2]).toBeLessThan(at(1).zenith[2]);
  });
});

describe("the contour lines at night", () => {
  it("add less light than the dark ground itself has", () => {
    const n = PRESETS.night;
    // forest, the darkest ground, under the moonless sky
    const ground = 0.24 * (n.amb[1] + 0.35 * n.sun[1]);
    expect(n.ink[1] * n.inkK).toBeLessThan(ground);
  });
});
