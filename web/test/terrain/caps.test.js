import { describe, expect, it } from "vitest";
import { decide, slowFirstFrame, pixelRatio, readEnv, FIRST_FRAME_BUDGET_MS } from "../../../blog/public/js/terrain/caps.js";

const ok = { fetch: true, gl2: true };

describe("decide", () => {
  it("picks static for reduced motion, save-data, low memory and few cores", () => {
    expect(decide({ ...ok, reducedMotion: true })).toEqual({ mode: "static", reason: "reduced-motion" });
    expect(decide({ ...ok, saveData: true })).toEqual({ mode: "static", reason: "save-data" });
    expect(decide({ ...ok, deviceMemory: 2 })).toEqual({ mode: "static", reason: "low-memory" });
    expect(decide({ ...ok, cores: 2 })).toEqual({ mode: "static", reason: "few-cores" });
  });
  it("ignores unknown memory and cores", () => {
    expect(decide({ ...ok }).mode).toBe("gl2");
    expect(decide({ ...ok, deviceMemory: 8, cores: 8 }).mode).toBe("gl2");
  });
  it("needs fetch", () => {
    expect(decide({ gl2: true })).toEqual({ mode: "static", reason: "no-fetch" });
  });
  it("prefers webgl2, then complete webgl1", () => {
    expect(decide(ok)).toEqual({ mode: "gl2", reason: "webgl2" });
    expect(decide({ fetch: true, gl1: true, uint: true, deriv: true })).toEqual({ mode: "gl1", reason: "webgl1" });
  });
  it("falls back to static without the webgl1 extensions or without webgl", () => {
    expect(decide({ fetch: true, gl1: true, uint: true })).toEqual({ mode: "static", reason: "webgl1-missing-extensions" });
    expect(decide({ fetch: true, gl1: true, deriv: true }).reason).toBe("webgl1-missing-extensions");
    expect(decide({ fetch: true })).toEqual({ mode: "static", reason: "no-webgl" });
  });
});

describe("slowFirstFrame / pixelRatio", () => {
  it("compares with the budget", () => {
    expect(slowFirstFrame(FIRST_FRAME_BUDGET_MS)).toBe(false);
    expect(slowFirstFrame(FIRST_FRAME_BUDGET_MS + 0.1)).toBe(true);
  });
  it("caps the pixel ratio", () => {
    expect(pixelRatio(3, false)).toBe(2);
    expect(pixelRatio(3, true)).toBe(1.5);
    expect(pixelRatio(1.25, true)).toBe(1.25);
    expect(pixelRatio(undefined, false)).toBe(1);
    expect(pixelRatio(0, true)).toBe(1);
  });
});

describe("readEnv", () => {
  const probe = () => ({ gl2: true, gl1: false, uint: true, deriv: true });
  const mm = (map) => (q) => ({ matches: !!map[q] });

  it("collects the inputs from a window", () => {
    const win = {
      navigator: { connection: { saveData: true }, deviceMemory: 4, hardwareConcurrency: 8 },
      fetch() {},
      matchMedia: mm({ "(prefers-reduced-motion: reduce)": true, "(pointer: coarse)": true }),
    };
    expect(readEnv(win, probe)).toEqual({
      reducedMotion: true, saveData: true, deviceMemory: 4, cores: 8, fetch: true,
      gl2: true, gl1: false, uint: true, deriv: true, coarse: true,
    });
  });

  it("copes with a bare window", () => {
    const e = readEnv({}, () => ({ gl2: false, gl1: false, uint: false, deriv: false }));
    expect(e).toEqual({
      reducedMotion: false, saveData: false, deviceMemory: undefined, cores: undefined, fetch: false,
      gl2: false, gl1: false, uint: false, deriv: false, coarse: false,
    });
  });

  it("copes with a navigator without connection", () => {
    const e = readEnv({ navigator: {}, matchMedia: mm({}) }, probe);
    expect(e.saveData).toBe(false);
    expect(e.reducedMotion).toBe(false);
  });
});
