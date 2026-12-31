// A dull grey sky is not flat: under a thick deck the light that reaches the eye
// is still a little brighter toward the sun, and the base keeps its texture.
// The shader is GLSL, so the constants are read from its source and the maths
// is run here (no GPU).
import { describe, expect, it } from "vitest";
import { cloudSource } from "../../../blog/public/js/terrain/clouds.js";

const hg = (mu, g) => (0.0795775 * (1 - g * g)) / Math.pow(1 + g * g - 2 * g * mu, 1.5);

describe("overcast depth", () => {
  const fs = cloudSource("march").fs;
  const lobe = fs.match(/open2 = \(([\d.]+) \+ ([\d.]+) \* few\) \//);
  const gain = (mu) => Number(lobe[1]) + Number(lobe[2]) * hg(mu, 0.3);

  it("brightens the sky's share toward the sun by about a fifth to a third", () => {
    expect(lobe).not.toBeNull();
    // in the shader: few = hg(mu, 0.3). Straight at the sun against straight away
    const ratio = gain(1) / gain(-1);
    expect(ratio).toBeGreaterThan(1.15);
    expect(ratio).toBeLessThan(1.4);
    // a quarter turn from the sun is close to the old even level
    expect(gain(0)).toBeGreaterThan(0.9);
    expect(gain(0)).toBeLessThan(1.1);
  });

  it("keeps the mean over all directions at 1, so the day's brightness does not move", () => {
    let sum = 0;
    const n = 20000;
    for (let i = 0; i < n; i++) sum += gain(-1 + (2 * (i + 0.5)) / n);
    expect(sum / n).toBeGreaterThan(0.98);
    expect(sum / n).toBeLessThan(1.02);
  });

  it("lets a deep deck keep nearly all of its base texture, not 15 % less", () => {
    const deck = Number(cloudSource("detail").fs.match(/float deck = mix\(([\d.]+), 1\.0, max\(kind\.y/)[1]);
    expect(deck).toBeGreaterThanOrEqual(0.93);
    expect(deck).toBeLessThan(1);
  });
});
