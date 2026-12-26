import { describe, expect, it } from "vitest";
import { decode, heightAt, HEADER_BYTES } from "../../../blog/public/js/terrain/format.js";
import { scene, labelPeaks, light, EXAG, EYE_ABOVE_KM, SNOW_FT } from "../../../blog/public/js/terrain/scene.js";
import { header, source, programs } from "../../../blog/public/js/terrain/shaders.js";
import { readBin, peaksDoc } from "./helpers.js";

// build a TRN1 buffer from absolute quantised values q[r][c]
function trn1(q, o = {}) {
  const h = q.length, w = q[0].length;
  const buf = new ArrayBuffer(HEADER_BYTES + w * h * 2);
  const v = new DataView(buf);
  v.setUint32(0, o.magic ?? 0x54524e31, false);
  v.setUint16(4, o.version ?? 1, true);
  v.setUint16(6, w, true);
  v.setUint16(8, h, true);
  v.setFloat32(12, o.cell ?? 100, true);
  v.setFloat32(16, o.minM ?? 1000, true);
  v.setFloat32(20, o.stepM ?? 2, true);
  v.setFloat32(24, 3000, true);
  v.setUint32(28, 0, true);
  v.setFloat64(32, -121.5, true);
  v.setFloat64(40, 44.25, true);
  v.setFloat32(48, o.x0 ?? 0, true);
  v.setFloat32(52, o.y0 ?? 200, true);
  let p = HEADER_BYTES;
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const prev = c > 0 ? q[r][c - 1] : r > 0 ? q[r - 1][c] : 0;
      v.setInt16(p, (((q[r][c] - prev) & 0xffff) << 16) >> 16, true);
      p += 2;
    }
  }
  return buf;
}

describe("format.decode", () => {
  const q = [[0, 10, 20], [5, 15, 25], [10, 20, 30]];

  it("round trips the header and heights", () => {
    const t = decode(trn1(q));
    expect([t.w, t.h, t.cell, t.minM, t.stepM, t.maxM, t.x0, t.y0]).toEqual([3, 3, 100, 1000, 2, 3000, 0, 200]);
    expect(t.lon0).toBe(-121.5);
    expect(t.lat0).toBe(44.25);
    expect(Array.from(t.heights)).toEqual(q.flat().map((x) => 1000 + x * 2));
  });

  it("wraps uint16 deltas", () => {
    const big = [[65535, 0, 65535], [0, 65535, 1]];
    const t = decode(trn1(big));
    expect(Array.from(t.heights)).toEqual(big.flat().map((x) => 1000 + x * 2));
  });

  it("rejects bad magic, version and short buffers", () => {
    expect(() => decode(trn1(q, { magic: 0x12345678 }))).toThrow("bad magic");
    expect(() => decode(trn1(q, { version: 2 }))).toThrow("unsupported version");
    expect(() => decode(trn1(q).slice(0, 60))).toThrow("truncated");
    expect(() => decode(new ArrayBuffer(10))).toThrow("bad magic");
  });

  it("decodes the committed grids", () => {
    for (const f of ["terrain-small.bin", "terrain-main.bin"]) {
      const t = decode(readBin(f));
      expect(t.heights).toHaveLength(t.w * t.h);
      expect(Math.min(...t.heights)).toBeGreaterThan(0);
    }
  });
});

describe("format.heightAt", () => {
  // heights: 1000..; x0 0, y0 200, cell 100 => col = xKm*10, row = (200 - nKm*1000)/100
  const t = decode(trn1([[0, 10, 20], [5, 15, 25], [10, 20, 30]]));
  it("returns grid values at nodes", () => {
    expect(heightAt(t, 0, 0.2)).toBe(1000);
    expect(heightAt(t, 0.1, 0.1)).toBe(1000 + 15 * 2);
  });
  it("interpolates bilinearly", () => {
    expect(heightAt(t, 0.05, 0.2)).toBeCloseTo(1000 + 5 * 2);
    expect(heightAt(t, 0.05, 0.15)).toBeCloseTo(1000 + 7.5 * 2);
  });
  it("includes the far edges and is null outside", () => {
    expect(heightAt(t, 0.2, 0)).toBe(1000 + 30 * 2);
    expect(heightAt(t, -0.01, 0.1)).toBeNull();
    expect(heightAt(t, 0.1, 0.3)).toBeNull();
    expect(heightAt(t, 0.3, 0.1)).toBeNull();
    expect(heightAt(t, 0.1, -0.01)).toBeNull();
  });
});

describe("scene", () => {
  const peaks = peaksDoc().peaks;
  const bend = peaks.find((p) => p.kind === "place");
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  it("builds the camera scene from peaks.json", () => {
    const s = scene(peaks);
    expect(s.eye).toEqual([bend.x / 1000, bend.y / 1000, bend.elevM / 1000]);
    expect(s.base).toBeCloseTo(Math.floor(bend.elevM / 100) / 10 - 0.1);
    expect(s.exag).toBe(EXAG);
    expect(s.eyeAbove).toBe(EYE_ABOVE_KM);
    expect(s.snowKm).toBeCloseTo((SNOW_FT * 0.3048) / 1000);
    const from = [bend.x / 1000, bend.y / 1000];
    expect(dist(s.aim, from)).toBeCloseTo(36);
    expect(dist(s.aimNarrow, from)).toBeCloseTo(36);
    expect(s.aim[0]).toBeLessThan(from[0]);
    expect(s.aimNarrow).not.toEqual(s.aim);
  });

  it("falls back to all summits for the narrow aim when no core peaks exist", () => {
    const low = peaks.map((p) => (p.kind === "summit" ? { ...p, elevM: 1500 } : p));
    const s = scene(low);
    expect(s.aimNarrow).toEqual(s.aim);
  });

  it("labels the summits west of town", () => {
    const names = labelPeaks(peaks).map((p) => p.name);
    expect(names).toContain("North Sister");
    expect(names).not.toContain("Pilot Butte");
    expect(names).not.toContain("Bend");
  });

  it("returns a unit light vector", () => {
    const l = light();
    expect(Math.hypot(...l)).toBeCloseTo(1);
    expect(l[1]).toBeCloseTo(Math.sin((9 * Math.PI) / 180));
    const d = light(0, 0);
    expect(d[0]).toBeCloseTo(0);
    expect(d[1]).toBeCloseTo(0);
    expect(d[2]).toBeCloseTo(-1);
  });
});

describe("shaders", () => {
  it("writes the right header per version and stage", () => {
    expect(header(true, "vs")).toContain("#version 300 es");
    expect(header(true, "vs")).toContain("#define attribute in");
    expect(header(true, "fs")).toContain("out vec4 fragColor");
    expect(header(false, "vs")).not.toContain("#version");
    expect(header(false, "fs")).toContain("GL_OES_standard_derivatives");
  });

  it("assembles every program for both versions", () => {
    expect(Object.keys(programs).sort()).toEqual(["fill", "line", "point", "sky", "star"]);
    for (const name of Object.keys(programs)) {
      for (const gl2 of [true, false]) {
        const s = source(name, gl2);
        expect(s.vs.startsWith(header(gl2, "vs"))).toBe(true);
        expect(s.fs.startsWith(header(gl2, "fs"))).toBe(true);
        expect(s.vs).toContain("void main");
        expect(s.fs).toContain("void main");
      }
    }
  });
});
