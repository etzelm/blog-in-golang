// Collision-free peak labels. Pure: screen points and measured label sizes in,
// one placement per label out. Each label sits on a vertical leader from its
// summit dot, in a tier (how far) and on a side (centred, or to the right or
// left of the leader). Labels go above the dot; below is the costlier fallback
// for a range drawn right under a panel. Nearer peaks are placed first, so the farther peak of a
// crowded pair gets the taller leader. Left to right order of the labels
// follows the dots, so leaders never run through a neighbour. When the set does
// not fit, the elevation line goes first (compact), then labels are hidden by
// priority; a hidden label keeps its dot and shows on hover, tap or focus.

// which labels survive when the view is crowded, most important first
export const PRIORITY = ["South Sister", "Mount Bachelor", "Broken Top", "North Sister", "Middle Sister", "Tumalo Mountain"];
export const priorityOf = (name) => {
  const i = PRIORITY.indexOf(name);
  return i < 0 ? PRIORITY.length : i;
};

const SIDES = ["c", "r", "l"];
const SIDE_COST = { c: 0, r: 3, l: 3 };
const DIRS = ["up", "down"];

const hit = (a, b, pad) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
const inside = (b, v, m) => b.x >= m && b.y >= m && b.x + b.w <= v.w - m && b.y + b.h <= v.h - m;
const centre = (b) => b.x + b.w / 2;
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

// box and leader for one option; the leader runs from the dot's edge to the
// near edge of the box (y0 is its top end, y1 its bottom end)
export function geometry(it, tier, side, compact, o, dir = "up") {
  const w = compact ? it.cw : it.w;
  const h = compact ? it.ch : it.h;
  const x = side === "c" ? it.x - w / 2 : side === "r" ? it.x - o.hook : it.x - w + o.hook;
  const reach = o.lead + tier * (h + o.gap);
  if (dir === "down") return { box: { x, y: it.y + reach, w, h }, leader: { x: it.x, y0: it.y + o.dotR, y1: it.y + reach } };
  return { box: { x, y: it.y - reach - h, w, h }, leader: { x: it.x, y0: it.y - reach, y1: it.y - o.dotR } };
}

// preferred tier: how many nearer labels would collide with this one if both
// sat centred on the same row
export function preferredTiers(items, compact, gap) {
  const pref = new Map();
  for (const a of items) {
    const wa = compact ? a.cw : a.w;
    let n = 0;
    for (const b of items) {
      if (b === a || b.depth > a.depth || (b.depth === a.depth && b.x >= a.x)) continue;
      const wb = compact ? b.cw : b.w;
      if (Math.abs(a.x - b.x) < (wa + wb) / 2 + gap) n++;
    }
    pref.set(a.id, n);
  }
  return pref;
}

function fits(it, g, placed, set, o, pad) {
  const { box, leader } = g;
  if (!inside(box, o.view, o.margin)) return false;
  for (const k of o.keepOut) if (hit(box, k, pad)) return false;
  // nor the route's markers
  for (const d of o.dots) if (hit(box, { x: d.x - o.dotR, y: d.y - o.dotR, w: 2 * o.dotR, h: 2 * o.dotR }, pad / 2)) return false;
  // the box may not cover any other dot in play
  for (const d of set) {
    if (d !== it && hit(box, { x: d.x - o.dotR, y: d.y - o.dotR, w: 2 * o.dotR, h: 2 * o.dotR }, pad / 2)) return false;
  }
  const seg = (l) => ({ x: l.x, y: l.y0, w: 0, h: Math.max(0, l.y1 - l.y0) });
  for (const p of placed) {
    if (hit(box, p.box, pad)) return false;
    if (hit(seg(leader), p.box, pad / 2) || hit(box, seg(p.leader), pad / 2)) return false;
    // order: the label of the left dot stays left
    if ((it.x - p.it.x) * (centre(box) - centre(p.box)) < 0) return false;
  }
  return true;
}

// a dot under a panel or the nav is not drawn at all
// (room: nor one this close to it)
export const covered = (it, rects, room = 0) => rects.some((r) => it.x >= r.x - room && it.x <= r.x + r.w + room && it.y >= r.y - room && it.y <= r.y + r.h + room);

// nearest first gives the farther peak of a pair the taller leader; when that
// greedy order paints itself into a corner, priority order gets a second go
const BY_DEPTH = (a, b) => a.depth - b.depth || a.x - b.x;
const BY_PRIO = (a, b) => a.prio - b.prio;

function attempt(set, compact, o, prev, pad) {
  return place(set, compact, o, prev, pad, BY_DEPTH) || place(set, compact, o, prev, pad, BY_PRIO);
}

function place(set, compact, o, prev, pad, by) {
  const pref = preferredTiers(set, compact, o.gap);
  const order = [...set].sort(by);
  const placed = [];
  for (const it of order) {
    const was = prev.get(it.id);
    let best = null;
    for (const dir of DIRS) {
      for (let tier = 0; tier < o.tiers; tier++) {
        for (const side of SIDES) {
          const g = geometry(it, tier, side, compact, o, dir);
          if (!fits(it, g, placed, set, o, pad)) continue;
          let cost = Math.abs(tier - pref.get(it.id)) * 10 + tier + SIDE_COST[side] + (dir === "down" ? o.down : 0);
          if (was && was.shown && (was.tier !== tier || was.side !== side || was.dir !== dir)) cost += o.hysteresis;
          if (!best || cost < best.cost) best = { it, tier, side, dir, cost, ...g };
        }
      }
    }
    if (!best) return null;
    placed.push(best);
  }
  return placed;
}

const DEFAULTS = { gap: 8, lead: 14, dotR: 6, hook: 10, tiers: 4, margin: 8, hysteresis: 6, stick: 6, down: 25 };

// items: [{ id, x, y, depth, prio, w, h, cw, ch }] (prio 0 = keep longest)
// opts: { view: { w, h }, keepOut: [{ x, y, w, h }], dots: [{ x, y }] (other markers to keep free), prev: last result }
// returns { compact, labels: [{ id, shown, tier, side, dir, box, leader }] } in item order
export function solve(items, opts) {
  const o = { ...DEFAULTS, keepOut: [], dots: [], ...opts };
  const prevList = (o.prev && o.prev.labels) || [];
  const prev = new Map(prevList.map((l) => [l.id, l]));
  const prevCompact = !!(o.prev && o.prev.compact);
  // a label with no room even on its own (a dot at the screen edge) is out
  // first, so it cannot cost a label that fits its place
  let active = items.filter((it) => place([it], true, o, prev, o.gap, BY_PRIO)).sort(BY_PRIO);
  let placed = null;
  let compact = false;
  while (active.length) {
    // a state better than last frame's must clear a wider gap, so a label on
    // the edge does not flicker between states while the camera moves
    const gained = active.some((it) => prevList.length && !(prev.get(it.id) || {}).shown);
    const stick = gained ? o.stick : 0;
    // once the elevation line is dropped it stays dropped while labels are hidden
    placed = compact ? null : attempt(active, false, o, prev, o.gap + (prevCompact ? o.stick : 0) + stick);
    if (!placed) {
      placed = attempt(active, true, o, prev, o.gap + stick);
      compact = true;
    }
    if (placed) break;
    active = active.slice(0, -1);
  }
  const by = new Map((placed || []).map((p) => [p.it.id, p]));
  const labels = items.map((it) => {
    const p = by.get(it.id);
    if (p) return { id: it.id, shown: true, tier: p.tier, side: p.side, dir: p.dir, box: p.box, leader: p.leader };
    // a tucked label shows on tap or focus, over the others: it gets a place of
    // its own, on one line if two do not fit, else it is kept inside the screen
    const full = place([it], false, o, prev, 0, BY_PRIO);
    const own = full || place([it], true, o, prev, 0, BY_PRIO);
    if (own) return { id: it.id, shown: false, compact: !full, tier: own[0].tier, side: own[0].side, dir: own[0].dir, box: own[0].box, leader: own[0].leader };
    let low = null;
    for (const compact of [false, true]) {
      for (const dir of DIRS) {
        for (const side of SIDES) {
          const g = geometry(it, 0, side, compact, o, dir);
          g.box.x = Math.max(o.margin, Math.min(g.box.x, o.view.w - o.margin - g.box.w));
          const cost = o.keepOut.reduce((s, k) => s + overlap(g.box, k), 0);
          if (!low || cost < low.cost) low = { cost, compact, dir, side, ...g };
        }
      }
    }
    return { id: it.id, shown: false, compact: low.compact, tier: 0, side: low.side, dir: low.dir, box: low.box, leader: low.leader };
  });
  return { compact: !!placed && compact, labels };
}
