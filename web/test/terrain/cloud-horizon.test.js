// A high deck seen toward the mountains ended underneath in a hard straight
// line a little over eye level, with clear sky below it. The rays near level
// were lost on the way: a straight jump up to the deck (the round earth bends a
// ray up into it much sooner), a short stride through clear air that used up all
// the steps 100 km short of a deck 280 km off, flat ground that stopped a ray
// just under level, and the end of the grid. The shader is GLSL, so its
// formulas are read from the source and the maths is run here (no GPU).
import { describe, expect, it } from "vitest";
import { cloudSource } from "../../../blog/public/js/terrain/clouds.js";

const fs = cloudSource("march").fs;
// the round earth in the shader: bend(d) = max(d - 60, 0)^2 / 14650
const bend = (d) => Math.max(d - 60, 0) ** 2 / 14650;
const rise = (dz, up) => { const r = Math.sqrt(up * up + dz / 3662.5); return up > 0 ? (2 * dz) / (r + up) : 7325 * (r - up); };

describe("a cloud deck far off", () => {
  it("is reached along the curve of the ray, never stepped past", () => {
    expect(fs).toContain("float rise(float dz, float up) { float r = sqrt(up * up + dz / 3662.5); return up > 0.0 ? 2.0 * dz / (r + up) : 7325.0 * (r - up); }");
    expect(fs).toContain("float go = P.z < uSpan.x ? rise(uSpan.x - P.z, up)");
    // from d km out, on a ray of slope s: how far until it has climbed dz
    const exact = (d, s, dz) => { let g = 0; const z0 = s * d + bend(d); while (s * (d + g) + bend(d + g) - z0 < dz && g < 5000) g += 0.01; return g; };
    for (const [d, s, dz] of [[0, 0.004, 3.3], [0, -0.002, 3.3], [80, 0.001, 2], [150, -0.003, 1], [0, 0.3, 3]]) {
      const up = s + (2 * Math.max(d - 60, 0)) / 14650, g = rise(dz, up), e = exact(d, s, dz);
      expect(g).toBeLessThanOrEqual(e + 0.02);
      if (d >= 60) expect(g).toBeGreaterThan(e * 0.99);
    }
    // the old straight jump from a ray at 0.2 degrees over level went 950 km out,
    // past the grid, where the ray was dropped
    expect(3.3 / Math.tan((0.2 * Math.PI) / 180)).toBeGreaterThan(900);
    expect(rise(3.3, Math.tan((0.2 * Math.PI) / 180))).toBeLessThan(260);
  });

  it("is reached before the ray's steps run out", () => {
    const m = fs.match(/steep = abs\(up\) \+ ([\d.]+) \/ \(([\d.]+) \+ t\);/);
    expect(m).not.toBeNull();
    // clear air under a cloudy column 3.2 km over the eye, a ray at 0.3 degrees
    const strides = (steep) => {
      const s = Math.tan((0.3 * Math.PI) / 180);
      let t = 0, n = 0;
      for (; n < 400; n++) {
        const z = s * t + bend(t), gap = 3.2 - z;
        if (gap <= 0) break;
        const up = s + (2 * Math.max(t - 60, 0)) / 14650;
        t += Math.max(0.045, 0.8 * Math.min(gap / steep(up, t), 1.2 + 0.12 * t));
      }
      return n;
    };
    const STEPS = 110;
    expect(strides((up) => Math.abs(up) + 0.9)).toBeGreaterThan(STEPS);
    expect(strides((up, t) => Math.abs(up) + Number(m[1]) / (Number(m[2]) + t))).toBeLessThan(80);
    // close by the stride is as before
    expect(Number(m[1]) / Number(m[2])).toBeCloseTo(0.9, 5);
  });

  it("is not stopped by flat ground under level, only by ground the ray meets", () => {
    const m = fs.match(/float slope = dir\.y \/ uExag, h = max\(uEye\.y \/ uExag - 1\.1, 0\.0\), q = h \+ slope \* 60\.0, disc = slope \* slope - q \/ 3662\.5;\n\s*float end = slope >= 0\.0 \? 1e4 : q <= 0\.0 \? h \/ -slope : disc >= 0\.0 \? 60\.0 - \(slope \+ sqrt\(disc\)\) \* 7325\.0 : 1e4;/);
    expect(m).not.toBeNull();
    const end = (slope, eye) => { const h = Math.max(eye - 1.1, 0), q = h + slope * 60, disc = slope * slope - q / 3662.5; return slope >= 0 ? 1e4 : q <= 0 ? h / -slope : disc >= 0 ? 60 - (slope + Math.sqrt(disc)) * 7325 : 1e4; };
    // 0.1 degrees down from 1.42 km: the ground drops away faster than the ray
    expect(end(-0.0017, 1.42)).toBe(1e4);
    // steeper: it meets the ground, where the ray is as high as the ground
    for (const s of [-0.006, -0.05]) {
      const e = end(s, 1.42);
      expect(e).toBeLessThan(1e4);
      expect(1.42 + s * e + bend(e)).toBeCloseTo(1.1, 3);
    }
  });

  it("goes on past the grid, mirrored, and thins away by about 490 km", () => {
    expect(fs).toContain("return 1.0 - abs(1.0 - abs(vec2(u.x, -u.y) * 0.5 + 0.5));");
    expect(fs).toContain("(1.0 - smoothstep(1.1, GRID_END, max(e.x, e.y)))");
    expect(fs).toContain("> uMap.z * sinh(GRID_END * uMap.w)");
    const end = Number(fs.match(/GRID_END = ([\d.]+);/)[1]);
    const mirror = (u) => 1 - Math.abs(1 - Math.abs(u));
    expect(mirror(0.3)).toBeCloseTo(0.3);
    expect(mirror(1.2)).toBeCloseTo(0.8);
    expect(mirror(-0.2)).toBeCloseTo(0.2);
    // the server's grid: 224 km from the middle to the edge, warp 2.6
    const km = (u) => (224 / Math.sinh(2.6)) * Math.sinh(u * 2.6);
    expect(km(1.1)).toBeGreaterThan(280);
    expect(km(end)).toBeGreaterThan(450);
    expect(km(end)).toBeLessThan(520);
  });
});
