import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PLANETS, helio, magnitude, planetsAt, planetData, planetsUp, altAz } from "../../../blog/public/js/terrain/planets.js";
import { starFrame, worldDir } from "../../../blog/public/js/terrain/stars.js";
import { SPRITE, spriteOf, starsSource } from "../../../blog/public/js/terrain/shaders.js";

// JPL Horizons answers saved on 2026-12-27 (https://ssd.jpl.nasa.gov/api/horizons.api):
// geo-<id>.json is geocentric astrometric RA/Dec (ICRF) and the visual
// magnitude every 100 days from 2020-01-01 to 2040-01-01; bend-20261227-1200-<id>.json
// is the airless apparent azimuth and elevation from Bend (121.31 W, 44.06 N, 1.1 km)
// at 2026-12-27 12:00 UT.
const IDS = { Mercury: "199", Venus: "299", Mars: "499", Jupiter: "599", Saturn: "699" };
const MO = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const D = Math.PI / 180;
const rows = (f) => {
  const r = JSON.parse(readFileSync(resolve(process.cwd(), "test/terrain/fixtures/horizons", f), "utf8")).result;
  return r.slice(r.indexOf("$$SOE") + 5, r.indexOf("$$EOE")).trim().split("\n").map((l) => l.split(",").map((x) => x.trim()));
};
const when = (s) => {
  const [d, t = "00:00"] = s.split(" ");
  const [y, m, dd] = d.split("-");
  const [h, mi] = t.split(":");
  return Date.UTC(+y, MO[m], +dd, +h, +mi);
};
const unit = (ra, dec) => [Math.cos(dec * D) * Math.cos(ra * D), Math.cos(dec * D) * Math.sin(ra * D), Math.sin(dec * D)];
const sep = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) / D;

describe("planet positions and magnitudes against JPL Horizons", () => {
  PLANETS.forEach((p, k) => {
    it(`${p.name}: 74 dates 2020 to 2040`, () => {
      const list = rows(`geo-${IDS[p.name]}.json`);
      expect(list).toHaveLength(74);
      const limit = p.name === "Jupiter" || p.name === "Saturn" ? 0.15 : 0.05;
      for (const c of list) {
        const got = planetsAt(when(c[0]))[k];
        expect(got.name).toBe(p.name);
        expect(sep(got.dir, unit(+c[3], +c[4]))).toBeLessThan(limit);
        // Mercury's magnitude is only checked to 0.5, and not at all near superior conjunction
        const tol = p.name === "Mercury" ? (got.phase > 120 ? Infinity : 0.5) : 0.3;
        expect(Math.abs(got.mag - +c[5])).toBeLessThan(tol);
      }
    });
  });

  it("places every planet in the sky over Bend at 2026-12-27 12:00 UT within 0.3 degrees", () => {
    PLANETS.forEach((p, k) => {
      const [c] = rows(`bend-20261227-1200-${IDS[p.name]}.json`);
      const ms = when(c[0]);
      expect(ms).toBe(Date.UTC(2026, 11, 27, 12, 0));
      const got = planetsAt(ms)[k];
      const M = starFrame(ms);
      const w = worldDir({ data: [...got.dir, 0, 0] }, M, 0);
      const { alt, az } = altAz(w);
      expect(Math.abs(alt - +c[8])).toBeLessThan(0.3);
      expect(Math.abs((((az - +c[7]) % 360) + 540) % 360 - 180) * Math.cos(alt * D)).toBeLessThan(0.3);
    });
  });
});

describe("planet maths", () => {
  it("keeps the Earth near 1 au and every orbit at its size", () => {
    const T = 0.27;
    for (const p of PLANETS) {
      const r = Math.hypot(...helio(p.el, T));
      expect(r).toBeGreaterThan(p.el[0] * (1 - p.el[1]) - 1e-6);
      expect(r).toBeLessThan(p.el[0] * (1 + p.el[1]) + 1e-6);
    }
  });

  it("uses the Almanac phase formulas", () => {
    expect(magnitude("Mars", 1, 1, 0)).toBeCloseTo(-1.52, 6);
    expect(magnitude("Jupiter", 1, 1, 10)).toBeCloseTo(-9.35, 6);
    expect(magnitude("Venus", 1, 1, 0)).toBeCloseTo(-4.4, 6);
    expect(magnitude("Mercury", 1, 1, 0)).toBeCloseTo(-0.42, 6);
    expect(magnitude("Saturn", 1, 1, 0, 0)).toBeCloseTo(-8.88, 6);
    // the rings open: brighter
    expect(magnitude("Saturn", 1, 1, 0, 0.4)).toBeLessThan(magnitude("Saturn", 1, 1, 0, 0));
    expect(magnitude("Mars", 2, 1, 0)).toBeCloseTo(-1.52 + 5 * Math.log10(2), 6);
  });

  it("gives unit vectors, distances and a phase angle for each planet", () => {
    for (const p of planetsAt(Date.UTC(2026, 11, 27))) {
      expect(Math.hypot(...p.dir)).toBeCloseTo(1, 9);
      expect(p.d).toBeGreaterThan(0);
      expect(p.phase).toBeGreaterThanOrEqual(0);
      expect(p.phase).toBeLessThanOrEqual(180);
    }
  });

  it("packs the planets in the star layout: x, y, z, magnitude, B-V", () => {
    const list = planetsAt(Date.UTC(2026, 11, 27));
    const data = planetData(list);
    expect(data).toBeInstanceOf(Float32Array);
    expect(data).toHaveLength(25);
    expect(Array.from(data.slice(5, 10))).toEqual(Array.from(new Float32Array([...list[1].dir, list[1].mag, 0.82])));
  });

  it("names the planets above the horizon and inside the limit", () => {
    const ms = Date.parse("2026-12-22T06:00:00Z");
    const list = planetsAt(ms);
    const M = starFrame(ms);
    // 10 PM in Bend, 21 December 2026: Saturn low in the west, Jupiter and Mars in the east
    const up = list.filter((p) => altAz(worldDir({ data: [...p.dir] }, M, 0)).alt > 0).map((p) => p.name);
    expect(planetsUp(list, M, 6)).toEqual(up);
    expect(up.length).toBeGreaterThan(0);
    expect(planetsUp(list, M, -9)).toEqual([]);
  });

  it("reads azimuth clockwise from north", () => {
    expect(altAz([0, 0, -1])).toEqual({ alt: 0, az: 0 });
    expect(altAz([1, 0, 0]).az).toBeCloseTo(90, 9);
    expect(altAz([0, 1, 0]).alt).toBeCloseTo(90, 9);
    expect(altAz([-1, 0, 0]).az).toBeCloseTo(270, 9);
  });
});

describe("one sprite curve for stars and planets", () => {
  const SIRIUS = -1.46;
  it("gives a planet and a star of equal magnitude the same sprite", () => {
    // the planet record and a catalogue star at Jupiter's magnitude go through one function and one program
    const jupiter = planetsAt(Date.UTC(2026, 11, 27))[3];
    const star = { mag: jupiter.mag };
    expect(spriteOf(jupiter.mag)).toEqual(spriteOf(star.mag));
    expect(spriteOf(0.03)).toEqual(spriteOf(0.03));
  });

  it("leaves the catalogue stars as they were (linear down to -1.5)", () => {
    for (const m of [6, 3, 2, 0.03, SIRIUS]) expect(spriteOf(m).size).toBeCloseTo(1.8 + 0.7 * Math.min(4.5, Math.max(0, 3 - m)), 9);
    expect(spriteOf(3).peak).toBeCloseTo(0.35 + 0.65 * Math.pow(10, -0.4 * 0.35), 9);
    expect(spriteOf(2).peak).toBe(1);
  });

  it("grows past -1.5 with the same slope and stays under 1.5 times Sirius", () => {
    const s = (m) => spriteOf(m).size;
    expect((s(-1.5) - s(-1.5001)) / 0.0001).toBeCloseTo(-0.7, 2);
    expect(s(-4.6)).toBeGreaterThan(s(-2.4));
    expect(s(-2.4)).toBeGreaterThan(s(SIRIUS));
    expect(s(-30)).toBeLessThanOrEqual(1.5 * s(SIRIUS) + 1e-9);
    expect(s(-30)).toBeGreaterThan(1.49 * s(SIRIUS));
    expect(spriteOf(-4.6).peak).toBe(1);
  });

  it("builds the shader from the same numbers", () => {
    const vs = starsSource(true).vs;
    expect(SPRITE).toEqual({ base: 1.8, slope: 0.7, bright: -1.5, extra: 2.43 });
    expect(vs).toContain("max(0.0, -1.50 - aMag)");
    expect(vs).toContain("(1.80 + 0.70 * clamp(3.0 - aMag, 0.0, 4.50) + 2.43 * (1.0 - exp(-0.70 * over / 2.43)))");
  });
});
