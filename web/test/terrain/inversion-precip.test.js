// A valley inversion means clear air over the cold layer, so the scene took
// away the clouds above it. On 2026-01-23 at 8:35 PM Bend reported light snow
// under an inversion: the night sky showed every star and the moon through the
// deck the snow fell from. Snow or rain at a station nearby rules out a clear
// sky over the layer.
import { describe, expect, it } from "vitest";
import { inversionScene } from "../../../blog/public/js/terrain/inversion.js";

const inversion = { kind: "haze", topM: 1225, density: 1, strengthC: 5.2, visKm: 9.66, time: "2026-01-23T03:56:00Z" };
const snow = [{ station: "KBDN", lat: 44.09, lon: -121.2, kind: "snow", intensity: "light" }];

describe("an inversion while it snows", () => {
  it("is not drawn as clear air over the cold layer", () => {
    const s = inversionScene({ inversion, localPrecip: snow }, { enabled: true, mode: "now" });
    expect(s).toMatchObject({ sigma: 0, valley: 0, line: "", state: "precip" });
  });

  it("is drawn as before when nothing falls", () => {
    for (const localPrecip of [[], undefined]) {
      const s = inversionScene({ inversion, localPrecip }, { enabled: true, mode: "now" });
      expect(s.state).toBe("haze");
      expect(s.sigma).toBeGreaterThan(0);
    }
  });
});
