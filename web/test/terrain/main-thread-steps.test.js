import { describe, expect, it, vi } from "vitest";
import * as lib from "../../../blog/public/js/terrain/clouds.js";
import * as A from "../../../blog/public/js/terrain/sky.js";
import { createFeed, SLICE_MS } from "../../../blog/public/js/terrain/cloudfeed.js";
import { gridBody } from "./cloudgrid.js";

// a cloud pattern that varies over the grid, so every step has work to do
const patchy = (x, y) => ((x * 7 + y * 3) % 5 ? [3, 4 + (x % 3), 2 + (y % 4)] : null);
const count = (it) => {
  let n = 0, s = it.next();
  while (!s.done) n++, s = it.next();
  return [n, s.value];
};

describe("work that runs in steps between frames", () => {
  it("decodes a grid in steps to the same textures", () => {
    const body = gridBody({ n: 64, up: patchy, low: [2, 3, 1] });
    const ground = (x, y) => 1000 + 10 * x - y;
    const [pauses, d] = count(lib.decodingClouds(body, ground));
    // a pause every 8 rows of each layer
    expect(pauses).toBe(16);
    const once = lib.decodeClouds(body, ground);
    expect(d.upper.px).toEqual(once.upper.px);
    expect(d.lower.px).toEqual(once.lower.px);
    expect(d.upper.span).toEqual(once.upper.span);
    expect(count(lib.decodingClouds(new ArrayBuffer(4)))).toEqual([0, null]);
  });

  it("finds the distance to cloud in steps, the same as at once", () => {
    const d = lib.decodeClouds(gridBody({ n: 64, up: patchy, low: (x) => (x > 40 ? [2, 3, 1] : null) }));
    const [pauses, near] = count(lib.nearing(d));
    // two layers, two sweeps, 64 rows each: a pause every 8 rows
    expect(pauses).toBe(32);
    expect(near).toEqual(lib.nearest(d));
  });

  it("bakes the sky table in steps to the same numbers", () => {
    const [pauses, t] = count(A.baking(20, 8, 12, 8, 4));
    expect(pauses).toBe(2);
    expect(t.data).toEqual(A.bake(20, 8, 12, 8).data);
    expect(count(A.baking(20, 8, 12, 8))[0]).toBe(0);
  });
});

describe("the sky's slow motion", () => {
  const light = () => ({ zenith: [0.25, 0.45, 0.85], horizon: [0.7, 0.8, 0.9], fog: [0.7, 0.75, 0.8], sunK: 1 });
  const dusk = [0, 0.2, -1];
  const sun = (alt) => ({ alt, az: 180 });

  // the sun drifts from 30 degrees to just short of a step; later queues the
  // page's timer tasks for the test to run
  const settled = (low = false) => {
    const tasks = [];
    const sky = A.createAtmosphere({ later: (f, ms) => tasks.push([f, ms]) });
    const first = sky(light(), sun(30), 0, dusk, low, 0).atm.table;
    for (let a = 29.95; a > 29.76; a -= 0.05) expect(sky(light(), sun(a), 0, dusk, low, (30 - a) * 240000).atm.table).toBe(first);
    expect(tasks).toHaveLength(0);
    const run = () => { let n = 0; while (tasks.length) tasks.shift()[0](), n++; return n; };
    return { sky, first, tasks, run };
  };

  it("bakes the next full table a few rows a task between frames, and the next frame takes it", () => {
    const { sky, first, tasks, run } = settled();
    expect(first.w).toBe(A.SKY_TABLE.full.w);
    // a step from the table: it stays, and no frame is asked for
    expect(sky(light(), sun(29.74), 0, dusk, false, 60000).atm.table).toBe(first);
    expect(sky.busy()).toBe(false);
    expect(tasks[0][1]).toBe(0);
    // the rows in tasks of BAKE_ROWS, and one for the probes
    expect(run()).toBe(A.SKY_TABLE.full.h / A.BAKE_ROWS + 1);
    const t = sky(light(), sun(29.74), 0, dusk, false, 61000).atm.table;
    expect(t).not.toBe(first);
    expect(t.sunAlt).toBe(29.74);
    expect(t.data).toEqual(A.bake(29.74, t.w, t.h, A.SKY_TABLE.full.steps).data);
    expect(t.probe.zenith).toEqual(A.skyRadiance(90, 90, 29.74, A.SKY_TABLE.full.steps));
    // frames meanwhile start nothing more
    expect(sky(light(), sun(29.73), 0, dusk, false, 62000).atm.table).toBe(t);
    expect(tasks).toHaveLength(0);
  });

  it("starts again when the sun drifts on a step meanwhile, and drops the old bake", () => {
    const { sky, first, tasks, run } = settled();
    sky(light(), sun(29.74), 0, dusk, false, 60000);
    tasks.shift()[0]();
    // still drifting, not yet a step from the bake under way: nothing new
    for (const a of [29.68, 29.62, 29.56, 29.5]) expect(sky(light(), sun(a), 0, dusk, false, 60000).atm.table).toBe(first);
    expect(tasks).toHaveLength(1);
    sky(light(), sun(29.44), 0, dusk, false, 61000);
    // the old bake's next task does nothing; the new one runs to its end
    expect(run()).toBe(A.SKY_TABLE.full.h / A.BAKE_ROWS + 2);
    expect(sky(light(), sun(29.44), 0, dusk, false, 62000).atm.table.sunAlt).toBe(29.44);
  });

  it("bakes a jump, a move, the lowest tier, a still and a page without a timer at once, as before", () => {
    const { sky, first, tasks } = settled();
    sky(light(), sun(29.74), 0, dusk, false, 60000);
    // the visitor jumps in time halfway through a bake: the full table at once
    const jump = sky(light(), sun(25), 0, dusk, false, 61000).atm.table;
    expect(jump).toMatchObject({ w: A.SKY_TABLE.full.w, sunAlt: 25 });
    expect(jump).not.toBe(first);
    // and the move goes on with the small one
    expect(sky(light(), sun(24.5), 0, dusk, false, 61033).atm.table).toMatchObject({ w: A.SKY_TABLE.low.w, sunAlt: 24.5 });
    // a still (no clock) is final at once
    expect(sky(light(), sun(24), 0, dusk).atm.table).toMatchObject({ w: A.SKY_TABLE.full.w, sunAlt: 24 });
    // the bake that was under way is dropped
    tasks.shift()[0]();
    expect(tasks).toHaveLength(0);
    // the lowest tier's small table follows the sun at once
    const low = settled(true);
    expect(low.sky(light(), sun(29.74), 0, dusk, true, 60000).atm.table).toMatchObject({ w: A.SKY_TABLE.low.w, sunAlt: 29.74 });
    // so does a page that gives no timer
    const plain = A.createAtmosphere();
    plain(light(), sun(30), 0, dusk, false, 0);
    plain(light(), sun(29.8), 0, dusk, false, 48000);
    expect(plain(light(), sun(29.74), 0, dusk, false, 60000).atm.table.sunAlt).toBe(29.74);
  });
});

describe("the cloud feed reads a grid in slices", () => {
  const T = Date.parse("2026-12-28T22:46:00Z");
  function rig(tick) {
    let now = 0;
    const slices = [];
    const renderer = { addVolumes: vi.fn(), setVolumes: vi.fn(), compiled: () => true, checkVolumes: vi.fn() };
    const steps = { decode: 0, near: 0 };
    const wrapped = { ...lib, decodingClouds: (...a) => tick(lib.decodingClouds(...a), () => steps.decode++), nearing: (d) => tick(lib.nearing(d), () => steps.near++) };
    const answers = [];
    const win = { performance: { now: () => now }, AbortController, setTimeout: () => 1, clearTimeout: () => {}, fetch: vi.fn(async () => answers.shift()) };
    const later = (f, ms) => { slices.push(ms); Promise.resolve().then(f); };
    const feed = createFeed({ win, renderer, later, now: () => T, before: () => {}, onChange: () => {}, again: () => {}, url: "/api/clouds", ground: () => null, load: async () => [{}, wrapped] });
    const ask = (b) => { answers.push({ status: 200, arrayBuffer: async () => gridBody(b) }); return feed.ask(); };
    return { feed, renderer, slices, steps, ask, clock: (ms) => { now += ms; } };
  }

  it("gives the page its frames between slices and keeps the distances on the grid", async () => {
    let t = null;
    // every step of the work takes 2 ms
    const tick = (it, seen) => ({ next: () => { seen(); t.clock(2); return it.next(); } });
    t = rig(tick);
    await t.ask({ n: 64, up: patchy });
    expect(t.steps.decode).toBeGreaterThan(8);
    // a slice ends once SLICE_MS are used up
    const pauses = t.slices.filter((ms) => ms === 0).length;
    expect(pauses).toBeGreaterThanOrEqual(Math.floor(((t.steps.decode + t.steps.near) * 2) / (SLICE_MS + 2)) - 1);
    const d = t.renderer.setVolumes.mock.lastCall[0];
    expect(d.near).toEqual(lib.nearest(d));
    // an old or repeated scan is read but not worked on further
    const near = t.steps.near;
    await t.ask({ n: 64, up: patchy });
    expect(t.steps.near).toBe(near);
    expect(t.renderer.setVolumes).toHaveBeenCalledTimes(1);
  });

  it("leaves the sheet for good when a step fails", async () => {
    const t = rig(() => ({ next: () => { throw new Error("no"); } }));
    await t.ask({ n: 64, up: patchy });
    expect(t.renderer.setVolumes).not.toHaveBeenCalled();
    expect(t.feed.state()).toBe("broken");
  });

  it("stops reading when the scene goes", async () => {
    let t = null, stopped = false;
    const tick = (it) => ({ next: () => { t.clock(4); if (!stopped) (stopped = true), t.feed.stop(); return it.next(); } });
    t = rig(tick);
    await t.ask({ n: 64, up: patchy });
    expect(t.renderer.setVolumes).not.toHaveBeenCalled();
    expect(t.feed.state()).toBe("off");
  });
});
