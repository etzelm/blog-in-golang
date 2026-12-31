// Where a cloud ends, its column thins in height over a shoulder. A grid cell next
// to an empty one reached full height within a fifth of a cell, so a step from
// clear to thick cloud stood as a wall (a white curtain at the Nov 30 opening).
// The shader is GLSL, so the constant is read from its source.
import { describe, expect, it } from "vitest";
import { cloudSource } from "../../../blog/public/js/terrain/clouds.js";

describe("the shoulder of a cloud", () => {
  const [, k] = cloudSource("march").fs.match(/float thin = mix\(0\.25, 1\.0, sqrt\(clamp\(tau \/ ([\d.]+), 0\.0, 1\.0\)\)\);/) || [];
  const thin = (tau) => 0.25 + 0.75 * Math.sqrt(Math.min(1, Math.max(0, tau / Number(k))));

  it("rises over about half a cell, not a fifth", () => {
    expect(k).toBeDefined();
    // optical depth 4 lies about a fifth of a cell in from the edge of a thick cloud
    expect(thin(4)).toBeLessThan(0.7);
    expect(thin(16)).toBe(1);
    expect(thin(0)).toBe(0.25);
  });
});
