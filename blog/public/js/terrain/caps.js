// Decides between the live terrain and the static image. Pure: the caller
// passes what it read from the browser.

// GPU time of one frame (draw + sync) after warm-up; above this a device
// would miss 60 fps with headroom for the page, so it gets the static image.
export const FIRST_FRAME_BUDGET_MS = 12;
// one probe frame this slow (after the first, which pays for first use) ends
// the probe at once: no need to block the page for ten of them
export const HARD_FRAME_MS = 4 * FIRST_FRAME_BUDGET_MS;

export function decide(env) {
  if (env.reducedMotion) return { mode: "static", reason: "reduced-motion" };
  if (env.saveData) return { mode: "static", reason: "save-data" };
  // system colours or a request for more contrast: no moving picture behind text
  if (env.forcedColors) return { mode: "static", reason: "forced-colors" };
  if (env.moreContrast) return { mode: "static", reason: "more-contrast" };
  if (env.deviceMemory !== undefined && env.deviceMemory < 4) return { mode: "static", reason: "low-memory" };
  if (env.cores !== undefined && env.cores < 4) return { mode: "static", reason: "few-cores" };
  if (!env.fetch) return { mode: "static", reason: "no-fetch" };
  if (env.gl2) return { mode: "gl2", reason: "webgl2" };
  if (env.gl1 && env.uint && env.deriv) return { mode: "gl1", reason: "webgl1" };
  return { mode: "static", reason: env.gl1 ? "webgl1-missing-extensions" : "no-webgl" };
}

export function slowFirstFrame(ms) {
  return ms > FIRST_FRAME_BUDGET_MS;
}

export function pixelRatio(dpr, coarse) {
  return Math.min(dpr || 1, coarse ? 1.5 : 2);
}

// readEnv collects the inputs for decide() from window. The WebGL probe is
// passed in so tests can stub it.
export function readEnv(win, probe) {
  const nav = win.navigator || {};
  const mm = (q) => !!(win.matchMedia && win.matchMedia(q).matches);
  const conn = nav.connection || {};
  const gl = probe();
  return {
    reducedMotion: mm("(prefers-reduced-motion: reduce)"),
    saveData: !!conn.saveData,
    forcedColors: mm("(forced-colors: active)"),
    moreContrast: mm("(prefers-contrast: more)"),
    deviceMemory: nav.deviceMemory,
    cores: nav.hardwareConcurrency,
    fetch: typeof win.fetch === "function",
    gl2: gl.gl2,
    gl1: gl.gl1,
    uint: gl.uint,
    deriv: gl.deriv,
    coarse: mm("(pointer: coarse)"),
  };
}
