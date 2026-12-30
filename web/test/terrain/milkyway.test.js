import { describe, expect, it } from "vitest";
import { decodeMilkyWay, galacticFrame, mapPlace, mwStrength, moonSky, milkyWaySource, EQ_TO_GAL, MW_PEAK, FULL_MOON_SKY } from "../../../blog/public/js/terrain/milkyway.js";
import { TOWN_GLSL } from "../../../blog/public/js/terrain/lights.js";
import { starFrame } from "../../../blog/public/js/terrain/stars.js";
import { BEND, gmst, toward } from "../../../blog/public/js/terrain/astro.js";
import { FormatError } from "../../../blog/public/js/terrain/format.js";
import { bin } from "./data.js";

const RAD = Math.PI / 180;
const eq = (ra, dec) => [Math.cos(dec * RAD) * Math.cos(ra * RAD), Math.cos(dec * RAD) * Math.sin(ra * RAD), Math.sin(dec * RAD)];
const gal = (v) => {
  const g = EQ_TO_GAL.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
  return { l: (Math.atan2(g[1], g[0]) / RAD + 360) % 360, b: Math.asin(g[2]) / RAD };
};

describe("galactic coordinates", () => {
  // the IAU 1958 system in J2000 (Hipparcos catalogue; SIMBAD): the centre at
  // RA 266.405 Dec -28.936, the north pole at 192.859 27.128, and the north
  // celestial pole at l = 122.932, b = 27.128
  it("matches known answers", () => {
    const c = gal(eq(266.40499, -28.93617));
    expect(Math.min(c.l, 360 - c.l)).toBeLessThan(0.001);
    expect(Math.abs(c.b)).toBeLessThan(0.001);
    expect(gal(eq(192.85948, 27.12825)).b).toBeCloseTo(90, 2);
    const p = gal([0, 0, 1]);
    expect(p.l).toBeCloseTo(122.932, 2);
    expect(p.b).toBeCloseTo(27.128, 2);
    // Vega, SIMBAD: l 67.448, b 19.237
    const v = gal(eq(279.23473, 38.78369));
    expect(v.l).toBeCloseTo(67.448, 2);
    expect(v.b).toBeCloseTo(19.237, 2);
  });

  it("puts the galactic centre due south, 17 degrees up, when it crosses Bend's meridian", () => {
    // altitude on the meridian = 90 - latitude + declination = 17.0 degrees
    let ms = Date.parse("2026-07-01T00:00:00Z");
    const ha = (t) => ((((gmst(t) + BEND.lon - 266.405 - 0.34) % 360) + 540) % 360) - 180;
    for (let i = 0; i < 20; i++) ms -= (ha(ms) / 360.9856) * 86400000;
    const G = galacticFrame(starFrame(ms));
    const at = mapPlace(G, toward({ az: 180, alt: 17.1 }));
    expect(Math.abs(at.b)).toBeLessThan(0.5);
    expect(Math.min(at.l, 360 - at.l)).toBeLessThan(0.5);
    expect(at.u).toBeCloseTo(0.5, 2);
    expect(at.v).toBeCloseTo(0.5, 2);
  });
});

describe("the map (milkyway.bin)", () => {
  const map = decodeMilkyWay(bin("milkyway.bin"));
  const value = (l, b) => {
    const x = Math.floor(((((180 - l) % 360) + 360) % 360) * (map.w / 360));
    const y = Math.floor((90 - b) * (map.h / 180));
    return map.data[y * map.w + x];
  };

  it("is small, and bright along the plane where the Galaxy is", () => {
    expect([map.w, map.h]).toEqual([720, 360]);
    expect(value(1, -3.5)).toBeGreaterThan(200);
    expect(value(125, 0)).toBeGreaterThan(30);
    expect(value(125, 0)).toBeLessThan(value(75, 1) + 40);
    expect(value(90, 60)).toBeLessThan(5);
    expect(value(200, -60)).toBeLessThan(5);
  });

  it("has the Magellanic Clouds at their catalogue places, so the map is not turned", () => {
    // LMC l 280.47 b -32.89, SMC l 302.81 b -44.33 (SIMBAD)
    for (const [l, b] of [[280.47, -32.89], [302.81, -44.33]]) {
      expect(value(l, b)).toBeGreaterThan(value(l + 5, b) + 5);
      expect(value(l, b)).toBeGreaterThan(value(l - 5, b) + 5);
    }
  });

  it("adds each cell's step to the mean of the cells left and above", () => {
    const b = new Uint8Array(8 + 6);
    b.set([0x4d, 0x57, 0x59, 0x32, 3, 0, 2, 0, 100, 20, 250, 7, 0, 1]);
    // 100; 50+20; 35+250 past 255; then 50+7, (57+70)/2, (63+29)/2+1
    expect([...decodeMilkyWay(b.buffer).data]).toEqual([100, 70, 29, 57, 63, 47]);
  });

  it("rejects anything that is not a whole MWY2 file", () => {
    const head = (w, h, extra = 0, magic = 0x4d575932) => {
      const v = new DataView(new ArrayBuffer(8 + w * h + extra));
      v.setUint32(0, magic, false);
      v.setUint16(4, w, true);
      v.setUint16(6, h, true);
      return v.buffer;
    };
    expect(decodeMilkyWay(head(4, 2)).data).toHaveLength(8);
    for (const bad of [new ArrayBuffer(3), head(4, 2, 0, 1), head(4, 2, 1), head(0, 2), head(4, 0), head(5000, 1), head(1, 3000)]) {
      expect(() => decodeMilkyWay(bad)).toThrow(FormatError);
    }
  });
});

describe("how strong the Milky Way is", () => {
  const sky = (sunAlt, moonAlt = -30, frac = 0) => ({ sun: { alt: sunAlt }, moon: { alt: moonAlt, frac } });

  it("waits for a dark sky: nothing at -12 degrees, full from -18", () => {
    expect(mwStrength(sky(10), 0, 0)).toBe(0);
    expect(mwStrength(sky(-12), 0, 0)).toBe(0);
    expect(mwStrength(sky(-15), 0, 0)).toBeCloseTo(MW_PEAK / 2, 6);
    expect(mwStrength(sky(-18), 0, 0)).toBeCloseTo(MW_PEAK, 6);
  });

  it("is lost in moonlight, more the fuller and higher the Moon", () => {
    const full = { alt: 40, frac: 1 };
    expect(moonSky(full)).toBeCloseTo(FULL_MOON_SKY, 6);
    // first quarter is about 2.4 magnitudes fainter than full (Allen)
    expect(moonSky({ alt: 40, frac: 0.5 })).toBeCloseTo(FULL_MOON_SKY * 10 ** (-0.4 * 2.6), 1);
    expect(moonSky({ alt: -5, frac: 1 })).toBe(0);
    expect(mwStrength(sky(-30, 40, 1), 0, 0)).toBeLessThan(MW_PEAK / 30);
    expect(mwStrength(sky(-30, 40, 0.5), 0, 0)).toBeLessThan(MW_PEAK / 3);
    expect(mwStrength(sky(-30, 40, 0.1), 0, 0)).toBeGreaterThan(MW_PEAK / 2);
  });

  it("is hidden by cloud, weakened by smoke", () => {
    expect(mwStrength(sky(-30), 1, 0)).toBe(0);
    expect(mwStrength(sky(-30), 0.5, 0)).toBeCloseTo(MW_PEAK / 2, 6);
    expect(mwStrength(sky(-30), undefined, 1)).toBeCloseTo(MW_PEAK * 0.2, 6);
  });

  it("stands out less where the towns light the sky, by direction", () => {
    const { fs } = milkyWaySource(true);
    expect(fs).toContain(TOWN_GLSL);
    expect(fs).toContain("v /= 1.0 + townI(dir);");
  });

  it("has a shader of its own", () => {
    const s = milkyWaySource(true);
    expect(s.vs).toContain("#version 300 es");
    expect(s.fs).toContain("uniform mat3 uGal");
    expect(s.fs).toContain("reddening(x)");
  });
});
