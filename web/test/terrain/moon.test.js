import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BEND, MOON_DEG, moonLimb, moonPosition, sunPosition, toward } from "../../../blog/public/js/terrain/astro.js";
import { HALO, halo, MIN_PX, pixelRad, discRad, moonLight } from "../../../blog/public/js/terrain/moon.js";
import { programs } from "../../../blog/public/js/terrain/shaders.js";
import { sectionShots } from "../../../blog/public/js/terrain/shots.js";
import { compose } from "../../../blog/public/js/terrain/world.js";
import { PEAKS } from "./harness.js";

const D = Math.PI / 180;
const angDiff = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

// JPL Horizons (ssd.jpl.nasa.gov/api/horizons.api, fetched once on
// 2026-12-27, saved raw in fixtures/horizons/moon-bend.json): the moon from
// Bend (44.0582 N, 121.3153 W, 1.1 km), airless apparent, at the USNO phase
// times of December 2026 (new, first quarter, full, last quarter), two dates
// between them and the dark stills' moment (2026-12-28 05:00 UT). Columns used:
// apparent Dec, illuminated fraction (Illu%), PsAng (position angle of the
// sun to moon radius vector; the bright limb is opposite, PsAng + 180) and the
// local apparent hour angle. The bright limb measured from the zenith is that
// position angle minus the parallactic angle.
const MON = { Dec: "12" };
function horizons() {
  const r = JSON.parse(readFileSync(resolve(process.cwd(), "test/terrain/fixtures/horizons/moon-bend.json"), "utf8")).result;
  return r
    .slice(r.indexOf("$$SOE") + 5, r.indexOf("$$EOE"))
    .trim()
    .split("\n")
    .map((row) => {
      const c = row.split(",").map((x) => x.trim());
      const [, y, mo, d, hms] = c[0].match(/(\d+)-(\w+)-(\d+) (\S+)/);
      const ms = Math.round(Date.parse(`${y}-${MON[mo]}-${d}T${hms}Z`) / 1000) * 1000;
      const dec = +c[4];
      const H = +c[13] * 15;
      const q = Math.atan2(Math.sin(H * D), Math.tan(BEND.lat * D) * Math.cos(dec * D) - Math.sin(dec * D) * Math.cos(H * D)) / D;
      return { at: c[0], ms, frac: +c[7] / 100, limb: (((+c[11] + 180 - q) % 360) + 360) % 360, diam: +c[8] / 3600 };
    });
}

describe("moon: phase against JPL Horizons", () => {
  const rows = horizons();
  it("has the phase dates and tonight", () => {
    expect(rows.map((r) => new Date(r.ms).toISOString().slice(0, 16))).toEqual([
      "2026-12-09T00:52",
      "2026-12-12T03:00",
      "2026-12-17T05:42",
      "2026-12-20T06:00",
      "2026-12-24T01:28",
      "2026-12-28T05:00",
      "2026-12-30T18:59",
    ]);
  });

  it("matches the lit fraction within 0.01", () => {
    for (const r of rows) {
      const m = moonPosition(r.ms, BEND.lat, BEND.lon);
      expect(Math.abs(m.frac - r.frac), r.at).toBeLessThan(0.01);
    }
  });

  it("turns the bright limb toward the sun: within 2 degrees, 20 at new and full moon", () => {
    for (const r of rows) {
      const m = moonPosition(r.ms, BEND.lat, BEND.lon);
      const s = sunPosition(r.ms, BEND.lat, BEND.lon);
      // at new and full moon the limb angle is barely defined (0.2 % lit, or all lit)
      const tol = r.frac < 0.02 || r.frac > 0.98 ? 20 : 2;
      expect(angDiff(moonLimb(s, m), r.limb), r.at).toBeLessThan(tol);
    }
  });

  it("measures the angle from the zenith through the left", () => {
    // moon due south at 30 degrees. Sun to the east (left) at the same
    // altitude: the great circle toward it climbs a little, so up and left.
    // Sun to the west: the mirror image. Sun straight below: straight down.
    const east = moonLimb({ alt: 30, az: 120 }, { alt: 30, az: 180 });
    expect(east).toBeGreaterThan(60);
    expect(east).toBeLessThan(90);
    expect(moonLimb({ alt: 30, az: 240 }, { alt: 30, az: 180 })).toBeCloseTo(360 - east, 9);
    expect(angDiff(moonLimb({ alt: -20, az: 180 }, { alt: 30, az: 180 }), 180)).toBeLessThan(1e-6);
  });

  it("uses a mean size inside the real range", () => {
    const d = rows.map((r) => r.diam);
    expect(MOON_DEG).toBeGreaterThan(Math.min(...d));
    expect(MOON_DEG).toBeLessThan(Math.max(...d));
    expect(Math.abs(MOON_DEG - 0.52) / 0.52).toBeLessThan(0.01);
  });

  // the shader's method (shaders.js skyFS moon()): a point on the disc at
  // offset q (unit disc) has normal q - m sqrt(1 - q.q) and is lit where that
  // faces the sun. Integrated over the disc it gives the lit fraction, and the
  // lit centroid lies along the bright limb.
  it("lights the disc so its lit share and lit side match Horizons", () => {
    for (const r of rows) {
      const m = toward(moonPosition(r.ms, BEND.lat, BEND.lon));
      const s = toward(sunPosition(r.ms, BEND.lat, BEND.lon));
      const up = [-m[1] * m[0], 1 - m[1] * m[1], -m[1] * m[2]];
      const ul = Math.hypot(...up);
      const u = up.map((x) => x / ul);
      const l = [u[1] * m[2] - u[2] * m[1], u[2] * m[0] - u[0] * m[2], u[0] * m[1] - u[1] * m[0]];
      let all = 0, lit = 0, cx = 0, cy = 0;
      const N = 160;
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          const x = (2 * (i + 0.5)) / N - 1, y = (2 * (j + 0.5)) / N - 1;
          if (x * x + y * y > 1) continue;
          const z = Math.sqrt(1 - x * x - y * y);
          const n = [0, 1, 2].map((k) => x * l[k] + y * u[k] - z * m[k]);
          all++;
          if (n[0] * s[0] + n[1] * s[1] + n[2] * s[2] > 0) {
            lit++;
            cx += x;
            cy += y;
          }
        }
      }
      expect(Math.abs(lit / all - r.frac), r.at).toBeLessThan(0.015);
      if (r.frac > 0.02 && r.frac < 0.98) expect(angDiff(((Math.atan2(cx, cy) / D) + 360) % 360, r.limb), r.at).toBeLessThan(2.5);
    }
  });
});

describe("moon: drawn size", () => {
  const hero = sectionShots(PEAKS).hero;
  const deg = (rad) => (2 * rad) / D;
  it("draws the disc 0.52 degrees wide (within 10 %) at the hero field of view", () => {
    for (const [w, h, dpr] of [[1440, 900, 1], [1440, 900, 2], [390, 844, 3], [390, 844, 1]]) {
      const { fovY } = compose(hero, { w, h });
      expect(Math.abs(deg(discRad(fovY, h * dpr)) - 0.52) / 0.52, `${w}x${h}@${dpr}`).toBeLessThan(0.1);
    }
  });

  it("states the pixel width at 1440x900 and 390x844", () => {
    const px = (w, h, dpr) => {
      const { fovY } = compose(hero, { w, h });
      return (2 * discRad(fovY, h * dpr)) / pixelRad(fovY, h * dpr);
    };
    expect(compose(hero, { w: 1440, h: 900 }).fovY / D).toBeCloseTo(24, 6);
    expect(px(1440, 900, 1)).toBeCloseTo(19.1, 1);
    expect(px(1440, 900, 2)).toBeCloseTo(38.3, 1);
    expect(px(390, 844, 1)).toBeCloseTo(5.1, 1);
    expect(px(390, 844, 3)).toBeCloseTo(15.4, 1);
  });

  it("never draws it under 2.5 device pixels", () => {
    // a coarse view: the true size would be under a pixel
    const fov = 1.3, h = 120;
    expect(discRad(fov, h)).toBeCloseTo((MIN_PX / 2) * pixelRad(fov, h), 12);
    expect((2 * discRad(fov, h)) / pixelRad(fov, h)).toBeCloseTo(2.5, 9);
  });
});

describe("moon: halo", () => {
  it("peaks at 1 and falls under 1 % of the peak by 3 degrees", () => {
    expect(halo(0)).toBeCloseTo(1, 12);
    expect(halo(3)).toBeLessThan(0.01);
    expect(halo(2.2)).toBeLessThan(0.01);
    for (let t = 0; t < 4; t += 0.05) expect(halo(t + 0.05)).toBeLessThan(halo(t));
  });

  it("is at half brightness within 1.5 moon diameters", () => {
    let t = 0;
    while (halo(t) > 0.5) t += 0.001;
    expect(t).toBeGreaterThan(MOON_DEG / 2);
    expect(t).toBeLessThan(1.5 * MOON_DEG);
  });

  it("is the profile the sky shader draws", () => {
    for (const [w, g] of HALO) expect(programs.sky.fs).toContain(`${w.toFixed(2)} * exp(-(t / ${g.toFixed(2)}) * (t / ${g.toFixed(2)}))`);
    expect(programs.sky.fs).toContain("col += moon(dir) * open * (1.0 - clamp(col, 0.0, 1.0));");
  });
});

describe("moonLight", () => {
  const sky = (moonAlt, frac, dayK, sunAlt = -30) => ({ sun: { alt: sunAlt, az: 300 }, moon: { alt: moonAlt, az: 120, frac }, dayK });
  it("points at the moon and the sun", () => {
    const L = moonLight(sky(40, 1, 0), 0, 0);
    expect(L.moonDir).toEqual(toward({ alt: 40, az: 120 }));
    expect(L.moonSun).toEqual(toward({ alt: -30, az: 300 }));
  });

  it("is bright at night, pale by day and gone below the horizon", () => {
    const night = moonLight(sky(40, 1, 0), 0, 0);
    const day = moonLight(sky(40, 1, 1, 30), 0, 0);
    expect(night.moonCol[0]).toBeCloseTo(0.95, 9);
    expect(day.moonCol[0] / night.moonCol[0]).toBeCloseTo(0.32, 9);
    expect(day.moonHalo).toBeLessThan(night.moonHalo * 0.2);
    expect(moonLight(sky(-2, 1, 0), 0, 0).moonCol).toEqual([0, 0, 0]);
    expect(moonLight(sky(-0.25, 1, 0), 0, 0).moonCol[0]).toBeCloseTo(0.475, 9);
  });

  it("scales the halo with the phase and keeps a crescent visible", () => {
    const thin = moonLight(sky(40, 0.1, 0), 0, 0);
    expect(thin.moonHalo).toBeCloseTo(0.022, 9);
    expect(thin.moonCol[0]).toBeGreaterThan(0.6);
  });

  it("dims behind cloud cover and smoke; smoke spreads the halo", () => {
    const clear = moonLight(sky(40, 1, 0), 0, 0);
    expect(moonLight(sky(40, 1, 0), 1, 0).moonCol).toEqual([0, 0, 0]);
    expect(moonLight(sky(40, 1, 0), 0.5, 0).moonCol[0]).toBeCloseTo(clear.moonCol[0] / 2, 9);
    const smoke = moonLight(sky(40, 1, 0), 0, 1);
    expect(smoke.moonCol[0]).toBeCloseTo(clear.moonCol[0] / 2, 9);
    expect(smoke.moonHalo).toBeCloseTo(clear.moonHalo * 2.5, 9);
    // missing or out of range inputs count as clear, or as full
    expect(moonLight(sky(40, 1, 0), undefined, undefined)).toEqual(clear);
    expect(moonLight(sky(40, 1, 0), 2, 3).moonCol).toEqual([0, 0, 0]);
  });
});
