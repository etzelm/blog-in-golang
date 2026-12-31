import { describe, it, expect } from "vitest";
import { solve, geometry, preferredTiers, covered, priorityOf, PRIORITY } from "../../../blog/public/js/terrain/labelsolve.js";
import HERO from "./fixtures/labels-hero.json";

// real hero inputs per viewport: dot projections, measured label boxes and
// keep-out rectangles, read from the solver input of the live page
// (world state labelInput) in headless Chrome
const GAP = 6;

const hit = (a, b, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
const seg = (l) => ({ x: l.x, y: l.y0, w: 0, h: l.y1 - l.y0 });

// every rule the layout promises, checked on any result
function expectClean(res, input) {
  const { items, keepOut = [], view } = input;
  const shown = res.labels.map((l, i) => ({ l, it: items[i] })).filter((p) => p.l.shown);
  for (const { l } of shown) {
    expect(l.box.x).toBeGreaterThanOrEqual(0);
    expect(l.box.y).toBeGreaterThanOrEqual(0);
    expect(l.box.x + l.box.w).toBeLessThanOrEqual(view.w);
    expect(l.box.y + l.box.h).toBeLessThanOrEqual(view.h);
    for (const k of keepOut) expect(hit(l.box, k), `${l.id} vs keep-out`).toBe(false);
    expect(l.leader.y1).toBeGreaterThanOrEqual(l.leader.y0);
  }
  for (const a of shown) {
    for (const b of shown) {
      if (a === b) continue;
      expect(hit(a.l.box, b.l.box, GAP), `${a.it.name} vs ${b.it.name}`).toBe(false);
      expect(hit(seg(a.l.leader), b.l.box), `leader ${a.it.name} through ${b.it.name}`).toBe(false);
      // the label of the left dot stays left, so leaders never cross labels
      if (a.it.x < b.it.x) expect(a.l.box.x + a.l.box.w / 2).toBeLessThanOrEqual(b.l.box.x + b.l.box.w / 2);
      // no label hides another summit dot
      expect(a.l.box.x < b.it.x && b.it.x < a.l.box.x + a.l.box.w && a.l.box.y < b.it.y && b.it.y < a.l.box.y + a.l.box.h).toBe(false);
    }
  }
  return shown;
}

const item = (id, x, y, o = {}) => ({ id, name: id, x, y, depth: o.depth ?? x, prio: o.prio ?? 0, w: o.w ?? 100, h: o.h ?? 38, cw: o.cw ?? 90, ch: o.ch ?? 21 });

describe("label solver", () => {
  describe("real hero projections", () => {
    for (const vp of ["1200x775", "1440x900", "1920x1080"]) {
      it(`places all six summits on wide screens without overlap (${vp})`, () => {
        const input = HERO[vp];
        const res = solve(input.items, input);
        const shown = expectClean(res, input);
        expect(res.compact).toBe(false);
        expect(shown.map((s) => s.it.name).sort()).toEqual([...PRIORITY].sort());
        // labels sit above their summits here: the hero framing leaves room
        expect(shown.every((s) => s.l.dir === "up")).toBe(true);
      });
    }

    it("separates Middle and North Sister at 1200x775 (the reported case)", () => {
      const input = HERO["1200x775"];
      const res = solve(input.items, input);
      const by = (n) => res.labels[input.items.findIndex((i) => i.name === n)];
      const mid = by("Middle Sister"), north = by("North Sister");
      expect(mid.shown && north.shown).toBe(true);
      expect(hit(mid.box, north.box, 8)).toBe(false);
    });

    it("puts the farther peak of a crowded pair higher (taller leader on a shared row)", () => {
      for (const vp of ["1200x775", "1440x900", "1920x1080"]) {
        const input = HERO[vp];
        const res = solve(input.items, input);
        const s = res.labels.map((l, i) => ({ l, it: input.items[i] }));
        for (const a of s) {
          for (const b of s) {
            const crowded = Math.abs(a.it.x - b.it.x) < (a.it.w + b.it.w) / 2 + 8;
            if (a !== b && crowded && a.it.depth < b.it.depth && a.l.side === "c" && b.l.side === "c") {
              expect(b.l.box.y, `${b.it.name} over ${a.it.name} at ${vp}`).toBeLessThan(a.l.box.y);
              if (Math.abs(a.it.y - b.it.y) < 4) expect(b.l.leader.y1 - b.l.leader.y0).toBeGreaterThan(a.l.leader.y1 - a.l.leader.y0);
            }
          }
        }
      }
    });

    it("keeps South Sister on a phone and tucks the rest by priority (390x844)", () => {
      const input = HERO["390x844"];
      const res = solve(input.items, input);
      const shown = expectClean(res, input);
      expect(shown.map((s) => s.it.name)).toContain("South Sister");
      expect(res.labels.some((l) => !l.shown)).toBe(true);
    });

    it("stays clean on the narrowest phone (360x800)", () => {
      const input = HERO["360x800"];
      expectClean(solve(input.items, input), input);
    });

    it("holds its layout while the camera drifts a pixel (hysteresis)", () => {
      for (const vp of Object.keys(HERO)) {
        const input = HERO[vp];
        const a = solve(input.items, input);
        const moved = input.items.map((i) => ({ ...i, x: i.x + 1, y: i.y - 1 }));
        const b = solve(moved, { ...input, prev: a });
        expect(b.compact).toBe(a.compact);
        expect(b.labels.map((l) => [l.shown, l.tier, l.side, l.dir])).toEqual(a.labels.map((l) => [l.shown, l.tier, l.side, l.dir]));
      }
    });
  });

  describe("synthetic worst cases", () => {
    it("lays out all six peaks inside 100 px in tiers with no overlap", () => {
      const names = PRIORITY;
      const items = names.map((n, i) => item(n, 450 + i * 20, 500 - (i % 2) * 6, { depth: i, prio: priorityOf(n), w: 104, cw: 96 }));
      const input = { items, view: { w: 1000, h: 800 }, keepOut: [{ x: 0, y: 0, w: 1000, h: 57 }] };
      const res = solve(items, input);
      const shown = expectClean(res, input);
      expect(shown.length).toBeGreaterThanOrEqual(3);
      expect(shown.map((s) => s.it.name)).toContain("South Sister");
      expect(new Set(shown.map((s) => s.l.tier)).size).toBeGreaterThan(1);
    });

    it("hides labels wider than the viewport instead of overflowing", () => {
      const items = [item("a", 150, 300, { w: 400, cw: 380 })];
      const res = solve(items, { items, view: { w: 300, h: 400 } });
      expect(res).toEqual({ compact: false, labels: [expect.objectContaining({ id: "a", shown: false, tier: 0, side: "c", dir: "up" })] });
    });

    it("keeps the names off the route's markers", () => {
      const items = [item("a", 200, 200)], view = { w: 600, h: 400 };
      const free = solve(items, { view }).labels[0].box, dot = { x: free.x + 12, y: free.y + free.h / 2 };
      const l = solve(items, { view, dots: [dot] }).labels[0];
      expect(l.shown).toBe(true);
      expect(dot.x > l.box.x && dot.x < l.box.x + l.box.w && dot.y > l.box.y && dot.y < l.box.y + l.box.h).toBe(false);
    });

    it("drops the elevation line before hiding anything", () => {
      // 50 px of sky: the two-line label does not fit, the one-line label does
      const items = [item("a", 200, 115), item("b", 400, 115, { prio: 1 })];
      const input = { items, view: { w: 600, h: 200 }, keepOut: [{ x: 0, y: 0, w: 600, h: 60 }, { x: 0, y: 140, w: 600, h: 60 }] };
      const res = solve(items, input);
      expect(res.compact).toBe(true);
      expect(res.labels.every((l) => l.shown && l.box.h === 21)).toBe(true);
      expectClean(res, input);
    });

    it("hides by priority when even one-line labels collide", () => {
      const items = [item("low", 300, 120, { prio: 5, depth: 1 }), item("top", 310, 120, { prio: 0, depth: 2 })];
      const input = { items, view: { w: 400, h: 200 }, keepOut: [{ x: 0, y: 0, w: 400, h: 70 }, { x: 0, y: 140, w: 400, h: 60 }] };
      const res = solve(items, input);
      expect(res.labels.map((l) => [l.id, l.shown])).toEqual([["low", false], ["top", true]]);
      expect(res.compact).toBe(true);
    });

    it("hangs a label below its dot when the sky above is taken", () => {
      const items = [item("a", 200, 100)];
      const input = { items, view: { w: 400, h: 300 }, keepOut: [{ x: 0, y: 0, w: 400, h: 90 }] };
      const res = solve(items, input);
      expect(res.labels[0]).toMatchObject({ shown: true, dir: "down", side: "c" });
      expect(res.labels[0].box.y).toBe(114);
      expect(res.labels[0].leader).toEqual({ x: 200, y0: 106, y1: 114 });
      expectClean(res, input);
    });

    it("lets the top priority label go first when the near-first order paints itself into a corner", () => {
      // one row of sky; near-first puts the near label centred and blocks the
      // far one, priority-first leaves room for both
      const items = [item("near", 120, 150, { depth: 1, prio: 3, h: 20, ch: 20 }), item("far", 200, 150, { depth: 2, prio: 0, h: 20, ch: 20 })];
      const input = { items, view: { w: 260, h: 200 }, keepOut: [{ x: 0, y: 0, w: 260, h: 100 }, { x: 0, y: 160, w: 260, h: 40 }] };
      const res = solve(items, input);
      expect(res.labels.map((l) => [l.id, l.shown, l.side])).toEqual([["near", true, "l"], ["far", true, "c"]]);
      expectClean(res, input);
    });

    it("needs a wider gap before a hidden label comes back or the elevation line returns", () => {
      // two centred labels 12 px apart and no other slot: they fit with the
      // 8 px gap but not with the 6 px hysteresis margin on top
      const items = [item("a", 58, 300, { prio: 0, cw: 100 }), item("b", 170, 300, { prio: 1, cw: 100 })];
      const input = { items, view: { w: 230, h: 360 }, keepOut: [{ x: 0, y: 0, w: 230, h: 200 }, { x: 0, y: 320, w: 230, h: 40 }], tiers: 1 };
      const fresh = solve(items, input);
      expect(fresh.labels.map((l) => l.shown)).toEqual([true, true]);
      const wasHidden = { compact: false, labels: [{ id: "a", shown: true, tier: 0, side: "c", dir: "up" }, { id: "b", shown: false }] };
      expect(solve(items, { ...input, prev: wasHidden }).labels.map((l) => l.shown)).toEqual([true, false]);
      const wasCompact = { compact: true, labels: [{ id: "a", shown: true, tier: 0, side: "c", dir: "up" }, { id: "b", shown: true, tier: 0, side: "c", dir: "up" }] };
      expect(solve(items, { ...input, prev: wasCompact }).compact).toBe(true);
    });

    it("sets aside a label with no room of its own before hiding one by priority", () => {
      // "edge" (top priority) sits on the screen edge; "mid" fits next to "near"
      const items = [item("near", 200, 200, { prio: 2 }), item("mid", 330, 200, { prio: 4 }), item("edge", 398, 200, { prio: 0 })];
      const input = { items, view: { w: 400, h: 300 } };
      const res = solve(items, input);
      expect(res.labels.map((l) => [l.id, l.shown])).toEqual([["near", true], ["mid", true], ["edge", false]]);
      expect(res.compact).toBe(false);
      expectClean(res, input);
    });

    it("orders labels at the same distance left to right", () => {
      const items = [item("b", 300, 200, { depth: 5 }), item("a", 100, 200, { depth: 5 })];
      const input = { items, view: { w: 400, h: 300 } };
      const res = solve(items, input);
      expect(res.labels.map((l) => [l.id, l.shown, l.tier])).toEqual([["b", true, 0], ["a", true, 0]]);
      expectClean(res, input);
    });

    it("gives a tucked label a place of its own on screen, off the card, for a tap", () => {
      // upright phone: the dot at the left edge between the card and the readings
      const items = [item("edge", 20, 692, { w: 113, cw: 99, ch: 23 })];
      const input = { items, view: { w: 390, h: 844 }, keepOut: [{ x: 0, y: 0, w: 390, h: 666 }, { x: 0, y: 733, w: 390, h: 111 }] };
      const l = solve(items, input).labels[0];
      expect(l).toMatchObject({ shown: false, compact: true, dir: "down", side: "r" });
      expect(l.box.x).toBeGreaterThanOrEqual(8);
      for (const k of input.keepOut) expect(hit(l.box, k)).toBe(false);
    });

    it("keeps both lines of a tucked label when they fit on their own", () => {
      const items = [item("a", 58, 300, { prio: 0, cw: 100 }), item("b", 170, 300, { prio: 1, cw: 100 })];
      const input = { items, view: { w: 230, h: 360 }, keepOut: [{ x: 0, y: 0, w: 230, h: 200 }, { x: 0, y: 320, w: 230, h: 40 }], tiers: 1 };
      const prev = { compact: false, labels: [{ id: "a", shown: true, tier: 0, side: "c", dir: "up" }, { id: "b", shown: false }] };
      const b = solve(items, { ...input, prev }).labels[1];
      expect(b).toMatchObject({ shown: false, compact: false, dir: "up" });
      expect(b.box.h).toBe(38);
      expect(b.box.x + b.box.w).toBeLessThanOrEqual(230);
    });

    it("keeps a tucked label with no room at all inside the screen, where it covers the least", () => {
      // nothing to avoid: centred above the dot, pushed in from the edge
      const items = [item("a", 290, 200)];
      expect(solve(items, { items, view: { w: 300, h: 400 }, dots: [{ x: 290, y: 150 }, { x: 290, y: 250 }] }).labels[0]).toMatchObject({ shown: false, compact: false, side: "c", dir: "up", box: { x: 192, w: 100 } });
      // a card above and a low bar under the dot: one line, below, over the bar
      const input = { items, view: { w: 300, h: 400 }, keepOut: [{ x: 0, y: 0, w: 300, h: 195 }, { x: 0, y: 230, w: 300, h: 170 }] };
      expect(solve(items, input).labels[0]).toMatchObject({ shown: false, compact: true, dir: "down", box: { x: 202, y: 214, w: 90 } });
    });

    it("returns nothing to show for no items", () => {
      expect(solve([], { view: { w: 100, h: 100 } })).toEqual({ compact: false, labels: [] });
    });
  });

  describe("helpers", () => {
    const o = { lead: 14, gap: 8, hook: 10, dotR: 6 };
    it("builds boxes and leaders for each side and direction", () => {
      const it0 = item("a", 100, 200);
      expect(geometry(it0, 0, "c", false, o)).toEqual({ box: { x: 50, y: 148, w: 100, h: 38 }, leader: { x: 100, y0: 186, y1: 194 } });
      expect(geometry(it0, 1, "r", false, o).box).toEqual({ x: 90, y: 102, w: 100, h: 38 });
      expect(geometry(it0, 0, "l", true, o).box).toEqual({ x: 20, y: 165, w: 90, h: 21 });
      expect(geometry(it0, 1, "c", true, o, "down")).toEqual({ box: { x: 55, y: 243, w: 90, h: 21 }, leader: { x: 100, y0: 206, y1: 243 } });
    });

    it("prefers a higher tier for each nearer label in the way", () => {
      const items = [item("a", 100, 0, { depth: 1 }), item("b", 150, 0, { depth: 2 }), item("c", 160, 0, { depth: 3 }), item("d", 600, 0, { depth: 0 }), item("e", 620, 0, { depth: 0 })];
      expect([...preferredTiers(items, false, 8)]).toEqual([["a", 0], ["b", 1], ["c", 2], ["d", 0], ["e", 1]]);
      // equal depth: the left one counts as nearer; compact widths are used
      const tie = preferredTiers([item("a", 0, 0), item("b", 85, 0, { depth: 0 })], true, 0);
      expect([tie.get("a"), tie.get("b")]).toEqual([0, 1]);
    });

    it("finds dots under a panel", () => {
      const r = [{ x: 10, y: 10, w: 100, h: 50 }];
      expect(covered({ x: 50, y: 30 }, r)).toBe(true);
      expect(covered({ x: 50, y: 70 }, r)).toBe(false);
      expect(covered({ x: 50, y: 30 }, [])).toBe(false);
      // a ring is drawn around the dot: half of it would stick out
      expect(covered({ x: 114, y: 30 }, r)).toBe(false);
      expect(covered({ x: 114, y: 30 }, r, 8)).toBe(true);
    });

    it("ranks peaks for crowded views, unknown names last", () => {
      expect(PRIORITY).toEqual(["South Sister", "Mount Bachelor", "Broken Top", "North Sister", "Middle Sister", "Tumalo Mountain"]);
      expect(priorityOf("South Sister")).toBe(0);
      expect(priorityOf("Tumalo Mountain")).toBe(5);
      expect(priorityOf("Pilot Butte")).toBe(6);
    });
  });
});
