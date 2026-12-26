import { describe, expect, it } from "vitest";
import { worldPoint, occluded, place } from "../../../blog/public/js/terrain/labels.js";
import { perspective, lookAt, multiply } from "../../../blog/public/js/terrain/mat.js";

// camera at 1 km height looking due north (-z); base 0, exag 1 so a peak of
// 1000 m at x = 0 sits dead centre of the screen.
const eye = [0, 1, 0];
const size = { w: 1000, h: 500 };
const mvp = multiply(perspective(1, 2, 0.05, 100), lookAt(eye, [0, 1, -10]));
const flatGround = () => 0;
const pk = (over = {}) => ({ id: "a", name: "Peak", elevFt: 3281, elevM: 1000, x: 0, y: 10000, ...over });
const run = (peaks, o = {}) => place(peaks, mvp, eye, size, o.height ?? flatGround, 0, o.exag ?? 1);

describe("worldPoint", () => {
  it("maps metres to scaled kilometres, z south", () => {
    expect(worldPoint({ x: 2000, y: 5000, elevM: 2500 }, 1, 2)).toEqual([2, 3, -5]);
  });
});

describe("occluded", () => {
  const p = [0, 1, -10];
  it("is false over open ground and outside the grid", () => {
    expect(occluded(eye, p, () => 0, 0, 1)).toBe(false);
    expect(occluded(eye, p, () => null, 0, 1)).toBe(false);
  });
  it("is true when the terrain rises above the line of sight", () => {
    expect(occluded(eye, p, () => 2000, 0, 1)).toBe(true);
    expect(occluded(eye, p, (x, n) => (n > 4 && n < 6 ? 2000 : 0), 0, 1)).toBe(true);
  });
  it("honours the step count", () => {
    expect(occluded(eye, p, () => 2000, 0, 1, 1)).toBe(false);
  });
});

describe("place", () => {
  it("shows a centred peak above its summit", () => {
    const [l] = run([pk()]);
    expect(l.visible).toBe(true);
    expect(l.x).toBeCloseTo(500);
    expect(l.y).toBeCloseTo(250);
    expect(l.ly).toBeCloseTo(250 - 26 - 30);
    expect(l.w).toBeCloseTo(Math.max(4, 10) * 6.6 + 10);
    expect(l.name).toBe("Peak");
  });

  it("uses the name length when it is longer than the elevation text", () => {
    const [l] = run([pk({ name: "A very long peak name" })]);
    expect(l.w).toBeCloseTo(21 * 6.6 + 10);
  });

  it("hides labels off the sides, below the frame and too close to the top", () => {
    expect(run([pk({ x: -100000 })])[0].visible).toBe(false);
    expect(run([pk({ x: 100000 })])[0].visible).toBe(false);
    expect(run([pk({ elevM: -50000 })])[0].visible).toBe(false);
    expect(run([pk({ elevM: 40000 })])[0].visible).toBe(false);
  });

  it("hides peaks behind the camera", () => {
    const [l] = run([pk({ y: -10000 })]);
    expect(l.visible).toBe(false);
    expect(l.x).toBe(0);
  });

  it("hides everything while the terrain is flat", () => {
    const [l] = run([pk()], { exag: 0.01 });
    expect(l.visible).toBe(false);
  });

  it("hides occluded peaks and keeps visible ones", () => {
    expect(run([pk()], { height: () => 5000 })[0].visible).toBe(false);
    expect(run([pk()], { height: () => null })[0].visible).toBe(true);
  });

  it("stacks overlapping labels left to right", () => {
    const out = run([pk({ id: "b", x: 40 }), pk({ id: "a", x: 0 })]);
    const a = out.find((l) => l.id === "a"), b = out.find((l) => l.id === "b");
    expect(a.visible && b.visible).toBe(true);
    expect(a.ly).toBeCloseTo(194);
    expect(b.ly).toBeCloseTo(164);
  });

  it("leaves distant labels alone", () => {
    const out = run([pk({ id: "a", x: -3000 }), pk({ id: "b", x: 3000 })]);
    expect(out[0].ly).toBeCloseTo(out[1].ly);
    expect(out.every((l) => l.visible)).toBe(true);
  });

  it("hides a label that is pushed above the top edge", () => {
    const peaks = Array.from({ length: 8 }, (_, i) => pk({ id: "p" + i, x: i }));
    const out = run(peaks);
    expect(out.slice(0, 7).every((l) => l.visible)).toBe(true);
    expect(out[7].visible).toBe(false);
  });

  it("accepts layout options", () => {
    const [l] = place([pk()], mvp, eye, size, flatGround, 0, 1, { lead: 10, lineH: 20, charW: 1, margin: 0 });
    expect(l.ly).toBeCloseTo(250 - 30);
    expect(l.w).toBeCloseTo(10 * 1 + 10);
  });
});
