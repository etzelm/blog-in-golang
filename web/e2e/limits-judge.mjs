// Which numbers miss their limit. Apart from limits.mjs so that it can be unit
// tested without a browser (web/test/limits.test.js).
export const median = (a) => {
  if (a.some((x) => typeof x !== "number" || Number.isNaN(x))) return null;
  return [...a].sort((x, y) => x - y)[a.length >> 1];
};

/** One row a limit; a number that is missing misses its limit. */
export function judge(limits, page, form, got) {
  return Object.entries(limits).map(([name, l]) => {
    const own = l[page] && l[page][form], max = own ?? l.max, v = got[name];
    const known = typeof v === "number" && !Number.isNaN(v);
    const ok = known && (l.min === undefined ? v <= max : v >= l.min);
    return { name, ok, got: known ? +v.toFixed(v < 1 ? 3 : 1) : "none", limit: `${l.min === undefined ? `${max} or less` : `${l.min} or more`} ${l.unit}`.trim() };
  });
}
