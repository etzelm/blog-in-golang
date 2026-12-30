// What only the recorded days draw: where a fire's fronts and smoke stand, and
// what the three passes send to the GPU.
import { describe, expect, it, vi } from "vitest";
import { ACTIVE_MIN, CURTAINS, MAX_FRONT, MAX_PLUMES, SPACE_KM, fronts, layer, sources } from "../../../blog/public/js/terrain/record.js";
import { smokeWind } from "../../../blog/public/js/terrain/world.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { toKm } from "../../../blog/public/js/terrain/wx.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { meshOf } from "../../../blog/public/js/terrain/mesh.js";
import { trn } from "./data.js";
import { mockGL } from "./mockgl.js";

const frame = { inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 0, 0], exag: 1.5, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0 };

const LON0 = -121.68, LAT0 = 44.08;
const mark = (o = {}) => [o.lat ?? 44, o.lon ?? -121.7, o.px ?? 0.4, o.px ?? 0.4, o.age ?? 30, 375, o.mw ?? 20];
const at = (d, ground = () => 1500) => fronts(d, LON0, LAT0, ground);
const rows = (a) => Array.from({ length: a.length / 4 }, (_, i) => [...a.subarray(i * 4, i * 4 + 4)]);

describe("fronts", () => {
  it("run along the edge of what the satellite marked, and embers stay inside", () => {
    const d = Array.from({ length: 24 }, (_, i) => mark({ lon: -121.8 + 0.005 * i }));
    const n = toKm(-121.8, 44, LON0, LAT0)[1];
    const { front } = at(d);
    const r = rows(front), line = r.slice(0, -d.length), embers = r.slice(-d.length);
    expect(line.length).toBeGreaterThan(10);
    for (const v of line) expect(Math.abs(v[1] - n)).toBeLessThan(0.6);
    expect(line.filter((v) => Math.abs(v[1] - n) > 0.1).length).toBeGreaterThan(0.5 * line.length);
    for (const v of embers) expect(Math.abs(v[1] - n)).toBeLessThan(0.23);
    // on the ground or, where it flares, up to a tall tree above it
    for (const v of r) expect([v[2] >= 1.5 && v[2] <= 1.551, v[3] >= 0 && v[3] <= 1]).toEqual([true, true]);
    // a lone mark has its embers at least, and the same marks give the same fire
    expect(at([mark()]).front.length).toBeGreaterThanOrEqual(4);
    expect(at(d).front).toEqual(front);
  });

  it("leave what was marked more than ACTIVE_MIN ago as burnt ground", () => {
    expect(at([mark({ age: ACTIVE_MIN + 1 })])).toEqual({ front: new Float32Array(0), plumes: new Float32Array(0) });
    expect(at([])).toEqual({ front: new Float32Array(0), plumes: new Float32Array(0) });
  });

  it("burn brighter where more heat was measured", () => {
    const mean = (mw) => { const r = rows(at([mark({ mw })]).front); return r.reduce((a, v) => a + v[3], 0) / r.length; };
    expect(mean(60)).toBeGreaterThan(1.3 * mean(1));
  });

  it("stay within their number, and stand at sea level where the ground is not known", () => {
    const many = Array.from({ length: 1500 }, (_, i) => mark({ lat: 43.75 + 0.012 * (i % 50), lon: -122.3 + 0.016 * Math.floor(i / 50) * 2 }));
    const f = at(many, () => null);
    expect(f.front.length / 4).toBeLessThanOrEqual(MAX_FRONT + 1);
    expect(f.front[2]).toBeLessThan(0.051);
    expect(f.plumes.length / 4).toBe(MAX_PLUMES);
    expect(f.plumes[2]).toBeLessThan(0.051);
  });

  it("raise smoke where the front burns, the brightest point first, no two columns close", () => {
    const { front, plumes } = at(Array.from({ length: 24 }, (_, i) => mark({ lon: -121.8 + 0.005 * i })));
    const f = rows(plumes), burning = rows(front);
    expect(f.length).toBeGreaterThan(2);
    for (const [i, a] of f.entries()) {
      expect(burning.some((b) => b[0] === a[0] && b[1] === a[1] && b[2] === a[2])).toBe(true);
      for (const b of f.slice(i + 1)) expect([Math.hypot(a[0] - b[0], a[1] - b[1]) >= SPACE_KM, a[3] >= b[3]]).toEqual([true, true]);
    }
    expect(f[0][3]).toBeCloseTo(700 * Math.max(...burning.map((b) => b[3])), 3);
  });
});

describe("smokeWind", () => {
  it("leans with the wind, fully from 6 m/s", () => {
    expect([smokeWind(null), smokeWind([0, 0])]).toEqual([[0, 0], [0, 0]]);
    expect(smokeWind([0.003, 0])[0]).toBeCloseTo(0.5, 9);
    expect(smokeWind([0, -0.02])[1]).toBeCloseTo(-1, 9);
  });
});

describe("the passes", () => {
  const called = (gl, fn) => gl.calls.filter((c) => c[0] === fn);
  const sent = (gl, fn, name) => called(gl, fn).filter((c) => c[1] && c[1].name === name).map((c) => c[2]);
  const night = { ...resolve(0), aurora: [0.8, 0.1, 0.3], auroraKm: 40 };
  const boot = () => {
    const gl = mockGL();
    const r = createRenderer(gl);
    const t = decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
    r.setGrid("wide", t, meshOf(t), 1.5);
    r.setFront(null); // nothing to hand it to yet
    r.setRecord(layer);
    return { gl, r };
  };
  const fire = (lit, eye = [0, 2, 0]) => ({ ...frame, eye, fire: { night: lit * 0.1, lit, wind: [0.5, 0] } });
  const f = fronts([mark(), mark({ lat: 44.1, lon: -121.5 })], LON0, LAT0, () => 1500);

  it("draw the lights only for a storm that stood overhead, moved by the clock and the slider", () => {
    const { gl, r } = boot();
    r.draw(frame, { ...night, auroraKm: 0 });
    r.draw(frame, { ...night, aurora: [0, 0, 0] });
    expect(sent(gl, "uniform1f", "uSouth")).toEqual([]);
    r.draw(frame, night);
    r.draw({ ...frame, time: 5, moment: 600 }, night);
    expect(sent(gl, "uniform1f", "uSouth")).toEqual([40, 40]);
    expect(sent(gl, "uniform1f", "uTime").slice(-2)).toEqual([frame.time || 0, 605]);
    expect(sources.lights[1]).toContain(`i < ${CURTAINS}`);
  });

  it("draw fronts by night and smoke at all hours, the far column first, sorted once for a place", () => {
    const { gl, r } = boot();
    r.draw(fire(1), night);
    expect(called(gl, "drawArraysInstanced")).toEqual([]);
    r.setFront({ front: new Float32Array(0), plumes: new Float32Array(0) });
    r.draw(fire(1), night);
    expect(called(gl, "drawArraysInstanced")).toEqual([]);
    r.setFront(f);
    r.draw(frame, night); // no fire in this frame
    r.draw(fire(1), night);
    expect(called(gl, "drawArraysInstanced").map((c) => c[4])).toEqual([2, f.front.length / 4]);
    const list = () => called(gl, "bufferData").at(-1)[2];
    const far = (a, i, e) => Math.hypot(a[i] - e[0], -a[i + 1] - e[2]);
    expect(far(list(), 0, [0, 2, 0])).toBeGreaterThan(far(list(), 4, [0, 2, 0]));
    const n = called(gl, "bufferData").length;
    r.draw(fire(0), resolve(1));
    expect(called(gl, "drawArraysInstanced")).toHaveLength(3);
    expect(called(gl, "bufferData")).toHaveLength(n);
    r.draw(fire(0, [40, 2, -20]), resolve(1));
    expect(called(gl, "bufferData")).toHaveLength(n + 1);
    expect(far(list(), 0, [40, 2, -20])).toBeGreaterThan(far(list(), 4, [40, 2, -20]));
  });

  it("are made once, and let go of with the scene", () => {
    const { gl, r } = boot();
    const again = vi.fn();
    r.setRecord(again);
    expect(again).not.toHaveBeenCalled();
    r.setFront(f);
    r.setFront(f);
    const gone = called(gl, "deleteBuffer").length;
    expect(gone).toBe(2);
    r.dispose();
    expect(called(gl, "deleteBuffer").length).toBeGreaterThanOrEqual(gone + 3);
  });
});
