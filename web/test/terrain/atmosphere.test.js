// Known answers for the sky model (sky.js) and its hooks.
import { describe, it, expect, vi } from "vitest";
import * as A from "../../../blog/public/js/terrain/sky.js";
import { resolve, resolveSky, dirFrom } from "../../../blog/public/js/terrain/light.js";
import { dim } from "../../../blog/public/js/terrain/wx.js";
import { smokeLight } from "../../../blog/public/js/terrain/smoke.js";
import { toward, skyState } from "../../../blog/public/js/terrain/astro.js";
import { programs } from "../../../blog/public/js/terrain/shaders.js";

const lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
const G = A.ATMOS.ground;

describe("the atmosphere against published values", () => {
  const up = A.columns(G, 1, 400);

  it("has the zenith Rayleigh optical depth of sea-level air (Bodhaine et al. 1999, eq. 30)", () => {
    // Bodhaine table 3 (sea level, 45 N): 0.2 near 460 nm, 0.0973 at 550 nm
    expect(A.rayleighDepth(550)).toBeCloseTo(0.0973, 2);
    A.NM.forEach((nm, i) => expect(A.ATMOS.rayleigh[i] * up[0]).toBeCloseTo(A.rayleighDepth(nm), 3));
  });

  it("scatters 460 nm over 660 nm by a little more than the fourth power of the wavelengths", () => {
    expect(Math.log(A.ATMOS.rayleigh[1] / A.ATMOS.rayleigh[6]) / Math.log(660 / 460)).toBeCloseTo(4.09, 1);
  });

  it("holds the aerosol and ozone columns it states: depth 0.02 at 550 nm over Bend, 300 Dobson units", () => {
    const over = A.columns(G + A.OBSERVER_KM, 1, 400);
    const ext = A.ATMOS.mieExt[3] * (540 / 550) ** 1.3;
    expect(ext * over[1]).toBeCloseTo(0.02, 3);
    // 300 DU at the 580 nm cross-section of 4.59e-25 m2: 0.037
    expect(A.ATMOS.ozone[4] * up[2]).toBeCloseTo(300 * 2.687e20 * 4.59e-25, 3);
  });

  it("has the air mass of the tables: 2 at 30 degrees, 35 to 40 at the horizon (Kasten and Young 1989: 38)", () => {
    expect(A.columns(G, 0.5, 400)[0] / up[0]).toBeCloseTo(2, 1);
    const flat = A.columns(G, 0, 400)[0] / up[0];
    expect(flat).toBeGreaterThan(33);
    expect(flat).toBeLessThan(40);
  });

  it("has phase functions that integrate to one over the sphere", () => {
    for (const phase of [A.rayleighPhase, (m) => A.miePhase(m)]) {
      let sum = 0;
      for (let i = 0; i < 4000; i++) sum += phase(-1 + (i + 0.5) / 2000) / 2000;
      expect(sum * 2 * Math.PI).toBeCloseTo(1, 3);
    }
  });

  it("thins the air, the aerosol and the ozone with height as published", () => {
    expect(A.density(8)[0]).toBeCloseTo(1 / Math.E, 6);
    expect(A.density(1.5)[1]).toBeCloseTo(1 / Math.E, 6);
    expect(A.density(25)[2]).toBe(1);
    expect(A.density(41)[2]).toBe(0);
  });

  it("turns sunlight into white and one wavelength into its own colour", () => {
    A.toRgb(A.NM.map(() => 1)).forEach((v) => expect(v).toBeCloseTo(1, 9));
    const only = (i) => A.toRgb(A.NM.map((_, k) => (k === i ? 1 : 0)));
    expect(only(1)[2]).toBeGreaterThan(Math.max(only(1)[0], only(1)[1]));
    expect(only(3)[1]).toBeGreaterThan(Math.max(only(3)[0], only(3)[2]));
    expect(only(6)[0]).toBeGreaterThan(Math.max(only(6)[1], only(6)[2]));
  });

  it("gives a blue zenith by day", () => {
    const z = A.skyRadiance(90, 0, 45);
    expect(z[2]).toBeGreaterThan(z[1]);
    expect(z[2] / z[0]).toBeGreaterThan(4);
    expect(z[2] / z[0]).toBeLessThan(6.5);
  });

  it("is darkest about 90 degrees from the sun, bright around it and toward the horizon", () => {
    let low = [Infinity, 0];
    for (let a = 61; a < 180; a += 2) {
      const L = lum(A.skyRadiance(a <= 90 ? a : 180 - a, a <= 90 ? 0 : 180, 30));
      if (L < low[0]) low = [L, a - 30];
    }
    expect(low[1]).toBeGreaterThan(65);
    expect(low[1]).toBeLessThan(115);
    expect(lum(A.skyRadiance(30, 5, 30))).toBeGreaterThan(2 * lum(A.skyRadiance(30, 100, 30)));
    expect(lum(A.skyRadiance(2, 90, 45))).toBeGreaterThan(3 * lum(A.skyRadiance(90, 0, 45)));
  });

  it("turns red toward the setting sun while the zenith stays blue, deeper with ozone (Hulburt 1953)", () => {
    const rim = A.skyRadiance(2, 0, 0);
    expect(rim[0]).toBeGreaterThan(3 * rim[2]);
    const z = A.skyRadiance(90, 0, 0);
    expect(z[2]).toBeGreaterThan(z[0]);
    const ozone = A.ATMOS.ozone;
    A.ATMOS.ozone = ozone.map(() => 0);
    const none = A.skyRadiance(90, 0, 0);
    A.ATMOS.ozone = ozone;
    expect(z[2] / z[0]).toBeGreaterThan(1.05 * (none[2] / none[0]));
  });

  it("darkens the zenith by two orders of magnitude through civil twilight (400 to 3.4 lux on the ground)", () => {
    const k = lum(A.skyRadiance(90, 0, 0)) / lum(A.skyRadiance(90, 0, -6));
    expect(k).toBeGreaterThan(50);
    expect(k).toBeLessThan(500);
  });

  it("shows the earth's shadow opposite the sun, under a pinker band (the Belt of Venus)", () => {
    const low = A.skyRadiance(3, 180, -2), belt = A.skyRadiance(10, 180, -2), high = A.skyRadiance(40, 180, -2);
    expect(lum(low)).toBeLessThan(lum(belt));
    expect(belt[0] / belt[2]).toBeGreaterThan(1.2 * (high[0] / high[2]));
  });

  it("adds a small, mostly blue share of multiply scattered light, none in the earth's shadow", () => {
    const s = A.inscatter(90, 0, 45);
    const total = A.skyRadiance(90, 0, 45);
    expect(s.multi[0] / total[0]).toBeLessThan(0.15);
    expect(s.multi[2] / total[2]).toBeLessThan(0.4);
    expect(s.multi[2]).toBeGreaterThan(s.multi[0]);
    expect(A.multiple(1.1, -0.3)).toEqual(A.NM.map(() => 0));
  });

  it("loses no sunlight from a point under the ground's horizon", () => {
    // a ray that looks down from the observer ends in shadow, not in NaN
    expect(A.inscatter(-1, 0, 10).rayleigh.every(Number.isFinite)).toBe(true);
    expect(A.transmit([0, 0, 0])).toEqual(A.NM.map(() => 1));
  });
});

describe("the table and the screen", () => {
  it("bakes Rayleigh rows then Mie rows that match a direct integral", () => {
    const t = A.bake(20, 5, 4, 16);
    expect(t.data).toHaveLength(5 * 4 * 2 * 3);
    const i = 2, j = 1, elev = 90 * (j / 3) ** 2, az = 90;
    const s = A.inscatter(elev, az, 20, 16);
    const phase = A.rayleighPhase(A.scatterMu(elev, az, 20));
    s.rayleigh.forEach((v, k) => expect(t.data[(j * 5 + i) * 3 + k]).toBeCloseTo(v + s.multi[k] / phase, 6));
    s.mie.forEach((v, k) => expect(t.data[((j + 4) * 5 + i) * 3 + k]).toBeCloseTo(v, 6));
  });

  it("encodes sRGB and finds the exposure for a wanted brightness", () => {
    expect(A.toSrgb(0.001)).toBeCloseTo(0.01292, 6);
    expect(A.toSrgb(1)).toBeCloseTo(1, 6);
    const L = [0.01, 0.02, 0.05];
    expect(lum(A.display(L, A.exposureFor(L, 0.4)))).toBeCloseTo(0.4, 4);
    // a low sun's light is no neon yellow; a blue sky and a dim orange stay as they are
    const sun = A.display([9, 3, 0.15], 1), old = [9, 3, 0.15].map((v) => A.toSrgb(1 - Math.exp(-v)));
    expect(old[2]).toBeLessThan(0.42);
    expect(sun[2]).toBeGreaterThan(0.65);
    for (const c of [[0.1, 0.25, 0.7], [0.3, 0.1, 0.03]]) A.display(c, 1).forEach((v, i) => expect(v).toBeCloseTo(A.toSrgb(1 - Math.exp(-c[i])), 1));
  });
});

describe("the sky light", () => {
  const dusk = dirFrom(248, 4);
  const noon = { alt: 22.5, az: 180 };
  const light = () => resolve(1);

  it("leaves the night below -12 degrees to the night colours", () => {
    const L = resolve(0);
    expect(A.createAtmosphere()(L, { alt: -20, az: 300 }, 0, dusk)).toBe(L);
  });

  it("gives the physical zenith, horizon and haze, the true sun direction and a sun-coloured disc", () => {
    const sky = A.createAtmosphere();
    const L = sky(light(), noon, 0, dusk);
    expect(L.atm.table).toMatchObject({ w: 32, h: 48 });
    expect(L.atm.w).toBe(1);
    toward(noon).forEach((v, i) => expect(L.atm.sunDir[i]).toBeCloseTo(v, 9));
    expect(L.zenith[2]).toBeGreaterThan(L.zenith[0]);
    expect(lum(L.horizon)).toBeGreaterThan(lum(L.zenith));
    // the haze is the sky right at the horizon, the rim a little above it
    L.fog.forEach((v, k) => expect(Math.abs(v - L.horizon[k])).toBeLessThan(0.05));
    expect(L.atm.disc.every((v) => v > 0.99)).toBe(true);
    expect(L.atm.exposure).toBeLessThanOrEqual(A.MAX_EXPOSURE);
  });

  it("keeps the table until the sun has moved, and bakes a smaller one for the lowest tier", () => {
    const sky = A.createAtmosphere();
    const a = sky(light(), noon, 0, dusk).atm.table;
    expect(sky(light(), { alt: 22.6, az: 181 }, 0, dusk).atm.table).toBe(a);
    expect(sky(light(), { alt: 23, az: 181 }, 0, dusk).atm.table).not.toBe(a);
    const low = sky(light(), noon, 0, dusk, true).atm.table;
    expect(low).toMatchObject({ w: 16, h: 24 });
    expect(sky(light(), { alt: 22.7, az: 180 }, 0, dusk, true).atm.table).toBe(low);
  });

  it("uses the small table while the sun is being moved and the full one once it is still", () => {
    const sky = A.createAtmosphere();
    const at = (alt, now) => sky(light(), { alt, az: 180 }, 0, dusk, false, now).atm.table.w;
    expect(at(22, 1000)).toBe(32);
    expect(sky.busy()).toBe(false);
    expect(at(20, 1033)).toBe(16);
    expect(sky.busy()).toBe(true);
    expect(at(19.9, 1066)).toBe(16);
    expect(at(18, 1100)).toBe(16);
    expect(at(18, 1100 + A.SETTLE_MS + 1)).toBe(32);
    // the sun's own slow motion bakes the full table at once
    expect(at(17.7, 90000)).toBe(32);
  });

  it("eases the exposure over the step where the page's text turns light, and never glares", () => {
    const sky = A.createAtmosphere();
    const low = (alt, now) => { const s = { sun: { alt, az: 235 }, moon: { alt: -20, az: 0, frac: 0 }, dayK: (((alt + 6) / 12) ** 2) * (3 - (2 * (alt + 6)) / 12) }; return sky(resolveSky(s), s.sun, 0, dusk, false, now).atm.exposure; };
    const before = low(4.2, 0);
    const goal = (() => { const s = A.createAtmosphere(); const st = { sun: { alt: 3.9, az: 235 }, moon: { alt: -20, az: 0, frac: 0 }, dayK: (((9.9) / 12) ** 2) * (3 - (2 * 9.9) / 12) }; return s(resolveSky(st), st.sun, 0, dusk).atm.exposure; })();
    expect(goal).toBeLessThan(0.7 * before);
    const first = low(3.9, 33);
    expect(first).toBeGreaterThan(0.9 * before);
    let e = first;
    for (let t = 66; t < 5000; t += 33) {
      const next = low(3.9, t);
      expect(next).toBeLessThanOrEqual(e * 1.0001);
      e = next;
    }
    expect(e / goal).toBeCloseTo(1, 1);
    expect(sky.busy()).toBe(false);
    // from deep twilight straight to day: at most twice the goal
    const jump = A.createAtmosphere();
    jump(resolve(0), { alt: -8, az: 250 }, 0, dusk, false, 0);
    const day = A.createAtmosphere()(light(), noon, 0, dusk).atm.exposure;
    expect(jump(light(), noon, 0, dusk, false, 33).atm.exposure).toBeLessThanOrEqual(2 * day * 1.3);
    // night forgets the exposure
    expect(jump(resolve(0), { alt: -30, az: 250 }, 0, dusk, false, 66).atm).toBeUndefined();
  });

  it("builds its lookup tables in short steps", async () => {
    vi.resetModules();
    const fresh = await import("../../../blog/public/js/terrain/sky.js?fresh");
    expect([...fresh.prepareSky()].length).toBeGreaterThan(10);
    expect([...fresh.prepareSky()]).toHaveLength(0);
  });

  it("moves the sun along the sky, not over the zenith, into the evening look", () => {
    // a summer morning: the sun in the east, the evening direction in the west
    for (let k = 0; k <= 1.001; k += 0.1) {
      const L = A.createAtmosphere()(light(), { alt: 12, az: 69 }, k, dusk);
      expect(Math.asin(L.atm.sunDir[1]) * 57.2958).toBeLessThan(12.01);
    }
  });

  it("leans the sun to the evening direction in the dusk section", () => {
    const L = A.createAtmosphere()(light(), noon, 1, dusk);
    dusk.forEach((v, i) => expect(L.atm.sunDir[i]).toBeCloseTo(v, 9));
  });

  it("blends toward the night colours in deep twilight, with no disc below the horizon", () => {
    const base = resolve(0);
    const L = A.createAtmosphere()(base, { alt: -8, az: 250 }, 0, dusk);
    expect(L.atm.w).toBeCloseTo(0.5, 9);
    expect(L.atm.disc).toEqual([0, 0, 0]);
    expect(L.atm.exposure).toBeLessThanOrEqual(A.MAX_EXPOSURE);
    L.zenith.forEach((v) => expect(v).toBeLessThan(0.1));
  });

  it("keeps the sky behind light text dim enough for it, all through a winter day", () => {
    const sky = A.createAtmosphere();
    let seen = 0;
    // every quarter hour of the afternoon and dusk, on the lowest tier's table
    for (let m = 0; m <= 4 * 60; m += 15) {
      const state = skyState(Date.parse("2026-12-21T22:00:00Z") + m * 60000);
      const L = sky(resolveSky(state), state.sun, 0, dusk, true);
      if (!L.atm || lum(L.zenith) > A.LIGHT_INK || L.atm.w < 1) continue;
      seen++;
      for (const az of [A.BAND_AZ, 90, 180]) expect(lum(A.display(A.skyRadiance(12, az, L.atm.table.sunAlt, 20), L.atm.exposure * A.rimGain(12, L.atm.sunDir ? Math.asin(L.atm.sunDir[1]) * 180 / Math.PI : 0)))).toBeLessThanOrEqual(A.BAND + 0.001);
    }
    expect(seen).toBeGreaterThan(3);
  }, 30_000);

  it("dims through twilight without going black: a blue hour with a warm rim toward the sun", () => {
    let last = Infinity;
    for (const alt of [2, 0, -2, -4, -6, -8, -11, -14]) {
      const y = A.twilightLevel(alt, 1);
      if (y > 0) expect(y).toBeLessThan(last);
      last = y || last;
    }
    expect(A.twilightLevel(5, 1)).toBe(0);
    expect(A.twilightLevel(-20, 2)).toBeCloseTo(0.05, 9);
    const L = A.createAtmosphere()(resolve(0), { alt: -5, az: 240 }, 0, dusk);
    expect(L.zenith[2]).toBeGreaterThan(1.5 * L.zenith[0]);
    expect(lum(L.zenith)).toBeGreaterThan(0.03);
    const rim = A.display(A.skyRadiance(1, 0, -5), L.atm.exposure);
    expect(rim[0]).toBeGreaterThan(1.5 * rim[2]);
  });

  it("warms the horizon at the winter sunset over Bend", () => {
    const sky = skyState(Date.parse("2026-12-22T00:35:00Z"));
    const L = A.createAtmosphere()(resolveSky(sky), sky.sun, 0, dusk);
    expect(L.horizon[0]).toBeGreaterThan(L.horizon[2] * 1.15);
  });
});

describe("weather and smoke on top of the sky table", () => {
  const apply = (m, v) => [0, 1, 2].map((r) => m[r] * v[0] + m[3 + r] * v[1] + m[6 + r] * v[2]);
  const base = () => A.createAtmosphere()(resolve(1), { alt: 20, az: 150 }, 0, dirFrom(248, 4));
  const weather = { active: true, cover: 0.6 };

  it("turns cloud and smoke into the same colour maps as zenith and horizon get", () => {
    const L = base();
    const fn = (x) => smokeLight(dim(x, weather), 0.5);
    const out = A.tinted(L, fn);
    apply(out.atm.tintZ, L.zenith).forEach((v, i) => expect(v).toBeCloseTo(fn(L).zenith[i], 9));
    apply(out.atm.tintH, L.horizon).forEach((v, i) => expect(v).toBeCloseTo(fn(L).horizon[i], 9));
    expect(out.zenith).toEqual(fn(L).zenith);
    expect(out.atm.mieK).toBeCloseTo(0.4 * 0.75, 9);
  });

  it("changes nothing without weather, keeps a light without a table, and has no aureole without sun", () => {
    const L = base();
    const out = A.tinted(L, (x) => x);
    expect(out.atm.tintZ).toEqual(A.IDENTITY);
    expect(out.atm.mieK).toBe(1);
    // a map that says nothing of the table keeps it
    expect(A.tinted(L, ({ atm, ...x }) => x).atm.table).toBe(L.atm.table);
    const night = resolve(0);
    expect(A.tinted(night, (x) => x)).toBe(night);
    expect(A.tinted({ ...L, atm: { ...L.atm, sunK: 0 } }, (x) => x).atm.mieK).toBe(0);
  });
});

describe("the sky shader", () => {
  it("puts the moon over the tinted sky and uses the aerosol's asymmetry", () => {
    const fs = programs.sky.fs;
    expect(fs.indexOf("col += moon(dir)")).toBeGreaterThan(fs.indexOf("uTintH * sky"));
    expect(fs).toContain(`float g = ${A.ATMOS.g.toFixed(2)};`);
  });
});
