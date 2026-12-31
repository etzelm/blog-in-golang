// The résumé route: a designed line from the west edge of Bend up to the
// summit of South Sister, draped on the DEM. It is a design element, not a
// real trail. Pure. Units: km in the shared local frame (x east, n north).

// control points chosen on plausible ground (valley floors and ridges)
export const ROUTE_PTS = [
  [20.6, -0.4], [15.5, 1.2], [10.5, 2.1], [6.0, 2.9], [2.2, 3.3],
  [-1.6, 2.6], [-4.4, 1.2], [-7.3, 1.5], [-9.8, 2.7], [-11.93, 3.72],
];

// catmull samples a centripetal-free (uniform) Catmull-Rom spline every
// `step` km and returns [[x, n, distKm], ...]
export function catmull(pts, step = 0.1) {
  const out = [];
  const P = (i) => pts[Math.max(0, Math.min(pts.length - 1, i))];
  let dist = 0;
  let prev = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const [p0, p1, p2, p3] = [P(i - 1), P(i), P(i + 1), P(i + 2)];
    const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const n = Math.max(2, Math.ceil(len / step));
    for (let s = 0; s < n; s++) {
      const t = s / n, t2 = t * t, t3 = t2 * t;
      const c = (a, b, c2, d) => 0.5 * (2 * b + (c2 - a) * t + (2 * a - 5 * b + 4 * c2 - d) * t2 + (3 * b - a - 3 * c2 + d) * t3);
      const q = [c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1])];
      if (prev) dist += Math.hypot(q[0] - prev[0], q[1] - prev[1]);
      out.push([q[0], q[1], dist]);
      prev = q;
    }
  }
  const last = pts[pts.length - 1];
  dist += Math.hypot(last[0] - prev[0], last[1] - prev[1]);
  out.push([last[0], last[1], dist]);
  return out;
}

// drape adds ground height (km) from height(xKm, nKm) -> metres or null
export function drape(poly, height) {
  return poly.map(([x, n, d]) => {
    const h = height(x, n);
    return [x, n, (h === null ? 0 : h) / 1000, d];
  });
}

// ribbon: a flat strip reaching `w` km to either side of the route as TRIANGLE_STRIP
// data (x, hKm, z = -n of the route itself, k = fraction along it, and the way in
// x and z from there to the strip's edge)
export function ribbon(p3, w = 0.035) {
  const total = p3[p3.length - 1][3] || 1;
  const out = new Float32Array(p3.length * 12);
  for (let i = 0; i < p3.length; i++) {
    const a = p3[Math.max(0, i - 1)], b = p3[Math.min(p3.length - 1, i + 1)];
    let dx = b[0] - a[0], dn = b[1] - a[1];
    const l = Math.hypot(dx, dn) || 1;
    dx /= l;
    dn /= l;
    const [x, n, h, d] = p3[i];
    const k = d / total;
    out.set([x, h, -n, k, -dn * w, -dx * w, x, h, -n, k, dn * w, dx * w], i * 12);
  }
  return out;
}

// span reads the dates of a job as the page shows them ("Month YYYY - Month
// YYYY", a bare year, "Present") into years with the month as a fraction:
// { from, to }, or null without a date. now is the year "Present" means.
const MONTHS = "janfebmaraprmayjunjulaugsepoctnovdec";
export function span(text, now) {
  const at = [];
  for (const m of String(text).matchAll(/(?:([a-z]{3})[a-z]*\.?\s+)?(\d{4})|\b(present|now|current)\b/gi)) {
    const mi = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
    at.push(m[3] ? now : Number(m[2]) + (mi % 3 === 0 ? mi / 36 : 0));
  }
  return at.length ? { from: at[0], to: at[at.length - 1] } : null;
}

// timeline: where each stop goes along the route (k), by date. spans are in
// route order (oldest first), each { from, to } or null. The earliest start is
// at `start`, the latest end at the summit (k = 1); a stop without a date
// stands with the one before it. at(year) gives the k of any date. With fewer
// than two different dates the stops are evenly spaced and at is null.
export function timeline(spans, start = 0.06) {
  const ds = spans.filter(Boolean);
  const t0 = Math.min(...ds.map((s) => s.from)), t1 = Math.max(...ds.map((s) => s.to));
  if (!(t1 > t0)) return { ks: spans.map((_, i, a) => (a.length === 1 ? 1 : start + ((1 - start) * i) / (a.length - 1))), at: null, end: t1 };
  const at = (t) => start + ((1 - start) * (t - t0)) / (t1 - t0);
  let k = start;
  return { ks: spans.map((s) => (k = s ? at(s.from) : k)), at, end: t1 };
}

// thin: which of these labels (x ascending) to show so that they stand at
// least `gap` apart; the last one, the summit, always stays
export function thin(xs, gap) {
  const keep = [];
  const room = (x) => !keep.length || x - xs[keep[keep.length - 1]] >= gap;
  xs.forEach((x, i) => {
    if (i < xs.length - 1) {
      if (room(x)) keep.push(i);
      return;
    }
    while (!room(x)) keep.pop();
    keep.push(i);
  });
  return keep;
}

// waypoints: points along the route, oldest at the trailhead (index 0),
// newest at the summit. n is how many, evenly spaced with k from `start` to
// 1, or the list of their k (timeline).
export function waypoints(p3, n, start = 0.06) {
  const total = p3[p3.length - 1][3];
  const ks = Array.isArray(n) ? n : null;
  const out = [];
  for (let i = 0; i < (ks ? ks.length : n); i++) {
    const k = ks ? ks[i] : n === 1 ? 1 : start + ((1 - start) * i) / (n - 1);
    const want = k * total;
    let j = 1;
    while (j < p3.length - 1 && p3[j][3] < want) j++;
    const a = p3[j - 1], b = p3[j];
    const t = b[3] > a[3] ? (want - a[3]) / (b[3] - a[3]) : 0;
    out.push({ x: a[0] + (b[0] - a[0]) * t, n: a[1] + (b[1] - a[1]) * t, h: a[2] + (b[2] - a[2]) * t, k, dir: [b[0] - a[0], b[1] - a[1]] });
  }
  return out;
}

// profile: SVG path data of elevation along the route in a w x h box, with
// the x of each waypoint, for the elevation strip
export function profile(p3, wps, w, h, pad = 4) {
  const total = p3[p3.length - 1][3];
  const hs = p3.map((p) => p[2]);
  const lo = Math.min(...hs), hi = Math.max(...hs);
  const X = (d) => pad + (d / total) * (w - 2 * pad);
  const Y = (v) => h - pad - ((v - lo) / (hi - lo || 1)) * (h - 2 * pad);
  const step = Math.max(1, Math.floor(p3.length / 240));
  let dpath = "";
  for (let i = 0; i < p3.length; i += step) dpath += (i ? "L" : "M") + X(p3[i][3]).toFixed(1) + " " + Y(p3[i][2]).toFixed(1);
  const end = p3[p3.length - 1];
  dpath += "L" + X(end[3]).toFixed(1) + " " + Y(end[2]).toFixed(1);
  return { d: dpath, points: wps.map((p) => ({ x: X(p.k * total), y: Y(p.h) })) };
}
