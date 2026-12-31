import { describe, expect, it } from "vitest";
import { between, carried, cloudLight, cloudSource, decodeClouds, HEIGHT_KM, nearest, landIn, overLow, seen, skyCover, skyFor, openUp, overLand, tauOf, sunNear, under, within } from "../../../blog/public/js/terrain/clouds.js";
import { resolveSky, dirFrom, PRESETS } from "../../../blog/public/js/terrain/light.js";
import { createAtmosphere } from "../../../blog/public/js/terrain/sky.js";
import { skyState } from "../../../blog/public/js/terrain/astro.js";
import { gridBody, layer } from "./cloudgrid.js";

const T = Date.parse("2026-12-28T22:46:00Z");
const lightAt = (ms) => {
  const sky = skyState(ms);
  return createAtmosphere()(resolveSky(sky, 0, 0), sky.sun, 0, dirFrom(PRESETS.dusk.az, PRESETS.dusk.alt), false, undefined);
};
const lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];

describe("the cloud grid", () => {
  it("reads heights, bases and depth back as the server measured them", () => {
    // heights come at half the size and are smoothed back between
    const up = (x, y) => [10 + (x - y) / 5 - 2, 10 + (x - y) / 5, x > 3 ? 0.5 * (1 + y) : 0];
    const d = decodeClouds(gridBody({ up, low: [3, 4.5, 20] }));
    expect(d.time).toBe(T);
    for (const [x, y] of [[4, 1], [6, 6], [5, 2]]) {
      const i = (y * 8 + x) * 4;
      expect(Math.abs((d.upper.px[i] / 255) * HEIGHT_KM - (10 + (x - y) / 5))).toBeLessThan(0.3);
      expect(tauOf(d.upper.px[i + 2]) / (0.5 * (1 + y))).toBeCloseTo(1, 0);
    }
    expect(d.upper.px[2]).toBe(0);
    expect((d.lower.px[1] / 255) * HEIGHT_KM).toBeCloseTo(3, 0);
    expect(d.lower.span[0]).toBeCloseTo(3, 0);
    expect(d.lower.span[1]).toBeCloseTo(4.5, 0);
    expect(d.lower.from).toBe("KBDN");
    expect(d.upper.from).toBe("");
  });
  it("takes nothing it cannot use", () => {
    const bad = [null, new ArrayBuffer(4), gridBody({ cut: 1 }), gridBody({ head: { v: 2 } }), gridBody({ head: { n: 7 } }), gridBody({ head: { half: 5 } }), gridBody({ head: { warp: 0 } }), gridBody({ head: { mid: [1] } }), gridBody({ head: { cover: 2 } }), gridBody({ head: { time: "soon" } }), gridBody({ head: { upper: null } }), gridBody({ head: { lower: layer({ wind: [900, 0] }) } }), gridBody({ head: { lower: layer({ ice: "all" }) } })];
    for (const b of bad) expect(decodeClouds(b)).toBeNull();
    const magic = gridBody();
    new Uint8Array(magic)[0] = 0;
    expect(decodeClouds(magic)).toBeNull();
    const text = gridBody();
    new Uint8Array(text)[8] = 1;
    expect(decodeClouds(text)).toBeNull();
  });
  it("carries a layer with its wind for twenty minutes at most, and leaves a standing wave where it is", () => {
    const wind = [20, 0];
    expect(carried(layer({ wind }), 600)[0]).toBeCloseTo(12, 5);
    expect(carried(layer({ wind }), 1e6)[0]).toBeCloseTo(24, 5);
    expect(carried(layer({ wind }), -600)[0]).toBeCloseTo(-12, 5);
    expect(carried(layer({ wind, wave: 1 }), 600)[0]).toBeLessThan(2);
    expect(carried(layer({ wind, wave: 1, ice: 1 }), 600)[0]).toBeGreaterThan(carried(layer({ wind, wave: 1 }), 600)[0]);
  });
  it("puts no part of a cloud under the land", () => {
    const at = [];
    const free = decodeClouds(gridBody({ low: [0.5, 2, 9] })), over = decodeClouds(gridBody({ low: [0.5, 2, 9] }), (x, n) => { at.push([x, n]); return n > 0 ? 1250 : null; });
    const base = (d, i) => (d.lower.px[i * 4 + 1] / 255) * HEIGHT_KM;
    const last = free.n * free.n - 1;
    expect(base(free, 0)).toBeLessThan(0.6);
    expect(base(over, last)).toBe(base(free, last));
    expect(base(over, 0)).toBeCloseTo(1.25, 1);
    // north-west corner first, in local km
    expect(at[0][0]).toBeLessThan(at[1][0]);
    expect(at[0][1]).toBeGreaterThan(at[at.length - 1][1]);
    expect(decodeClouds(gridBody({ low: [0.5, 2, 9] }), () => 4000).lower.px[1]).toBe(free.lower.px[0] - 1);
  });
  it("tells a shot what cloud lies under its camera", () => {
    const shot = { eye: [10, 0, 4], look: [0, 0, 1] };
    const sky = (o) => skyFor(decodeClouds(gridBody(o)));
    const low = sky({ low: [2.05, 2.6, 6] })(shot);
    expect(low.baseKm).toBeGreaterThan(1.9);
    expect(low.baseKm).toBeLessThan(2.1);
    expect(low.over(5, 0)).toBeGreaterThan(0.95);
    // a thin veil, high cloud and a camera under the base leave the shot alone
    expect(sky({ low: [2, 2.6, 0.5] })(shot)).toBeNull();
    expect(sky({ up: [7, 9, 3] })(shot)).toBeNull();
    expect(sky({ low: [2, 2.6, 6] })({ ...shot, eye: [10, 0, 1.5] })).toBeNull();
    // two decks: under both; a patch far down at one end does not count
    const both = (low) => sky({ n: 64, up: [3, 3.6, 6], low })({ eye: [-60, 0, 4], look: [60, 0, 1] });
    expect(both(null).baseKm).toBeCloseTo(3, 0);
    expect(both([1.5, 2, 6]).baseKm).toBeLessThan(1.6);
    expect(both((x) => (x >= 46 ? [1.5, 2, 6] : null)).baseKm).toBeGreaterThan(2.8);
    // the marker counts before the look point
    const east = sky({ n: 64, low: (x) => (x >= 40 ? [2, 2.6, 6] : null) });
    expect(east(shot)).toBeNull();
    expect(east({ ...shot, at: [60, 0, 1] })).not.toBeNull();
  });
  // Jan 23, 2026, freezing fog: the page's stops stood inside it and showed nothing
  it("moves a shot that would show only cloud to where land or a summit shows", () => {
    // flat land at 1 km, a mountain of 3.2 km in the west
    const ground = (x, n) => 1000 + 2200 * Math.max(0, 1 - Math.hypot(x + 12, n) / 8), peak = [[-12, 0, 3.2]];
    const grid = (o) => decodeClouds(gridBody({ n: 64, ...o })), keep = (d, s, low = s) => skyFor(d).keep(s, low, ground, peak);
    const shot = { eye: [20, 0, 1.6], look: [-12, 0, 3.5], fov: 30 }, land = (d, s) => landIn(d, s, ground, peak);
    const open = grid({}), fog = grid({ low: [1, 2.5, 15] });
    expect(land(open, shot)).toBeGreaterThan(0.4);
    expect(keep(open, shot)).toBe(shot);
    expect(land(fog, shot)).toBe(0);
    // straight up, over the fog, with the summit where it was in the picture
    const up = keep(fog, shot);
    expect(up.eye.slice(0, 2)).toEqual([20, 0]);
    expect(up.eye[2]).toBeGreaterThan(2.7);
    expect([up.look, up.under]).toEqual([shot.look, 1]);
    expect(land(fog, up)).toBeGreaterThan(0.05);
    // a shot that underClouds has put into the fog starts again from its own place
    expect(keep(fog, { ...shot, eye: [20, 0, 4] }, { ...shot, eye: [20, 0, 1.4] }).eye[2]).toBe(4);
    // a deck over the land: under it, and a marker counts as something to see
    const deck = grid({ low: [2.6, 5.9, 30] }), stop = { eye: [16, 0, 4], look: [6, 0, 1], at: [10, 0, 1], fov: 46 };
    const down = keep(deck, stop);
    expect(down.eye[2]).toBeLessThan(2.4);
    expect(land(deck, down)).toBeGreaterThan(land(deck, { ...down, at: undefined }));
    // cloud to the ground here only: around it, or with the head turned to the summit
    const patch = grid({ low: (x) => (x >= 34 ? [1, 7, 60] : null) });
    expect(land(patch, keep(patch, { eye: [14, 0, 1.6], look: [40, 0, 1.2], fov: 30 }))).toBeGreaterThan(0.15);
    // cloud from the ground up to where no camera goes: as dull as that
    const all = grid({ low: [1, 9, 60] });
    expect(keep(all, shot)).toBe(shot);
    // land it does not know is no land
    expect(landIn(open, shot, () => null, [])).toBe(0);
    expect(skyFor(all).keep(shot, shot, () => null, [])).toBe(shot);
  });
  // Nov 30, 2026, 21:15 UTC: the stop by McKinsey looked down on a deck through which the
  // ground kept a third of its light, and that counted as land: the picture was white
  it("does not count ground seen through a veil that hides half of it", () => {
    const ground = () => 1000, shot = { eye: [20, 0, 4], look: [6, 0, 1], fov: 30 };
    const veil = (tau) => decodeClouds(gridBody({ n: 64, low: [1.5, 2.5, tau] })), keep = (d) => skyFor(d).keep(shot, shot, ground, []);
    const thin = veil(0.2), dense = veil(0.4);
    expect(landIn(thin, shot, ground, [])).toBeGreaterThan(0.6);
    expect(keep(thin)).toBe(shot);
    expect(landIn(dense, shot, ground, [])).toBe(0);
    expect(keep(dense)).not.toBe(shot);
  });
  it("counts how much of the sky over Bend has cloud in it", () => {
    const by = (low) => skyCover(decodeClouds(gridBody({ n: 64, low })));
    expect([by(null), by([3, 4, 9])]).toEqual([0, 1]);
    const west = by((x) => (x < 38 ? [3, 4, 9] : null));
    expect(west).toBeGreaterThan(0.05);
    expect(west).toBeLessThan(0.5);
  });
  it("counts a bank of high cloud that lies low in the west (the recorded 2026-05-25 hour)", () => {
    const d = decodeClouds(gridBody({ n: 64, up: (x) => (x < 28 ? [8, 10, 1] : null) }));
    const eye = [24.3, -1.3, 1.1];
    // nothing hangs above 12 degrees over Bend, so only the low ring sees the bank
    expect(seen(d, eye, [eye[0] - 12 / Math.tan(0.35), eye[1], 13.1])).toBe(1);
    expect(skyCover(d)).toBeGreaterThan(0.1);
    expect(skyCover(d)).toBeLessThan(0.35);
  });
  it("sees through a thin cloud and not through a thick one", () => {
    const by = (tau) => seen(decodeClouds(gridBody({ low: [3, 4, tau] })), [6, 0, 6], [6, 0, 1]);
    expect(by(0)).toBe(1);
    expect(by(0.5)).toBeGreaterThan(0.6);
    expect(by(9)).toBeLessThan(0.01);
    const d = decodeClouds(gridBody({ low: [3, 4, 9] }));
    expect([overLow(d, 6, 0, 3), overLow(d, 6, 0, 5), overLow(decodeClouds(gridBody()), 6, 0, 5)]).toEqual([0, 1, 0]);
  });
  it("knows how far the march may stride through clear air", () => {
    const n = 64, d = decodeClouds(gridBody({ n, low: (x, y) => (x >= 32 && x < 34 && y === 32 ? [2, 3, 9] : null) }));
    const far = nearest(d), at = (x, y) => [far[(y * n + x) * 4] / 4, far[(y * n + x) * 4 + 1] / 4];
    expect(at(32, 32)[1]).toBe(0);
    // no upper cloud anywhere: as far as it can say
    expect(at(5, 5)[0]).toBe(63.75);
    const east = [40, 44, 48].map((x) => at(x, 32)[1]);
    expect(east[0]).toBeGreaterThan(5);
    expect(east[0]).toBeLessThan(east[1]);
    expect(east[1]).toBeLessThan(east[2]);
    // never more than the true way there
    const km = (i) => d.half * Math.sinh((((i + 0.5) / n) * 2 - 1) * d.warp) / Math.sinh(d.warp);
    for (let i = 0; i < n * n; i++) {
      const x = km(i % n), y = km(Math.floor(i / n));
      expect(far[i * 4 + 1] / 4).toBeLessThanOrEqual(Math.min(...[32, 33].map((q) => Math.hypot(x - km(q), y - km(32)))) + 0.13);
    }
  });
  it("goes from one scan to the next", () => {
    const a = decodeClouds(gridBody({ low: [3, 4, 9] }));
    const b = decodeClouds(gridBody({ up: [8, 10, 2], low: [2, 5, 9], time: "2026-12-28T22:51:00Z", head: { cover: 1, lower: layer({ broken: 1, split: 0.5, wind: [30, 5] }) } }));
    expect(between(a, null, T)).toBe(a);
    const m = between(a, b, T + 150000);
    expect(m.k).toBeCloseTo(0.5, 6);
    expect(m.cover).toBeCloseTo(0.75, 6);
    expect(m.lower.wind[0]).toBeCloseTo(20, 6);
    expect(m.upper.any).toBe(true);
    expect(m.lower.span[0]).toBeLessThan(2.2);
    expect(between(a, b, T, 0.25).lower.broken).toBeCloseTo(0.25, 6);
    expect([a.lower.split, between(a, b, T, 0.5).lower.split]).toEqual([0, 0.25]);
    expect(between(a, b, T + 1e9).k).toBe(1);
  });
});

describe("light under and over the clouds", () => {
  const deck = decodeClouds(gridBody({ low: [3, 4.5, 30] }));
  it("knows how much gets through, by the height one looks from", () => {
    const low = overLand(deck, 1.2), top = overLand(deck, 6);
    expect(low.beam).toBeLessThan(0.01);
    expect(low.down).toBeCloseTo(1 / (1 + 0.105 * 30), 1);
    expect(top).toEqual({ down: 1, beam: 1 });
    expect(overLand(decodeClouds(gridBody()))).toEqual({ down: 1, beam: 1 });
    expect(overLand({ ...deck, mid: [9e3, 9e3] })).toEqual({ down: 1, beam: 1 });
    expect(overLand({ ...deck, mid: [9e3, 0] })).toEqual({ down: 1, beam: 1 });
  });
  it("knows when the eye is inside one", () => {
    expect(within(deck, 6, 0, 3.8)).toBe(true);
    expect(within(deck, 6, 0, 1.5)).toBe(false);
    expect(within(deck, 6, 0, 6)).toBe(false);
  });
  it("leaves a clear sky as it is and greys a covered one", () => {
    const L = lightAt(T);
    const clear = under(L, { down: 1, beam: 1 });
    expect(clear.atm.exposure).toBeCloseTo(L.atm.exposure, 6);
    clear.amb.forEach((v, i) => expect(v).toBeCloseTo(L.amb[i], 5));
    clear.zenith.forEach((v, i) => expect(v).toBeCloseTo(L.zenith[i], 5));
    const grey = under(L, overLand(deck, 1.2));
    const spread = (v) => Math.max(...v) / Math.min(...v);
    expect(spread(grey.amb)).toBeLessThan(spread(L.amb));
    expect(grey.fogDir.every((v) => Math.abs(v) < 0.02)).toBe(true);
  });
  it("dims houses and trees by the cloud between them and the sun", () => {
    const L = lightAt(T);
    const open = sunNear({ ...deck, upper: { px: new Uint8Array(deck.upper.px.length) }, lower: { px: new Uint8Array(deck.lower.px.length) } }, 0, 0, L.dir);
    expect(open).toBe(1);
    const k = sunNear(deck, 0, 0, L.dir);
    expect(k).toBeLessThan(0.5);
    const lit = (near) => under(L, { down: 0.6, beam: 0.4, near });
    expect(lum(lit(0).sun)).toBe(0);
    expect(lum(lit(1).sun)).toBeCloseTo(lum(lit(1).sunOpen), 9);
    expect(lum(lit(undefined).sun)).toBeLessThan(lum(lit(1).sun));
  });
  it("lights cloud tops more than bellies, and still from the sun just after sunset below", () => {
    const L = lightAt(T);
    const c = cloudLight(L, 0.3, 0.2);
    expect(lum([c.sun[21], c.sun[22], c.sun[23]])).toBeGreaterThan(lum([c.sun[0], c.sun[1], c.sun[2]]));
    expect(lum(c.ground)).toBeLessThan(lum(c.sky));
    expect(c.murk[3]).toBe(0.2);
    // 0:50 UTC: the sun is about two degrees under Bend's horizon
    const late = cloudLight(lightAt(Date.parse("2026-12-29T00:52:00Z")), 1);
    expect(lum([late.sun[0], late.sun[1], late.sun[2]])).toBe(0);
    expect(lum([late.sun[21], late.sun[22], late.sun[23]])).toBeGreaterThan(0);
    expect(late.sun[21]).toBeGreaterThan(late.sun[23]);
  });
  // Dec 30, 2026, 8:55 PM: ice cloud from end to end and no moon stood there as an
  // even grey, three times as bright as the clear sky beside it
  it("is no brighter than the sky by night without a moon, but a sea of cloud below shows", () => {
    const L = lightAt(Date.parse("2026-12-31T04:55:00Z")), lin = (v) => Math.pow(v, 2.2), face = (c) => lum(c.sky) + (lum(c.sun) * c.dir[1]) / Math.PI;
    expect(L.moon).toBe(0);
    const over = cloudLight(L, 0.3, 0);
    expect(face(over)).toBeGreaterThan(0);
    expect(face(over)).toBeLessThan(1.5 * lin(lum(L.horizon)));
    expect(face(cloudLight(L, 0.3, 0, 1))).toBeGreaterThan(5 * face(over));
    // the moon two days after it was full
    const full = lightAt(Date.parse("2026-12-26T08:00:00Z"));
    expect(full.moon).toBeGreaterThan(0.6);
    expect(face(cloudLight(full, 0.3, 0))).toBeGreaterThan(5 * face(over));
  });
  it("takes the moon at night", () => {
    const L = lightAt(Date.parse("2026-12-28T08:00:00Z"));
    expect(L.atm).toBeUndefined();
    const c = cloudLight(L, 1);
    expect(c.exposure).toBe(1);
    expect(c.dir).toBe(L.dir);
    expect(openUp(L, { down: 0.3, beam: 0 })).toBe(1);
    expect(under({ ...L, fogDir: undefined }, { down: 0.3, beam: 0 }).atm).toBeUndefined();
  });
});

describe("the shaders", () => {
  it("come one by one, the march with its number of steps", () => {
    for (const n of ["noise", "fine", "detail", "light", "shade", "depth", "over"]) expect(cloudSource(n).fs).toContain("void main()");
    expect(cloudSource("march", 40, 1).fs).toContain("#define STEPS 40\n#define NEAR 1\n");
    expect(cloudSource("march").fs).toContain("#define STEPS 110");
  });
});

describe("what the clouds hide", () => {
  const d = decodeClouds(gridBody({ low: [2.5, 3.4, 20] }));
  it("loses a summit in the layer, not one under it or before a thin veil", () => {
    expect(seen(d, [9, 0, 1.6], [-20, 0, 3.1])).toBeLessThan(0.1);
    expect(seen(d, [9, 0, 1.6], [-20, 0, 2.3])).toBe(1);
    expect(seen(decodeClouds(gridBody({ low: [2.5, 3.4, 0.1] })), [9, 0, 1.6], [-20, 0, 3.1])).toBeGreaterThan(0.3);
  });
  it("is brown in smoke, not snow white", () => {
    const L = lightAt(Date.parse("2026-08-01T00:15:00Z")), a = cloudLight(L, 1), b = cloudLight({ ...L, smoke: 0.9 }, 1);
    expect(b.sun[2] / a.sun[2]).toBeLessThan(0.4);
    expect(b.sun[0] / b.sun[2]).toBeGreaterThan((1.8 * a.sun[0]) / a.sun[2]);
  });
});
