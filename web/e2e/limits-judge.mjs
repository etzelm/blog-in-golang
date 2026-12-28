// Which numbers miss their limit. Apart from limits.mjs so that it can be unit
// tested without a browser (web/test/limits.test.js).
export const median = (a) => {
  if (a.some((x) => typeof x !== "number" || Number.isNaN(x))) return null;
  return [...a].sort((x, y) => x - y)[a.length >> 1];
};

/** The middle of each number over the runs. A run that failed ({}) counts as the worst, so one in three does not decide. */
export function middle(runs) {
  const keys = [...new Set(runs.flatMap((r) => Object.keys(r)))];
  return Object.fromEntries(keys.map((k) => [k, median(runs.map((r) => (typeof r[k] === "number" ? r[k] : Infinity)))]));
}

/** From the samples of limits-seen.mjs, [ms, letters]: when nine tenths of the letters that show at the end showed for good. */
export function textAt(samples) {
  const last = samples.at(-1);
  if (!last || !last[1]) return null;
  return samples.reduce((t, [at, n]) => (n < last[1] * 0.9 ? null : t ?? at), null);
}

/** One row a limit; a number that is missing misses its limit. */
export function judge(limits, page, form, got) {
  return Object.entries(limits).map(([name, l]) => {
    const own = l[page] && l[page][form], v = got[name];
    // "5 more, or a tenth of what it was": the wider of the two counts
    const max = Math.max(own ?? l.max, l.share ? (l.share / 100) * (got.heap || 0) : 0);
    const known = Number.isFinite(v);
    const ok = known && (l.min === undefined ? v <= max : v >= l.min);
    return { name, ok, got: known ? +v.toFixed(v < 1 ? 3 : 1) : "none", limit: `${l.min === undefined ? `${+max.toFixed(1)} or less` : `${l.min} or more`} ${l.unit}`.trim() };
  });
}
