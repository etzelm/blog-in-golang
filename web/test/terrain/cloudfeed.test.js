import { describe, expect, it, vi } from "vitest";
import { createFeed, AGAIN_MS, FADE_MS, FEED_TIMEOUT_MS } from "../../../blog/public/js/terrain/cloudfeed.js";
import * as lib from "../../../blog/public/js/terrain/clouds.js";
import { gridBody } from "./cloudgrid.js";

const T = Date.parse("2026-12-28T22:46:00Z");
const L = { dir: [0, 1, 0], sun: [1, 1, 1], amb: [0.5, 0.5, 0.6], zenith: [0.2, 0.3, 0.6], horizon: [0.6, 0.7, 0.8], fog: [0.6, 0.7, 0.8] };
const EYE = [6, 0, 1.2];

function rig(o = {}) {
  let now = 0;
  const timers = [];
  const answers = [];
  const renderer = { addVolumes: vi.fn(), setVolumes: vi.fn(), compiled: vi.fn(() => true), checkVolumes: vi.fn(), ...o.renderer };
  const win = { performance: { now: () => now }, AbortController, setTimeout: (f, ms) => timers.push([f, ms]), clearTimeout: (id) => { timers[id - 1] = null; }, fetch: vi.fn((url, opt) => { const a = answers.shift(); return typeof a === "function" ? a(opt) : Promise.resolve(a); }) };
  const said = [], waits = [];
  // short waits pass at once, longer ones wait for the test
  const later = (f, ms) => { if (ms > 1000) return void waits.push([f, ms]); now += 60; Promise.resolve().then(f); };
  const feed = createFeed({ win, renderer, later, now: () => o.clock ?? T, again: () => said.push("again"), before: () => said.push("before"), onChange: () => said.push(feed.state()), url: "/api/clouds", load: o.load || (async () => [{}, lib]) });
  const ask = (a) => { answers.push(a); return feed.ask(); };
  return { feed, renderer, win, said, ask, timers, waits, pass: (ms) => { now += ms; } };
}
const ok = (b) => ({ ok: true, status: 200, arrayBuffer: async () => gridBody(b) });
const deck = { low: [3, 4.5, 30] };
const next = { up: [8, 10, 1], low: [3, 4.5, 30], time: "2026-12-28T22:51:00Z" };

describe("the cloud feed", () => {
  it("builds the code with the first grid only and says when clouds are there", async () => {
    const load = vi.fn(async () => [{}, lib]);
    let n = 0;
    const t = rig({ load, renderer: { compiled: () => ++n > 3 } });
    expect(t.feed.frame(L, T, EYE, 3, false)).toBeNull();
    expect(t.feed.line(T, String)).toBe("");
    await t.ask(ok(deck));
    await t.ask(ok(next));
    expect(load).toHaveBeenCalledTimes(1);
    expect(t.said).toEqual(["before", "live", "live"]);
    expect(t.win.fetch.mock.calls[0][0]).toBe("/api/clouds");
    // with the visitor's own cookies: a test site behind a sign-in lets no other in
    expect(t.win.fetch.mock.calls[0][1].credentials ?? "same-origin").toBe("same-origin");
  });
  it("fades a new scan in and then lets the old one go", async () => {
    const t = rig();
    await t.ask(ok(deck));
    expect(t.feed.frame(L, T + 60000, EYE, 3, false).clouds).toMatchObject({ mix: 0, tier: 3, moving: false, clear: 0 });
    await t.ask(ok(next));
    expect(t.renderer.setVolumes.mock.lastCall[1].time).toBe(Date.parse(next.time));
    t.pass(FADE_MS / 2);
    const mid = t.feed.frame(L, T + 400000, EYE, 2, true);
    expect(mid.clouds.mix).toBeCloseTo(0.5, 6);
    expect(mid.beam).toBeLessThan(0.05);
    t.pass(FADE_MS);
    expect(t.feed.frame(L, T + 420000, EYE, 2, true).clouds.mix).toBe(0);
    expect(t.renderer.setVolumes.mock.lastCall).toHaveLength(1);
    // the same scan once more, or a body it cannot read, changes nothing
    const calls = t.renderer.setVolumes.mock.calls.length;
    await t.ask(ok(next));
    await t.ask(ok({ ...next, cut: 3 }));
    expect(t.renderer.setVolumes.mock.calls).toHaveLength(calls);
    // two scans close together: the first of them counts as shown
    await t.ask(ok({ ...next, time: "2026-12-28T22:56:00Z" }));
    await t.ask(ok({ ...next, time: "2026-12-28T23:01:00Z" }));
    expect(t.renderer.setVolumes.mock.lastCall.map((d) => d.time)).toEqual([Date.parse("2026-12-28T22:56:00Z"), Date.parse("2026-12-28T23:01:00Z")]);
  });
  it("says what is measured and what is filled in, by the newest scan", async () => {
    const t = rig();
    await t.ask(ok(deck));
    const ago = (ms) => `${ms / 60000} min ago`;
    expect(t.feed.line(T + 8 * 60000, ago)).toBe("clouds: top and thickness measured by GOES-18 8 min ago, base from KBDN, detail finer than 2 km filled in");
    await t.ask(ok({ up: [8, 10, 1], time: next.time }));
    expect(t.feed.line(T + 8 * 60000, ago)).toBe("clouds: top and thickness measured by GOES-18 3 min ago, detail finer than 2 km filled in");
  });
  it("keeps the air clear around an eye inside a cloud", async () => {
    const t = rig();
    await t.ask(ok(deck));
    expect(t.feed.frame(L, T, [6, 0, 3.8], 3, false).clouds.clear).toBe(lib.NEAR_KM);
  });
  it("knows an eye over the low cloud", async () => {
    const t = rig();
    await t.ask(ok(deck));
    expect([1.2, 6].map((z) => t.feed.frame(L, T, [6, 0, z], 3, false).high)).toEqual([0, 1]);
  });
  it("gives an old scan up, and one from the future", async () => {
    for (const ms of [T + lib.MAX_CLOUD_MS + 1, T - lib.MAX_CLOUD_MS - 1]) {
      const t = rig();
      await t.ask(ok(deck));
      expect(t.feed.frame(L, ms, EYE, 3, false)).toBeNull();
      expect(t.feed.state()).toBe("old");
      expect(t.renderer.setVolumes.mock.lastCall).toEqual([null]);
      // the page hears of it once the picture is done
      expect(t.said).toEqual(["before", "live"]);
      await Promise.resolve();
      expect(t.said).toEqual(["before", "live", "old"]);
    }
  });
  it("never shows an old scan the server or a cache still had, and asks once more soon", async () => {
    const t = rig({ clock: T + 3 * 3600000 });
    await t.ask(ok(deck));
    expect(t.feed.state()).toBe("off");
    expect(t.said).toEqual([]);
    expect(t.waits.map((w) => w[1])).toEqual([AGAIN_MS]);
    t.waits[0][0]();
    expect(t.said).toEqual(["again"]);
    // still none: from then on with the weather only
    await t.ask({ ok: true, status: 204 });
    expect(t.waits).toHaveLength(1);
  });
  it("asks once more soon when there was no grid yet, and again after one was shown and lost", async () => {
    const t = rig();
    await t.ask({ ok: true, status: 204 });
    expect(t.waits).toHaveLength(1);
    await t.ask(ok(deck));
    expect(t.waits).toHaveLength(1);
    await t.ask({ ok: true, status: 204 });
    expect(t.feed.state()).toBe("none");
    expect(t.waits).toHaveLength(2);
  });
  it("goes back to the sheet when the server has none, and keeps the last grid through errors", async () => {
    const t = rig();
    await t.ask({ ok: true, status: 204 });
    expect(t.feed.state()).toBe("off");
    await t.ask(ok(deck));
    await t.ask({ ok: false, status: 503 });
    await t.ask(() => Promise.reject(new Error("offline")));
    expect(t.feed.state()).toBe("live");
    await t.ask({ ok: true, status: 204 });
    expect(t.feed.state()).toBe("none");
  });
  it("does not try again on a device whose driver cannot build them", async () => {
    const slow = rig({ renderer: { compiled: () => false } });
    await slow.ask(ok(deck));
    expect(slow.feed.state()).toBe("broken");
    await slow.feed.ask();
    expect(slow.win.fetch).toHaveBeenCalledTimes(1);
    // a program that does not link is found before anything is shown
    const bad = rig({ renderer: { checkVolumes: () => { throw new Error("link"); } } });
    await bad.ask(ok(deck));
    expect(bad.said).toEqual(["broken"]);
    expect(bad.renderer.setVolumes).not.toHaveBeenCalled();
    expect(bad.waits).toEqual([]);
  });
  it("asks once at a time, gives up a slow answer and stops when told to", async () => {
    const t = rig();
    let signal;
    const hang = ({ signal: s }) => new Promise((_, no) => { signal = s; s.addEventListener("abort", () => no(new Error("aborted"))); });
    const first = t.ask(hang);
    await t.feed.ask();
    expect(t.win.fetch).toHaveBeenCalledTimes(1);
    expect(t.timers[0][1]).toBe(FEED_TIMEOUT_MS);
    t.timers[0][0]();
    await first;
    expect(signal.aborted).toBe(true);
    expect(t.feed.state()).toBe("off");
    // stopped while the code was still coming
    let go;
    const u = rig({ load: () => new Promise((r) => { go = () => r([{}, lib]); }) });
    const p = u.ask(ok(deck));
    await vi.waitFor(() => expect(go).toBeTypeOf("function"));
    u.feed.stop();
    u.feed.stop();
    go();
    await p;
    expect(u.renderer.setVolumes).not.toHaveBeenCalled();
    expect(u.renderer.addVolumes).not.toHaveBeenCalled();
    expect(u.waits).toEqual([]);
    // or while the driver was still at it: that says nothing about the device
    const v = rig({ renderer: { compiled: () => { v.feed.stop(); return false; } } });
    await v.ask(ok(deck));
    expect(v.said).toEqual([]);
  });
  it("loads its own code by default", async () => {
    const t = rig();
    const feed = createFeed({ win: t.win, renderer: t.renderer, later: (f) => f(), now: () => T, again: () => {}, before: () => {}, onChange: () => {}, url: "/x" });
    t.win.fetch.mockResolvedValueOnce(ok(deck));
    await feed.ask();
    expect(feed.state()).toBe("live");
    expect(t.renderer.addVolumes.mock.lastCall[0].CLOUD_PROGRAMS).toContain("cloud-march");
  });
});
