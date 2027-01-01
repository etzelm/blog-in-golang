// May 25 at 1:55 AM: a round clear hole in the cloud deck beside the moon. The
// satellite grid had cloud on every sight line there; the rays ran along under a
// thin deck whose base rises with them, made clear-air strides of about half a
// km, and used up all 110 steps some 30 km short of the deck. Clear-air strides
// are cheap next to a step that looks inside a cloud, so they now have a budget of
// their own and the strides themselves are unchanged (longer strides stepped over
// thin layers and drew straight edges). The shader is GLSL, so its loop is read
// from the source and the maths is run here (no GPU).
import { describe, expect, it } from "vitest";
import { cloudSource } from "../../../blog/public/js/terrain/clouds.js";

const fs = cloudSource("march").fs;
const STEPS = 110;

// the clear-air stride as the shader takes it, 0.33 km under a base that rises as
// the ray does (slope 0.1), under a layer 0.2 km thick
const stride = (t) => {
  const up = 0.1, apart = 0.33;
  const ds = Math.min(5, Math.max(0.045, 0.022 * t));
  const least = Math.min(ds, (0.4 * 0.2) / (up + 0.07));
  return Math.max(least, 0.8 * Math.min(apart / (up + 27 / (30 + t)), 1.2 + 0.12 * t));
};
// how far a ray gets with `clear` iterations for clear air
const reach = (clear) => {
  let t = 0.05;
  for (let n = 0; n < clear; n++) t += stride(t);
  return t;
};

describe("a thin deck the ray runs under", () => {
  it("bounds the steps that look inside a cloud, not the strides through clear air", () => {
    expect(fs).toContain("for (int i = 0; i < STEPS + STEPS; i++) {");
    expect(fs).toContain("if (t >= end || T < 0.025 || looks >= float(STEPS)) break;");
    // counted where a step looks inside, after the clear-air branch has gone on
    const look = fs.indexOf("looks += 1.0;");
    expect(look).toBeGreaterThan(fs.indexOf("t += came > 0.0 ? came : hop;"));
    expect(fs.indexOf("float du = densU(P, cu", look)).toBeGreaterThan(look);
    expect(fs.match(/looks \+= 1\.0;/g)).toHaveLength(1);
  });

  it("keeps the strides as they were: never longer than the step for the distance", () => {
    expect(fs).toContain("float least = min(ds, 0.4 * max(min(cu.y - cu.x, cl.y - cl.x), 0.2) / (abs(up) + 0.07));");
  });

  it("reaches the deck 85 km off within the budget; 110 iterations in all did not", () => {
    expect(reach(STEPS)).toBeLessThan(85);
    expect(reach(2 * STEPS)).toBeGreaterThan(85);
  });
});
