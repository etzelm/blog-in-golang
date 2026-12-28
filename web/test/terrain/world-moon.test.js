import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../../../blog/public/js/terrain/world.js";
import { skyState, toward } from "../../../blog/public/js/terrain/astro.js";
import { moonLight } from "../../../blog/public/js/terrain/moon.js";
import { build, MARKUP } from "./harness.js";

afterEach(() => vi.restoreAllMocks());

const ANIM = MARKUP.replace('data-world-animate="0"', 'data-world-animate="1"').replace("<p data-world-hud></p>", '<p data-world-time></p><p data-world-hud></p><button data-world-time-mode hidden>Time machine</button><button data-world-pause aria-pressed="false" hidden>Pause</button>');
const pin = (time) => ({ "terrain-freeze": JSON.stringify({ y: 1, time }) });
const last = (t, fn, name) => {
  const c = t.calls(fn).filter((x) => x[1] && x[1].name === name);
  const v = c[c.length - 1];
  return v[2] instanceof Float32Array || Array.isArray(v[2]) ? Array.from(v[2]) : v.length > 3 ? v.slice(2) : v[2];
};

describe("the moon in the world", () => {
  it("draws the real moon for the scene time: place, phase light and size from the view", async () => {
    // 2026-12-28 10:00 UT: 2 AM in Bend, a waning gibbous moon high in the south
    const iso = "2026-12-28T10:00:00Z";
    const t = build({ html: ANIM, store: pin(iso) });
    await start(t.root, t.win);
    t.frame(700);
    t.run(3);
    const want = moonLight(skyState(Date.parse(iso)), 0, 0);
    expect(want.moonCol[0]).toBeGreaterThan(0.8);
    expect(last(t, "uniform3fv", "uMoon")).toEqual(toward(skyState(Date.parse(iso)).moon).map((x) => expect.closeTo(x, 4)));
    expect(last(t, "uniform3fv", "uMoonCol")[0]).toBeCloseTo(want.moonCol[0], 4);
    expect(last(t, "uniform1f", "uMoonHalo")).toBeCloseTo(want.moonHalo, 4);
    const [rad, pix] = last(t, "uniform2f", "uMoonR");
    expect(rad).toBeGreaterThan(0.0045);
    expect(pix).toBeGreaterThan(0);
    // the old moon glow (the sun's lobe aimed at the moon) is off
    expect(last(t, "uniform1f", "uSunK")).toBe(0);
  });

  it("draws no moon on the still path (animation off)", async () => {
    const t = build({ store: pin("2026-12-28T10:00:00Z") });
    await start(t.root, t.win);
    t.frame(700);
    t.run(2);
    expect(last(t, "uniform3fv", "uMoonCol")).toEqual([0, 0, 0]);
  });
});
