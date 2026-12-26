import { describe, expect, it } from "vitest";
import { decode, heightAt, HEADER_BYTES } from "../../../blog/public/js/terrain/format.js";
import { vertices, triangles } from "../../../blog/public/js/terrain/mesh.js";
import { bin, trn } from "./data.js";

describe("format.decode", () => {
  it("decodes deltas: first cell absolute, column 0 against the cell above, others against the left", () => {
    const t = decode(trn(3, 2, [100, 5, -2, 3, 1, 1]));
    expect(HEADER_BYTES).toBe(56);
    expect([t.w, t.h, t.cell, t.minM, t.stepM, t.maxM, t.lon0, t.lat0, t.x0, t.y0]).toEqual([3, 2, 100, 1000, 0.5, 2000, -121.3, 44.05, 0, 100]);
    expect(Array.from(t.heights)).toEqual([1050, 1052.5, 1051.5, 1051.5, 1052, 1052.5]);
  });

  it("rejects bad input", () => {
    expect(() => decode(new ArrayBuffer(10))).toThrow("bad magic");
    const wrong = trn(1, 1, [0]);
    new DataView(wrong).setUint32(0, 1, false);
    expect(() => decode(wrong)).toThrow("bad magic");
    expect(() => decode(trn(1, 1, [0], { version: 2 }))).toThrow("unsupported version");
    expect(() => decode(trn(3, 2, [0, 0, 0, 0, 0, 0]).slice(0, 60))).toThrow("truncated");
  });

  it("decodes the committed grids", () => {
    for (const [name, w, h] of [["terrain-wide-small.bin", 0, 0], ["terrain-core-small.bin", 0, 0]]) {
      const t = decode(bin(name));
      expect(t.w).toBeGreaterThan(w);
      expect(t.h).toBeGreaterThan(h);
      expect(t.heights.length).toBe(t.w * t.h);
      expect(Math.min(...t.heights)).toBeGreaterThanOrEqual(t.minM - 1);
      expect(Math.max(...t.heights)).toBeLessThanOrEqual(t.maxM + t.stepM);
    }
  });
});

describe("format.heightAt", () => {
  const t = decode(trn(3, 2, [100, 5, -2, 3, 1, 1]));
  // cell 100 m, x0 0, y0 100: column = x km * 10, row = 1 - n km * 10

  it("samples bilinearly", () => {
    expect(heightAt(t, 0, 0.1)).toBeCloseTo(1050);
    expect(heightAt(t, 0.1, 0)).toBeCloseTo(1052);
    expect(heightAt(t, 0.05, 0.05)).toBeCloseTo((1050 + 1052.5 + 1051.5 + 1052) / 4);
  });

  it("clamps to the last cell on the far edges", () => {
    expect(heightAt(t, 0.2, 0)).toBeCloseTo(1052.5);
  });

  it("is null outside the grid", () => {
    expect(heightAt(t, -0.01, 0.05)).toBeNull();
    expect(heightAt(t, 0.05, 0.2)).toBeNull();
    expect(heightAt(t, 0.3, 0.05)).toBeNull();
    expect(heightAt(t, 0.05, -0.01)).toBeNull();
  });

  it("finds the peaks in the real grid", () => {
    const w = decode(bin("terrain-wide-small.bin"));
    const h = heightAt(w, -11.9284, 3.7219);
    expect(h).toBeGreaterThan(2800);
    expect(h).toBeLessThan(3400);
  });
});

describe("mesh", () => {
  const flat = decode(trn(3, 3, [0, 0, 0, 0, 0, 0, 0, 0, 0], { x0: 200, y0: 300 }));

  it("lays out position and normal per vertex in km", () => {
    const out = vertices(flat);
    expect(out.length).toBe(9 * 6);
    [0.2, 1, -0.3, 0, 1, 0].forEach((v, i) => expect(out[i]).toBeCloseTo(v));
    const last = 8 * 6;
    expect(out[last]).toBeCloseTo(0.4);
    expect(out[last + 2]).toBeCloseTo((2 * 100 - 300) / 1000);
    expect(out[last + 4]).toBeCloseTo(1);
  });

  it("tilts normals on a slope", () => {
    const t = decode(trn(3, 3, [0, 20, 20, 0, 20, 20, 0, 20, 20]));
    const out = vertices(t);
    expect(out[3]).toBeLessThan(0);
    expect(Math.hypot(out[3], out[4], out[5])).toBeCloseTo(1);
    const south = decode(trn(3, 3, [0, 0, 0, 20, 0, 0, 20, 0, 0]));
    expect(vertices(south)[5]).toBeLessThan(0);
  });

  it("fills only a slice into a given array", () => {
    const out = new Float32Array(9 * 6);
    expect(vertices(flat, out, 1, 2)).toBe(out);
    expect(out.slice(0, 18).every((v) => v === 0)).toBe(true);
    expect(out[18 + 4]).toBeCloseTo(1);
    expect(out.slice(36).every((v) => v === 0)).toBe(true);
  });

  it("indexes two triangles per cell", () => {
    expect(Array.from(triangles(3, 2))).toEqual([0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5]);
  });
});
