import { describe, expect, it, vi } from "vitest";
import * as lib from "../../../blog/public/js/terrain/lowclouds.js";
import { decodeClouds, HEIGHT_KM } from "../../../blog/public/js/terrain/cloudsheet.js";
import { createFeed } from "../../../blog/public/js/terrain/cloudfeed.js";
import { createRenderer, SHEET_CELLS } from "../../../blog/public/js/terrain/gl.js";
import { source } from "../../../blog/public/js/terrain/shaders.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { meshOf } from "../../../blog/public/js/terrain/mesh.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { mockGL, called } from "./mockgl.js";
import { trn } from "./data.js";
import { gridBody, code } from "./cloudgrid.js";

const { sheetOf, sheeting, sheetSky, SHEET_KM, SHEET_N, MAX_CLOUD_MS } = lib;
const T = Date.parse("2026-12-28T22:46:00Z");
const grid = (o) => decodeClouds(gridBody({ n: 32, ...o }));
// a texel of the sheet over a point (km east, north)
const STEP = (2 * SHEET_KM) / SHEET_N;
const texel = (s, x, n) => (Math.floor((s.box[3] - n) / STEP) * SHEET_N + Math.floor((x - s.box[0]) / STEP)) * 4;
const km = (v) => (v / 255) * HEIGHT_KM;

describe("the lowest tier's sheet from the cloud grid", () => {
  it("covers where the grid has cloud, at its base and top, and nowhere else", () => {
    const s = sheetOf(grid({ low: (x) => (x < 16 ? [3, 4.5, 30] : null) }));
    expect(s).toMatchObject({ w: SHEET_N, h: SHEET_N, box: [6 - SHEET_KM, -SHEET_KM, 6 + SHEET_KM, SHEET_KM] });
    const west = texel(s, -30, 0), east = texel(s, 40, 0);
    expect(s.px[west]).toBe(255);
    expect(km(s.px[west + 1])).toBeCloseTo(3, 0);
    expect(km(s.px[west + 2])).toBeCloseTo(4.5, 0);
    expect(s.px[east]).toBe(0);
    expect(s.cover).toBeGreaterThan(0.35);
    expect(s.cover).toBeLessThan(0.65);
    expect(s.baseKm).toBeCloseTo(3, 0);
    // the clear air keeps the cloud's heights: the sheet does not fold to the ground
    expect(km(s.px[east + 1])).toBeCloseTo(3, 0);
    expect(s.px[east + 3]).toBe(255);
    // the edge is soft: a share between none and all
    const edge = [...Array(SHEET_N).keys()].map((i) => s.px[(64 * SHEET_N + i) * 4]).filter((v) => v > 0 && v < 255);
    expect(edge.length).toBeGreaterThan(0);
  });
  it("takes the lower layer where it has cloud of its own, else the upper", () => {
    const s = sheetOf(grid({ low: (x) => (x < 16 ? [2, 3, 20] : null), up: [8, 10, 5] }));
    expect(km(s.px[texel(s, -30, 0) + 1])).toBeCloseTo(2, 0);
    expect(km(s.px[texel(s, 40, 0) + 1])).toBeCloseTo(8, 0);
    expect(km(s.px[texel(s, 40, 0) + 2])).toBeCloseTo(10, 0);
  });
  it("is clear for a clear grid, and is worked out in steps", () => {
    const s = sheetOf(grid({}));
    expect([s.cover, s.baseKm]).toEqual([0, 0]);
    expect(s.px.filter((v, i) => i % 4 === 0 && v).length).toBe(0);
    const it = sheeting(grid({ low: [3, 4.5, 30] }));
    let steps = 0;
    while (!it.next().done) steps++;
    expect(steps).toBeGreaterThan(SHEET_N / 8);
  });
  it("tells the camera the base in the way, and nothing where the way is clear", () => {
    const s = sheetOf(grid({ low: (x) => (x < 16 ? [3, 4.5, 30] : null) }));
    const sky = sheetSky(s);
    const west = sky({ eye: [-40, 0, 5], look: [-20, 0, 2] });
    expect(west.baseKm).toBeCloseTo(3, 0);
    expect(west.baseKm * 10 % 1).toBeCloseTo(0, 6);
    expect(west.over(-30, 0)).toBe(1);
    expect(west.over(40, 0)).toBe(0);
    expect(west.over(500, 0)).toBe(0);
    expect(sky({ eye: [30, 0, 5], at: [50, 10, 2], look: [0, 0, 0] })).toBeNull();
  });
});

function rig(clock = T) {
  let now = 0;
  const renderer = { addVolumes: vi.fn(), setVolumes: vi.fn(), compiled: vi.fn(() => true), checkVolumes: vi.fn() };
  const answers = [];
  const win = { performance: { now: () => now }, AbortController, setTimeout: () => 1, clearTimeout: () => {}, fetch: vi.fn(() => Promise.resolve(answers.shift())) };
  const said = [];
  const later = (f, ms) => { if (ms > 1000) return; now += 60; Promise.resolve().then(f); };
  const c = { clock };
  const feed = createFeed({ win, renderer, later, now: () => c.clock, again: () => said.push("again"), onChange: () => said.push(feed.state()), url: "/api/clouds", flat: true, load: async () => [null, lib] });
  return { feed, renderer, said, c, ask: (a) => { answers.push(a); return feed.ask(); } };
}
const ok = (b) => ({ ok: true, status: 200, arrayBuffer: async () => gridBody({ n: 16, ...b }) });

describe("the flat feed", () => {
  it("makes the sheet without the volumes' code, and drops it when old or gone", async () => {
    const t = rig();
    expect(t.feed.sheet(T)).toBeFalsy();
    await t.ask(ok({ low: [3, 4.5, 30] }));
    expect(t.said).toEqual(["live"]);
    expect(t.renderer.addVolumes).not.toHaveBeenCalled();
    expect(t.renderer.setVolumes).not.toHaveBeenCalled();
    const s = t.feed.sheet(T);
    expect(s.cover).toBeGreaterThan(0.9);
    expect(t.feed.sky()({ eye: [6, 0, 6], look: [10, 0, 2] }).baseKm).toBeCloseTo(3, 0);
    // a newer scan takes its place at once
    await t.ask(ok({ low: [2, 3, 30], time: "2026-12-28T22:51:00Z" }));
    expect(t.feed.sheet(T).baseKm).toBeCloseTo(2, 0);
    expect(t.feed.sheet(T + MAX_CLOUD_MS + 600000)).toBeFalsy();
    expect(t.feed.state()).toBe("old");
    await t.ask(ok({ low: [3, 4.5, 30], time: "2026-12-28T22:56:00Z" }));
    expect(t.feed.state()).toBe("live");
    // the server has none: the airport's sheet again
    await t.ask({ ok: true, status: 204 });
    expect(t.feed.state()).toBe("none");
    expect(t.feed.sheet(T)).toBeFalsy();
    t.feed.stop();
    expect(t.renderer.setVolumes).not.toHaveBeenCalled();
  });
});

const L = resolve(0.5);
const arr = (v) => (v instanceof Float32Array || Array.isArray(v) ? Array.from(v) : v);
const u = (gl, fn, name) => called(gl, fn).filter((c) => c[1] && c[1].name === name).map((c) => arr(c[2]));
const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 3, 0], exag: 1.5, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, ...o });
function setup() {
  const gl = mockGL();
  const r = createRenderer(gl);
  const t = decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
  r.setGrid("wide", t, meshOf(t), 1.5);
  gl.calls.length = 0;
  return { gl, r };
}

describe("the grid's sheet in the renderer", () => {
  it("draws a mesh once made, shades the ground with it, and frees it", () => {
    const { gl, r } = setup();
    const s = sheetOf(grid({ low: [3, 4.5, 30] }));
    r.setClouds({ tex: s, box: s.box, grid: true });
    gl.calls.length = 0;
    r.draw(frame({ wx: { cover: s.cover, deckKm: s.baseKm } }), L);
    r.draw(frame({ wx: { cover: s.cover, deckKm: s.baseKm } }), L);
    const meshes = called(gl, "drawElements").filter((c) => c[2] === SHEET_CELLS * SHEET_CELLS * 6);
    expect(meshes).toHaveLength(2);
    expect(called(gl, "drawArrays").filter((c) => c[1] === "TRIANGLE_STRIP")).toHaveLength(0);
    expect(u(gl, "uniform1f", "uGrid")).toEqual([1, 1]);
    // the ground under it is shaded by it, as above the lowest tier
    expect(u(gl, "uniform1f", "uSatOn").slice(0, 2)).toEqual([1, 1]);
    const made = called(gl, "bufferData").length;
    r.draw(frame({ wx: { cover: s.cover, deckKm: s.baseKm } }), L);
    expect(called(gl, "bufferData")).toHaveLength(made);
    // the satellite's own sheet is one quad again
    r.setClouds({ tex: s, box: s.box, detail: false });
    gl.calls.length = 0;
    r.draw(frame({ wx: { cover: 1, deckKm: 2 } }), L);
    expect(u(gl, "uniform1f", "uGrid")).toEqual([0]);
    expect(called(gl, "drawArrays").filter((c) => c[1] === "TRIANGLE_STRIP")).toHaveLength(1);
    const before = called(gl, "deleteBuffer").length;
    r.dispose();
    expect(called(gl, "deleteBuffer").length - before).toBeGreaterThanOrEqual(2);
  });
  it("a renderer that never drew the grid's sheet has no mesh to free", () => {
    const { gl, r } = setup();
    r.dispose();
    expect(called(gl, "deleteBuffer").length).toBeGreaterThan(0);
  });
  it("lifts the sheet to each place's base or top in the vertex shader", () => {
    const { vs, fs } = source("deck", true);
    expect(vs).toContain("uniform sampler2D uSat;");
    expect(vs).toContain("return mix(b, t, smoothstep(-0.2, 0.2, e - t));");
    // steep parts (a lower layer ending under an upper one) are not drawn
    expect(vs).toContain("vWall = 1.0 - smoothstep(0.2, 0.6, rise);");
    expect(31.875).toBe(HEIGHT_KM);
    expect(fs).toContain("a * solid * vNear");
    expect(fs).toContain("smoothstep(0.02, 0.12, abs(vRel)) * vWall");
  });
});
