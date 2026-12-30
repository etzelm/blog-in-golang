import { describe, it, expect } from "vitest";
import { bin } from "./data.js";
import { decodeStars, precession, starFrame, worldDir, skyLimits, visibleCount } from "../../../blog/public/js/terrain/stars.js";
import { nelm, NATURAL_SQM } from "../../../blog/public/js/terrain/lights.js";
import { BEND, gmst, horizontal, toward, julian } from "../../../blog/public/js/terrain/astro.js";
import { perspective, lookAt, multiply, project } from "../../../blog/public/js/terrain/mat.js";
import usno from "./fixtures/usno-celnav.json";

const utc = (s) => Date.parse(s + "Z");
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const buf = bin("stars.bin");
const stars = decodeStars(buf);

// J2000 positions (degrees) of the bright stars the USNO table names (SIMBAD)
const J2000 = {
  Sirius: [101.2872, -16.7161], Rigel: [78.6345, -8.2016], Betelgeuse: [88.7929, 7.4071], Aldebaran: [68.9802, 16.5093],
  Capella: [79.1723, 45.998], Alnilam: [84.0534, -1.2019], Procyon: [114.8255, 5.225], Pollux: [116.3289, 28.0262],
  Polaris: [37.9546, 89.2641], Vega: [279.2347, 38.7837], Deneb: [310.358, 45.2803], Arcturus: [213.9153, 19.1824],
  Regulus: [152.093, 11.9672], Spica: [201.2983, -11.1613], Dubhe: [165.932, 61.751], Alioth: [193.5073, 55.9598],
  Alkaid: [206.8852, 49.3133], Bellatrix: [81.2828, 6.3497],
};
const vec = (ra, dec) => [Math.cos(dec * RAD) * Math.cos(ra * RAD), Math.cos(dec * RAD) * Math.sin(ra * RAD), Math.sin(dec * RAD)];
const angleDeg = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * DEG;

// the catalogue star nearest to a published position
function find(name) {
  const [ra, dec] = J2000[name];
  const v = vec(ra, dec);
  let best = -1;
  let bd = 1e9;
  for (let i = 0; i < stars.n; i++) {
    const d = angleDeg(v, [stars.data[5 * i], stars.data[5 * i + 1], stars.data[5 * i + 2]]);
    if (d < bd) { bd = d; best = i; }
  }
  expect(bd).toBeLessThan(0.02);
  return best;
}

// altitude and azimuth (degrees, from north clockwise) of star i at a moment
function altAz(i, ms) {
  const [x, y, z] = worldDir(stars, starFrame(ms), i);
  return { alt: Math.asin(y) * DEG, az: (Math.atan2(x, -z) * DEG + 360) % 360 };
}
const azDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

describe("the catalogue file", () => {
  it("holds the bright stars, brightest first", () => {
    expect(stars.cut).toBe(5.8);
    expect(stars.n).toBe(4103);
    expect(stars.data).toHaveLength(5 * stars.n);
    // Sirius, V -1.46
    expect(stars.data[3]).toBeCloseTo(-1.46, 1);
    for (let i = 1; i < stars.n; i++) expect(stars.data[5 * i + 3]).toBeGreaterThanOrEqual(stars.data[5 * i - 2] - 1e-6);
    expect(stars.data[5 * (stars.n - 1) + 3]).toBeLessThanOrEqual(5.8 + 0.02);
    // unit vectors
    for (let i = 0; i < stars.n; i += 97) expect(Math.hypot(stars.data[5 * i], stars.data[5 * i + 1], stars.data[5 * i + 2])).toBeCloseTo(1, 5);
  });

  it("is about 24 kB", () => {
    expect(buf.byteLength).toBeLessThan(25000);
  });

  it("rejects files that are not star files", () => {
    expect(() => decodeStars(new ArrayBuffer(4))).toThrow("not a star file");
    expect(() => decodeStars(new Uint8Array([88, 88, 88, 88, 0, 0, 0, 0]).buffer)).toThrow("not a star file");
    expect(() => decodeStars(new Uint8Array([83, 84, 82, 49, 1, 0, 58, 0]).buffer)).toThrow("wrong length");
  });
});

describe("precession", () => {
  it("is the identity at J2000", () => {
    const P = precession(Date.UTC(2000, 0, 1, 12));
    [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((x, i) => expect(P[i]).toBeCloseTo(x, 9));
  });

  // Meeus, Astronomical Algorithms ex. 21.b: theta Persei, J2000 place with its
  // proper motion applied (2h44m12.975s +49d13m39.90s), carried to 2028 Nov 13.19 TD
  // gives 2h46m11.331s +49d20m54.54s
  it("matches the worked example in Astronomical Algorithms", () => {
    const ms = (2462088.69 - 2440587.5) * 86400000;
    expect(julian(ms)).toBeCloseTo(2462088.69, 6);
    const v = vec(41.054063, 49.22775);
    const P = precession(ms);
    const w = [0, 1, 2].map((r) => P[3 * r] * v[0] + P[3 * r + 1] * v[1] + P[3 * r + 2] * v[2]);
    expect((Math.atan2(w[1], w[0]) * DEG + 360) % 360).toBeCloseTo(41.547214, 3);
    expect(Math.asin(w[2]) * DEG).toBeCloseTo(49.348483, 3);
  });
});

describe("the frame", () => {
  it("is a proper rotation (right handed, lengths kept)", () => {
    const M = starFrame(utc("2026-12-28T05:00:00"));
    const col = (c) => [M[3 * c], M[3 * c + 1], M[3 * c + 2]];
    const [a, b, c] = [col(0), col(1), col(2)];
    [a, b, c].forEach((v) => expect(Math.hypot(...v)).toBeCloseTo(1, 6));
    const cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    cross.forEach((x, i) => expect(x).toBeCloseTo(c[i], 6));
  });

  it("puts the celestial pole at the latitude, due north", () => {
    const M = starFrame(utc("2026-06-01T03:00:00"));
    const [x, y, z] = [M[6], M[7], M[8]];
    expect(Math.asin(y) * DEG).toBeCloseTo(BEND.lat, 0);
    expect(Math.abs(x)).toBeLessThan(0.02);
    expect(z).toBeLessThan(0);
  });
});

describe("known answers from the US Naval Observatory", () => {
  for (const req of usno.requests) {
    it(`places the bright stars at ${req.utc} within 0.05 degrees (the asked tolerance was 0.5)`, () => {
      const ms = Date.parse(req.utc);
      const names = Object.keys(req.objects).filter((n) => J2000[n[0] + n.slice(1).toLowerCase()]);
      expect(names.length).toBeGreaterThanOrEqual(8);
      let worst = 0;
      for (const n of names) {
        const key = n[0] + n.slice(1).toLowerCase();
        const got = altAz(find(key), ms);
        const want = req.objects[n];
        worst = Math.max(worst, Math.abs(got.alt - want.hc));
        expect(Math.abs(got.alt - want.hc), `${key} altitude`).toBeLessThan(0.05);
        // azimuth error grows near the pole: scale by cos(altitude)
        expect(azDiff(got.az, want.zn) * Math.cos(want.hc * RAD), `${key} azimuth`).toBeLessThan(0.05);
      }
      expect(worst).toBeLessThan(0.05);
    });
  }

  it("agrees with the per star trigonometry in astro.js on which stars are up", () => {
    for (const iso of ["2026-12-28T05:00:00", "2026-12-28T11:00:00", "2026-06-21T07:00:00", "2026-12-27T21:30:00"]) {
      const ms = utc(iso);
      const P = precession(ms);
      let up = 0;
      for (let i = 0; i < stars.n; i++) {
        const v = [stars.data[5 * i], stars.data[5 * i + 1], stars.data[5 * i + 2]];
        const w = [0, 1, 2].map((r) => P[3 * r] * v[0] + P[3 * r + 1] * v[1] + P[3 * r + 2] * v[2]);
        const ra = Math.atan2(w[1], w[0]) * DEG;
        const dec = Math.asin(w[2]) * DEG;
        const ha = gmst(ms) + BEND.lon - ra;
        if (horizontal(dec, ha, BEND.lat).alt > 0) up++;
      }
      expect(visibleCount(stars, starFrame(ms), 99)).toBe(up);
      // about half the sky is up, never all of it
      expect(up).toBeGreaterThan(1500);
      expect(up).toBeLessThan(2600);
    }
  });
});

describe("Polaris", () => {
  it("stays within a degree of the latitude, near north, at any time", () => {
    const i = find("Polaris");
    for (let k = 0; k < 40; k++) {
      const ms = utc("2026-01-01T00:00:00") + k * 9.37 * 3600000;
      const { alt, az } = altAz(i, ms);
      expect(Math.abs(alt - BEND.lat)).toBeLessThan(1);
      expect(azDiff(az, 0)).toBeLessThan(2);
    }
  });
});

describe("stars below the horizon", () => {
  it("are not counted", () => {
    const ms = utc("2026-12-28T05:00:00");
    const M = starFrame(ms);
    // Sirius is up at 05:00 UT (13 degrees) and far below the horizon at noon in Bend
    const sirius = find("Sirius");
    expect(altAz(sirius, ms).alt).toBeGreaterThan(10);
    expect(altAz(sirius, utc("2026-12-28T20:00:00")).alt).toBeLessThan(-30);
    expect(worldDir(stars, starFrame(utc("2026-12-28T20:00:00")), sirius)[1]).toBeLessThan(0);
    const all = visibleCount(stars, M, 99);
    let below = 0;
    for (let i = 0; i < stars.n; i++) if (worldDir(stars, M, i)[1] <= 0) below++;
    expect(all + below).toBe(stars.n);
    expect(below).toBeGreaterThan(1000);
  });

  it("are counted only down to the magnitude limit", () => {
    const M = starFrame(utc("2026-12-28T05:00:00"));
    const bright = visibleCount(stars, M, 1.5);
    expect(bright).toBeGreaterThan(5);
    expect(bright).toBeLessThan(25);
    expect(visibleCount(stars, M, -9)).toBe(0);
    expect(visibleCount(stars, M, 3)).toBeGreaterThan(bright);
  });
});

// three stars in the sky as a camera sees them: the sign of the cross product
// of the screen vectors (y up) says which way round the triangle runs, and a
// mirrored sky flips it. The reference uses only the USNO altitude and azimuth.
describe("handedness", () => {
  const trio = ["Betelgeuse", "Bellatrix", "Rigel"];
  const cross = (p) => (p[1].x - p[0].x) * (p[2].y - p[1].y) - (p[1].y - p[0].y) * (p[2].x - p[1].x);

  function ours(ms, facing) {
    const mvp = multiply(perspective((70 * RAD), 1.6, 0.05, 220), lookAt([0, 0, 0], toward({ alt: 15, az: facing })));
    return trio.map((n) => {
      const d = worldDir(stars, starFrame(ms), find(n)).map((x) => x * 100);
      const p = project(mvp, d, 1600, 1000);
      expect(p, `${n} is in front of the camera`).not.toBeNull();
      expect(p.x).toBeGreaterThan(0);
      expect(p.x).toBeLessThan(1600);
      return { x: p.x, y: -p.y };
    });
  }
  const reference = (req, facing) => trio.map((n) => {
    const o = req.objects[n.toUpperCase()] || req.objects[n];
    return { x: ((o.zn - facing + 540) % 360) - 180, y: o.hc };
  });

  it("keeps Orion the right way round for a camera facing south and one facing west", () => {
    const [evening, late] = usno.requests;
    for (const [req, facing] of [[evening, 180], [late, 270]]) {
      const want = cross(reference(req, facing));
      const got = cross(ours(Date.parse(req.utc), facing));
      expect(Math.abs(want)).toBeGreaterThan(1);
      expect(Math.sign(got)).toBe(Math.sign(want));
    }
    // facing south, Betelgeuse is upper left and Rigel lower right: clockwise
    expect(cross(reference(evening, 180))).toBeLessThan(0);
  });

  it("would catch a mirrored sky", () => {
    const [evening] = usno.requests;
    const flipped = ours(Date.parse(evening.utc), 180).map((p) => ({ x: -p.x, y: p.y }));
    expect(cross(flipped)).toBeGreaterThan(0);
  });
});

describe("limits of the sky", () => {
  it("ends the night at the naked-eye limit of a natural sky (lights.js nelm)", () => {
    expect(skyLimits({ sun: { alt: -40 }, moon: { alt: -20, frac: 0 } }).lim).toBeCloseTo(nelm(NATURAL_SQM), 1);
  });

  const sky = (sunAlt, moonAlt = -20, frac = 0) => ({ sun: { alt: sunAlt }, moon: { alt: moonAlt, frac } });
  it("shows nothing in daylight and builds up through twilight", () => {
    expect(skyLimits(sky(30)).lim).toBe(-9);
    expect(skyLimits(sky(-0.5)).lim).toBe(-9);
    const civil = skyLimits(sky(-6)).lim;
    const nautical = skyLimits(sky(-12)).lim;
    const astro = skyLimits(sky(-18)).lim;
    expect(civil).toBeGreaterThan(0.5);
    expect(civil).toBeLessThan(2.5);
    expect(nautical).toBeGreaterThan(civil + 1.5);
    expect(astro).toBeCloseTo(6.6, 6);
    expect(skyLimits(sky(-50)).lim).toBeCloseTo(6.6, 6);
    expect(skyLimits(sky(-6)).dim).toBe(1);
  });

  it("dims the stars a little near a bright moon", () => {
    const dark = skyLimits(sky(-40, 50, 0));
    const full = skyLimits(sky(-40, 50, 1));
    const set = skyLimits(sky(-40, -5, 1));
    expect(dark.lim).toBeCloseTo(6.6, 6);
    expect(full.lim).toBeCloseTo(5.6, 1);
    expect(full.dim).toBeCloseTo(0.65, 2);
    expect(set).toEqual({ lim: dark.lim, dim: 1 });
    expect(skyLimits(sky(-40, 3, 1)).lim).toBeGreaterThan(full.lim);
  });
});
