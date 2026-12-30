import { describe, it, expect } from "vitest";
import { BEND, julian, horizontal, sunEquator, sunPosition, sunTimes, gmst, moonEquator, moonPosition, toward, skyState } from "../../../blog/public/js/terrain/astro.js";

// Known answers from the US Naval Observatory Astronomical Applications API
// (aa.usno.navy.mil, fetched 2026-12-26) for Bend, 44.0582 N 121.3153 W:
// rstt/oneday (times in UTC-8, rounded to the minute), celnav (computed
// altitude Hc and azimuth Zn), moon/phases (UTC).
const utc = (s) => Date.parse(s + "Z");
const pst = (date, hm) => utc(`${date}T${hm}:00`) + 8 * 3600000;
const day0 = (date) => utc(`${date}T00:00:00`);
const min = (a, b) => Math.abs(a - b) / 60000;

const RISE_SET = [
  ["2026-03-20", "06:08", "12:13", "18:18"],
  ["2026-06-21", "04:22", "12:07", "19:52"],
  ["2026-09-22", "05:53", "11:58", "18:02"],
  ["2026-12-21", "07:37", "12:03", "16:30"],
  ["2026-12-26", "07:39", "12:06", "16:33"],
];

const SUN_ALTAZ = [
  ["2026-03-20T15:00:00", 8.478136, 98.287569],
  ["2026-06-21T20:00:00", 69.326754, 175.349096],
  ["2026-12-21T20:00:00", 22.499645, 179.133171],
  ["2026-12-26T22:14:00", 16.506153, 210.493819],
];

const MOON_ALTAZ = [
  ["2026-03-20T15:00:00", 3.660618, 77.799614],
  ["2026-06-21T20:00:00", -1.298729, 91.488475],
  ["2026-12-27T06:00:00", 18.614651, 87.139705],
];

const azDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

describe("astro: sun", () => {
  it("matches USNO sunrise, solar noon and sunset within two minutes (equinoxes, solstices, today)", () => {
    for (const [date, rise, noon, set] of RISE_SET) {
      const t = sunTimes(day0(date), BEND.lat, BEND.lon);
      expect(min(t.rise, pst(date, rise)), `${date} rise`).toBeLessThanOrEqual(2);
      expect(min(t.noon, pst(date, noon)), `${date} noon`).toBeLessThanOrEqual(2);
      expect(min(t.set, pst(date, set)), `${date} set`).toBeLessThanOrEqual(2);
    }
  });

  it("matches USNO sun altitude and azimuth within 0.2 degrees", () => {
    for (const [at, alt, az] of SUN_ALTAZ) {
      const s = sunPosition(utc(at), BEND.lat, BEND.lon);
      expect(Math.abs(s.alt - alt), `${at} alt`).toBeLessThan(0.2);
      expect(azDiff(s.az, az), `${at} az`).toBeLessThan(0.2);
    }
  });

  it("puts the declination at the solstice and equinox values", () => {
    expect(sunEquator(utc("2026-06-21T08:24:00")).dec).toBeCloseTo(23.44, 1);
    expect(sunEquator(utc("2026-12-21T20:50:00")).dec).toBeCloseTo(-23.44, 1);
    expect(Math.abs(sunEquator(utc("2026-03-20T14:46:00")).dec)).toBeLessThan(0.02);
  });

  it("returns no sunrise or sunset in polar day or night", () => {
    expect(sunTimes(day0("2026-06-21"), 80, 0)).toMatchObject({ rise: null, set: null });
    expect(sunTimes(day0("2026-12-21"), 80, 0).rise).toBeNull();
    expect(sunTimes(day0("2026-06-21"), 80, 0).noon).toBeGreaterThan(day0("2026-06-21"));
  });
});

describe("astro: moon", () => {
  it("matches USNO moon altitude and azimuth within a degree", () => {
    for (const [at, alt, az] of MOON_ALTAZ) {
      const m = moonPosition(utc(at), BEND.lat, BEND.lon);
      expect(Math.abs(m.alt - alt), `${at} alt`).toBeLessThan(1);
      expect(azDiff(m.az, az), `${at} az`).toBeLessThan(1);
    }
  });

  it("matches the USNO phase times: new, first quarter, full, last quarter", () => {
    const at = (s) => moonPosition(utc(s), BEND.lat, BEND.lon);
    expect(at("2026-12-09T00:52:00").frac).toBeLessThan(0.01);
    expect(at("2026-12-17T05:42:00")).toMatchObject({ waxing: true });
    expect(Math.abs(at("2026-12-17T05:42:00").frac - 0.5)).toBeLessThan(0.03);
    expect(at("2026-12-24T01:28:00").frac).toBeGreaterThan(0.99);
    expect(at("2026-12-30T18:59:00")).toMatchObject({ waxing: false });
    expect(Math.abs(at("2026-12-30T18:59:00").frac - 0.5)).toBeLessThan(0.03);
  });

  it("keeps right ascension and declination in range", () => {
    const m = moonEquator(utc("2026-12-26T00:00:00"));
    expect(m.ra).toBeGreaterThanOrEqual(0);
    expect(m.ra).toBeLessThan(360);
    expect(Math.abs(m.dec)).toBeLessThan(29);
  });
});

describe("astro: helpers", () => {
  it("converts to Julian days and sidereal time", () => {
    expect(julian(utc("2000-01-01T12:00:00"))).toBe(2451545);
    // Meeus example 12.a: 1987 April 10, 0h UT, GMST 13h10m46.3668s
    expect(gmst(utc("1987-04-10T00:00:00"))).toBeCloseTo((13 + 10 / 60 + 46.3668 / 3600) * 15, 3);
  });

  it("gives horizontal coordinates for simple cases", () => {
    expect(horizontal(90, 0, 90).alt).toBeCloseTo(90);
    const s = horizontal(0, 0, 0);
    expect(s.alt).toBeCloseTo(90);
    expect(horizontal(0, 90, 0)).toMatchObject({ az: expect.closeTo(270, 6) });
    expect(horizontal(0, 90, 0).alt).toBeCloseTo(0);
  });

  it("points a unit vector at a body in render space", () => {
    const v = toward({ alt: 0, az: 90 });
    expect(v.map((x) => Math.round(x * 1e9) / 1e9)).toEqual([1, 0, -0]);
    expect(toward({ alt: 90, az: 0 })[1]).toBeCloseTo(1);
    expect(toward({ alt: 0, az: 180 })[2]).toBeCloseTo(1);
  });

  it("names the light state from the sun's altitude", () => {
    const at = (s) => skyState(utc(s));
    expect(at("2026-12-26T20:00:00")).toMatchObject({ state: "day", dayK: 1 });
    expect(at("2026-12-27T08:00:00")).toMatchObject({ state: "night", dayK: 0 });
    // sunset 2026-12-26 16:33 PST = 00:33 UTC; ten minutes before is golden hour, ten after is twilight
    expect(at("2026-12-27T00:23:00").state).toBe("golden");
    const tw = at("2026-12-27T00:43:00");
    expect(tw.state).toBe("twilight");
    expect(tw.dayK).toBeGreaterThan(0);
    expect(tw.dayK).toBeLessThan(0.5);
    // the other side of the world: local solar time near midnight
    expect(skyState(utc("2026-12-26T20:00:00"), { lat: 44.0582, lon: 58.68 }).state).toBe("night");
    expect(at("2026-12-27T06:00:00").moon.alt).toBeGreaterThan(15);
  });
});
