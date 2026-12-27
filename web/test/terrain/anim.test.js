import { describe, it, expect } from "vitest";
import { animPlan, FPS, FPS_PHONE, IDLE_MS, SLOW_MS } from "../../../blog/public/js/terrain/anim.js";

// the tier's frame rate (s.fps) overrides the defaults in the running mode
describe("animPlan fps override", () => {
  const base = { enabled: true, paused: false, hidden: false, reducedMotion: false, saveData: false, weak: false, focused: true, idleMs: 0, coarse: false };

  it("without an override uses 30 fps, or 20 on a phone", () => {
    expect(animPlan(base)).toEqual({ mode: "run", every: 1000 / FPS });
    expect(animPlan({ ...base, coarse: true })).toEqual({ mode: "run", every: 1000 / FPS_PHONE });
    expect(animPlan({ ...base, fps: 0 })).toEqual({ mode: "run", every: 1000 / FPS });
    expect(animPlan({ ...base, fps: undefined, coarse: true })).toEqual({ mode: "run", every: 50 });
  });

  it("an fps override sets the frame interval, on phones too", () => {
    expect(animPlan({ ...base, fps: 24 })).toEqual({ mode: "run", every: 1000 / 24 });
    expect(animPlan({ ...base, fps: 60 })).toEqual({ mode: "run", every: 1000 / 60 });
    expect(animPlan({ ...base, fps: 24, coarse: true })).toEqual({ mode: "run", every: 1000 / 24 });
  });

  it("the override does not change slow or stop", () => {
    expect(animPlan({ ...base, fps: 24, focused: false })).toEqual({ mode: "slow", every: SLOW_MS });
    expect(animPlan({ ...base, fps: 24, idleMs: IDLE_MS + 1 })).toEqual({ mode: "slow", every: SLOW_MS });
    expect(animPlan({ ...base, fps: 24, idleMs: IDLE_MS })).toEqual({ mode: "run", every: 1000 / 24 });
    for (const k of ["paused", "hidden", "reducedMotion", "saveData", "weak"]) {
      expect(animPlan({ ...base, fps: 24, [k]: true })).toEqual({ mode: "stop", every: 0 });
    }
    expect(animPlan({ ...base, fps: 24, enabled: false })).toEqual({ mode: "stop", every: 0 });
  });
});
