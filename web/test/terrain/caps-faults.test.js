// Layer 1: visitor preferences that must give the static path.
import { describe, expect, it } from "vitest";
import { decide, readEnv } from "../../../blog/public/js/terrain/caps.js";

const ok = { fetch: true, gl2: true };

describe("preferences that take the static path", () => {
  it("forced colours and more contrast are static, after reduced motion and Save-Data", () => {
    expect(decide({ ...ok, forcedColors: true })).toEqual({ mode: "static", reason: "forced-colors" });
    expect(decide({ ...ok, moreContrast: true })).toEqual({ mode: "static", reason: "more-contrast" });
    expect(decide({ ...ok, forcedColors: true, saveData: true }).reason).toBe("save-data");
    expect(decide({ ...ok, moreContrast: false, forcedColors: false }).mode).toBe("gl2");
  });
  it("readEnv reads both media queries", () => {
    const win = { navigator: {}, fetch() {}, matchMedia: (q) => ({ matches: q === "(forced-colors: active)" || q === "(prefers-contrast: more)" }) };
    const env = readEnv(win, () => ({}));
    expect([env.forcedColors, env.moreContrast]).toEqual([true, true]);
    const none = readEnv({ navigator: {}, fetch() {} }, () => ({}));
    expect([none.forcedColors, none.moreContrast]).toEqual([false, false]);
  });
});
