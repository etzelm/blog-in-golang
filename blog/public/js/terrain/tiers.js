// Quality tiers for the world, chosen by measurement. Pure.
// T0 is the static stills (caps.decide or a failed probe). T1..T3 are live.
// The starting tier comes from cheap hints (memory, cores, coarse pointer,
// viewport); the probe of real frame times then sets it, and a rolling
// monitor of frame times steps down fast and up slowly. User agent strings
// are never read.

export const TIERS = {
  1: { name: "low", dpr: 1, fps: 24, fpsPhone: 20, grids: "small", detail: 0, rainBlock: 3, rainMax: 300, rebakeDeg: 6, fineCore: false, lampCap: 8, skyGlow: false, milkyWay: false, inversionLayer: false },
  2: { name: "medium", dpr: 1.5, fps: 30, fpsPhone: 24, grids: "auto", detail: 2, rainBlock: 2, rainMax: 1500, rebakeDeg: 1.5, fineCore: false, lampCap: 20, skyGlow: true, milkyWay: true, inversionLayer: true },
  3: { name: "high", dpr: 2, fps: 30, fpsPhone: 30, grids: "auto", detail: 3, rainBlock: 1, rainMax: 4096, rebakeDeg: 1.5, fineCore: true, lampCap: 40, skyGlow: true, milkyWay: true, inversionLayer: true },
};

// starting tier from hints; never above 2 before a probe
export function initialTier(env) {
  if ((env.deviceMemory !== undefined && env.deviceMemory <= 4) || (env.cores !== undefined && env.cores <= 4)) return { tier: 1, reason: "hint-small-device" };
  if (env.coarse && env.width < 760) return { tier: 1, reason: "hint-phone" };
  return { tier: 2, reason: "hint-default" };
}

// The probe gives a GPU-synced frame time at the starting tier's pixels.
// Cost per megapixel predicts each tier's frame time; the highest tier whose
// prediction fits HEADROOM of its frame budget wins. Above tier 1's FLOOR
// share the stills are used.
export const HEADROOM = 0.5;
export const FLOOR = 0.85;

export const megapixels = (view, dpr) => (view.w * view.h * Math.pow(Math.min(dpr, view.dpr || 1), 2)) / 1e6;

export function budgetMs(t, coarse) {
  return 1000 / (coarse ? TIERS[t].fpsPhone : TIERS[t].fps);
}

// tier after the probe; 0 means use the stills
export function tierFromProbe(ms, startTier, view) {
  if (!(ms >= 0) || !view || !(view.w > 0)) return { tier: startTier, reason: "probe-invalid", predict: {} };
  const perMp = ms / megapixels(view, TIERS[startTier].dpr);
  const predict = {};
  for (const t of [1, 2, 3]) predict[t] = +(perMp * megapixels(view, TIERS[t].dpr)).toFixed(2);
  for (const t of [3, 2, 1]) {
    if (predict[t] <= HEADROOM * budgetMs(t, view.coarse)) return { tier: t, reason: "probe", predict };
  }
  if (predict[1] <= FLOOR * budgetMs(1, view.coarse)) return { tier: 1, reason: "probe-tight", predict };
  return { tier: 0, reason: "probe-too-slow", predict };
}

// rolling monitor: every SAMPLE_EVERY-th animated frame is timed with a GPU
// sync; over WINDOW_MS, a sample above LATE_K times the frame budget is late;
// more than DOWN_SHARE late steps down at once; fewer than UP_SHARE for
// UP_HOLD_MS allows one step up per session. The last MIN_SAMPLES
// count however old they are, or a device at five frames a second would never
// have enough. After a frame over SLOW_MS every frame is timed, and
// SLOW_FRAMES of those in a row step down at once; these extra samples stay
// out of the share, which one in SAMPLE_EVERY frames must decide alone
export const SAMPLE_EVERY = 10;
export const WINDOW_MS = 8000;
export const LATE_K = 1;
export const DOWN_SHARE = 0.4;
export const UP_SHARE = 0.05;
export const UP_HOLD_MS = 20000;
export const MIN_SAMPLES = 8;
export const SLOW_MS = 300;
export const SLOW_FRAMES = 3;

// adapt: s = { tier, samples, upAt, raised, ceiling }; regular = false for a
// frame timed only because the last one was very slow. Returns the new state
// and whether the tier changed (to tier 0: use the stills)
export function adapt(s, t, ms, budget, regular = true) {
  const slow = ms > SLOW_MS ? (s.slow || 0) + 1 : 0;
  const next = { ...s, slow, every: slow ? 1 : SAMPLE_EVERY };
  if (regular) next.samples = [...s.samples.filter((x, i) => t - x.t < WINDOW_MS || i > s.samples.length - MIN_SAMPLES), { t, late: ms > budget * LATE_K }];
  const samples = next.samples;
  const crawl = slow >= SLOW_FRAMES;
  if (!crawl && (!regular || samples.length < MIN_SAMPLES)) return { state: next, changed: false };
  const late = crawl ? 1 : samples.filter((x) => x.late).length / samples.length;
  if (late > DOWN_SHARE) {
    const down = { ...next, samples: [], slow: 0, every: SAMPLE_EVERY };
    if (s.tier > 1) return { state: { ...down, tier: s.tier - 1, upAt: 0, raised: true, reason: "adapt-down" }, changed: true };
    return { state: { ...down, tier: 0, reason: "adapt-too-slow" }, changed: true };
  }
  if (late < UP_SHARE && !s.raised && s.tier < (s.ceiling || 3)) {
    if (!s.upAt) return { state: { ...next, upAt: t + UP_HOLD_MS }, changed: false };
    if (t >= s.upAt) return { state: { ...next, tier: s.tier + 1, samples: [], raised: true, upAt: 0, reason: "adapt-up" }, changed: true };
    return { state: next, changed: false };
  }
  if (late >= UP_SHARE) next.upAt = 0;
  return { state: next, changed: false };
}

// the visitor's choice (Auto, Low, High), remembered; the auto result is
// kept for the session so a reload does not probe from scratch
export const CHOICES = ["auto", "low", "high"];
export function choiceTier(choice) {
  return choice === "low" ? 1 : choice === "high" ? 3 : 0;
}

export function readSession(win) {
  try {
    const v = JSON.parse(win.sessionStorage.getItem("terrain-tier") || "null");
    return v && v.tier >= 0 && v.tier <= 3 ? v : null;
  } catch (e) {
    return null;
  }
}

export function writeSession(win, v) {
  try {
    win.sessionStorage.setItem("terrain-tier", JSON.stringify({ tier: v.tier, reason: v.reason }));
  } catch (e) {
    /* storage blocked */
  }
}

export function readChoice(win) {
  try {
    const v = win.localStorage.getItem("terrain-quality");
    return CHOICES.includes(v) ? v : "auto";
  } catch (e) {
    return "auto";
  }
}

// Long tasks (main-thread work over 50 ms) measure what the GPU-synced frame
// samples miss: a slow CPU. Within any LT_WINDOW_MS the blocking time (each
// task's part beyond 50 ms) may reach LT_BUDGET_MS; beyond that the tier
// drops one step (tier 0 = the static still). The first LT_GRACE_MS after the
// watch starts or after a drop are not counted (one-off uploads settle).
export const LT_WINDOW_MS = 10000;
export const LT_BUDGET_MS = 250;
export const LT_GRACE_MS = 2000;
export function longTaskStep(s, now, dur) {
  const blocked = Math.max(0, dur - 50);
  if (now - s.since < LT_GRACE_MS) return { state: s, changed: false, blockedMs: 0 };
  const list = s.list.filter((x) => now - x[0] < LT_WINDOW_MS);
  list.push([now, blocked]);
  const sum = list.reduce((a, x) => a + x[1], 0);
  if (sum > LT_BUDGET_MS) return { state: { tier: Math.max(0, s.tier - 1), since: now, list: [] }, changed: true, blockedMs: sum };
  return { state: { ...s, list }, changed: false, blockedMs: sum };
}
