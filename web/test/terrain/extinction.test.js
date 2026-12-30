import { describe, expect, it } from "vitest";
import { airmass, coefficient, extraMag, EXTINCTION_GLSL, K_EYE, K_RGB } from "../../../blog/public/js/terrain/extinction.js";
import { decodeStars, visibleCount } from "../../../blog/public/js/terrain/stars.js";
import { planetsUp } from "../../../blog/public/js/terrain/planets.js";
import { starsSource } from "../../../blog/public/js/terrain/shaders.js";

const sinOf = (deg) => Math.sin((deg * Math.PI) / 180);
// a world frame that leaves J2000 axes as they are: the altitude is asin(y)
const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const at = (alt) => [Math.cos((alt * Math.PI) / 180), sinOf(alt), 0];

describe("airmass (Kasten and Young 1989)", () => {
  // the values of their formula as tabulated: 1 at the zenith, about 2 at 30
  // degrees, 5.59 at 10, 10.3 at 5 and 37.9 at the horizon
  it("matches known answers", () => {
    expect(airmass(90)).toBeCloseTo(0.9997, 4);
    expect(airmass(30)).toBeCloseTo(1.9943, 3);
    expect(airmass(10)).toBeCloseTo(5.586, 2);
    expect(airmass(5)).toBeCloseTo(10.31, 1);
    expect(airmass(0)).toBeCloseTo(37.92, 1);
    expect(airmass(-20)).toBe(airmass(0));
  });
});

describe("extinction over Bend (Green 1992)", () => {
  it("is 0.20 magnitudes an airmass to the eye, more in blue than in red", () => {
    expect(K_EYE).toBeCloseTo(0.2, 3);
    // the paper's own terms at sea level: 0.145 + 0.120 + 0.016
    expect(coefficient(510, 0)).toBeCloseTo(0.2811, 4);
    expect(K_RGB[0]).toBeCloseTo(0.123, 2);
    expect(K_RGB[1]).toBeCloseTo(0.162, 2);
    expect(K_RGB[2]).toBeCloseTo(0.292, 2);
  });

  it("costs nothing at the zenith, about a magnitude at 10 degrees and 7 at the horizon", () => {
    expect(extraMag(1)).toBeCloseTo(0, 3);
    expect(extraMag(sinOf(10))).toBeCloseTo(0.92, 2);
    expect(extraMag(0)).toBeCloseTo(7.39, 1);
    expect(extraMag(1.0000001)).toBeCloseTo(0, 3);
    expect(extraMag(-1.0000001)).toBe(extraMag(0));
  });

  it("takes faint stars and planets away near the horizon, not high up", () => {
    const stars = decodeStars(starFile([[30, 4.5], [5, 4.5], [5, 1]]));
    expect(visibleCount(stars, I, 5)).toBe(2);
    const list = [
      { name: "high", mag: 4.5, dir: at(60) },
      { name: "low", mag: 4.5, dir: at(5) },
      { name: "bright low", mag: -2, dir: at(5) },
      { name: "set", mag: -4, dir: at(-5) },
    ];
    expect(planetsUp(list, I, 5)).toEqual(["high", "bright low"]);
  });

  it("is in the star shader with the same numbers", () => {
    const vs = starsSource(true).vs;
    expect(vs).toContain(EXTINCTION_GLSL);
    expect(vs).toContain("float mag = aMag + " + K_EYE.toFixed(5) + " * x;");
    expect(vs).toContain("vCol = mix(vec3(1.0), tint, 0.6) * reddening(x);");
    expect(EXTINCTION_GLSL).toContain("0.50572");
  });
});

// an STR1 file of stars at (altitude as declination, magnitude), brightest first
function starFile(list) {
  const sorted = [...list].sort((a, b) => a[1] - b[1]);
  const v = new DataView(new ArrayBuffer(8 + 6 * sorted.length));
  v.setUint32(0, 0x53545231, false);
  v.setUint16(4, sorted.length, true);
  sorted.forEach(([alt, mag], i) => {
    const o = 8 + 6 * i;
    // right ascension 90 degrees: y = cos(dec), so dec = 90 - altitude
    v.setUint16(o, 16384, true);
    v.setUint16(o + 2, Math.round(((90 - alt + 90) / 180) * 65535), true);
    v.setUint8(o + 4, Math.round((mag + 2) * 25));
  });
  return v.buffer;
}
