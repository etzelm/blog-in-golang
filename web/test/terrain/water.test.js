import { describe, expect, it } from "vitest";
import { decodeWater, lakeMesh, riverMesh, waterSource, UNIT_M, RIVER_STEP_KM, RIVER_KM, RIVER_MIN, banksMesh, banksAt } from "../../../blog/public/js/terrain/water.js";
import { FormatError } from "../../../blog/public/js/terrain/format.js";
import { bin } from "./data.js";

// a WTR1 file by hand: names, lakes [name, heightM, areaHa, pts [[x, y]], tris [i]], rivers [name, pts]
function wtr1({ names = ["A", "B"], lakes = [[0, 1500, 3, [[0, 0], [100, 0], [0, 100]], [0, 1, 2]]], rivers = [[1, [[0, 0], [400, 0]]]], version = 1, fix = {} } = {}) {
  const nb = names.reduce((s, n) => s + 1 + n.length, 0);
  const nv = lakes.reduce((s, l) => s + l[3].length, 0);
  const ni = lakes.reduce((s, l) => s + l[4].length, 0);
  const np = rivers.reduce((s, r) => s + r[1].length, 0);
  const size = 24 + nb + lakes.length * 12 + nv * 4 + ni * 2 + rivers.length * 4 + np * 4;
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  v.setUint32(0, 0x57545231, false);
  v.setUint16(4, version, true);
  v.setUint16(6, lakes.length, true);
  v.setUint16(8, rivers.length, true);
  v.setUint16(10, names.length, true);
  v.setUint32(12, fix.nv ?? nv, true);
  v.setUint32(16, fix.ni ?? ni, true);
  v.setUint32(20, fix.np ?? np, true);
  let o = 24;
  for (const n of names) {
    v.setUint8(o++, n.length);
    for (const ch of n) v.setUint8(o++, ch.charCodeAt(0));
  }
  for (const l of lakes) {
    v.setUint16(o, l[0], true);
    v.setUint16(o + 2, l[1], true);
    v.setUint16(o + 4, l[2], true);
    v.setUint16(o + 6, l[3].length, true);
    v.setUint32(o + 8, l[4].length, true);
    o += 12;
  }
  for (const l of lakes) for (const [x, y] of l[3]) { v.setInt16(o, x / UNIT_M, true); v.setInt16(o + 2, y / UNIT_M, true); o += 4; }
  for (const l of lakes) for (const i of l[4]) { v.setUint16(o, i, true); o += 2; }
  for (const r of rivers) { v.setUint16(o, r[0], true); v.setUint16(o + 2, r[1].length, true); o += 4; }
  for (const r of rivers) for (const [x, y] of r[1]) { v.setInt16(o, x / UNIT_M, true); v.setInt16(o + 2, y / UNIT_M, true); o += 4; }
  return buf;
}
const bad = (buf, msg) => {
  expect(() => decodeWater(buf)).toThrow(FormatError);
  expect(() => decodeWater(buf)).toThrow(msg);
};

describe("the water asset", () => {
  it("decodes the committed file: lakes from 0.05 km2, the seven rivers, heights from our grid", () => {
    const w = decodeWater(bin("water.bin"));
    expect(w.lakes).toHaveLength(117);
    expect(w.rivers).toHaveLength(344);
    expect(new Set(w.rivers.map((r) => r.name))).toEqual(new Set(["Deschutes River", "Little Deschutes River", "Tumalo Creek", "Whychus Creek", "Paulina Creek", "Metolius River", "McKenzie River"]));
    const byName = (n) => w.lakes.find((l) => l.name === n);
    // NHD's own surface heights, where it has one (feet): Waldo 5414, Big Lake 4644, Clear Lake 3012
    expect(Math.abs(byName("Waldo Lake").heightM - 5414 * 0.3048)).toBeLessThan(3);
    expect(Math.abs(byName("Big Lake").heightM - 4644 * 0.3048)).toBeLessThan(3);
    expect(Math.abs(byName("Clear Lake").heightM - 3012 * 0.3048)).toBeLessThan(4);
    // the triangles cover each lake's stated area
    for (const l of w.lakes) {
      let a = 0;
      for (let i = l.i0; i < l.i0 + l.ni; i += 3) {
        const [p, q, r] = [w.idx[i], w.idx[i + 1], w.idx[i + 2]].map((k) => [w.xy[2 * k], w.xy[2 * k + 1]]);
        a += ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) / 2;
      }
      expect(a).toBeGreaterThan(0);
      expect(Math.abs(a / 1e4 - l.areaHa)).toBeLessThanOrEqual(Math.max(1, 0.05 * l.areaHa));
    }
    expect(bin("water.bin").byteLength).toBeLessThan(500 * 1024);
  });

  it("reads a small file field by field, with an unnamed lake", () => {
    const w = decodeWater(wtr1({ lakes: [[0xffff, 1500, 3, [[0, 0], [100, 0], [0, 100]], [0, 1, 2]], [0, 900, 1, [[10, 10], [20, 10], [10, 20]], [2, 1, 0]]] }));
    expect(w.lakes.map((l) => [l.name, l.heightM, l.v0, l.nv, l.i0, l.ni])).toEqual([["", 1500, 0, 3, 0, 3], ["A", 900, 3, 3, 3, 3]]);
    expect(Array.from(w.idx)).toEqual([0, 1, 2, 5, 4, 3]);
    expect(Array.from(w.xy.slice(0, 4))).toEqual([0, 0, 100, 0]);
    expect(w.rivers).toEqual([{ name: "B", p0: 0, np: 2 }]);
    expect(Array.from(w.rxy)).toEqual([0, 0, 400, 0]);
  });

  it("rejects anything that is not a whole, consistent WTR1 file", () => {
    bad(new ArrayBuffer(3), "bad magic");
    const notMagic = wtr1();
    new DataView(notMagic).setUint32(0, 0x54524e31, false);
    bad(notMagic, "bad magic");
    bad(wtr1({ version: 2 }), "unsupported version");
    bad(wtr1().slice(0, 26), "truncated");
    bad(wtr1().slice(0, 25), "truncated");
    bad(wtr1().slice(0, 40), "truncated");
    const long = new Uint8Array(wtr1().byteLength + 2);
    long.set(new Uint8Array(wtr1()));
    bad(long.buffer, "wrong length");
    bad(wtr1({ lakes: [[7, 1500, 3, [[0, 0], [100, 0], [0, 100]], [0, 1, 2]]] }), "bad name");
    bad(wtr1({ lakes: [[0, 1500, 3, [[0, 0], [100, 0], [0, 100]], [0, 1]]] }), "bad triangles");
    bad(wtr1({ lakes: [[0, 1500, 3, [[0, 0], [100, 0], [0, 100]], [0, 1, 3]]] }), "bad index");
    bad(wtr1({ rivers: [[1, [[0, 0]]]] }), "short river");
    expect(() => decodeWater("nope")).toThrow(FormatError);
  });

  it("checks that the lake and river counts add up", () => {
    // header totals that disagree with the records (lengths kept consistent)
    const lakes = [[0, 1500, 3, [[0, 0], [100, 0], [0, 100]], [0, 1, 2]], [0, 1500, 3, [[0, 0], [100, 0], [0, 100]], [0, 1, 2]]];
    const a = wtr1({ lakes });
    const v = new DataView(a);
    // move 3 vertices' worth of bytes from vertices to indices: 12 bytes = 6 indices
    v.setUint32(12, 3, true);
    v.setUint32(16, 12, true);
    bad(a, "counts do not add up");
    const c = wtr1({ rivers: [[1, [[0, 0], [400, 0], [800, 0]]]] });
    const vc = new DataView(c);
    // the river record claims two points; the header three
    const recAt = c.byteLength - 3 * 4 - 4;
    vc.setUint16(recAt + 2, 2, true);
    bad(c, "counts do not add up");
  });
});

describe("water meshes", () => {
  const w = decodeWater(wtr1({ lakes: [[0, 1500, 3, [[0, 0], [100, 0], [0, 100]], [0, 1, 2]]], rivers: [[1, [[0, 0], [250, 0]]], [1, [[1000, 1000], [1000, 1040]]]] }));

  it("puts each lake flat at its height: x km, height km, z = -north km", () => {
    const m = lakeMesh(w);
    expect(Array.from(m.verts)).toEqual(Array.from(new Float32Array([0, 1.5, -0, 0.1, 1.5, -0, 0, 1.5, -0.1])));
    expect(m.count).toBe(3);
    expect(m.idx).toBe(w.idx);
  });

  it("follows the terrain at most every 100 m and builds one quad a segment", () => {
    const asked = [];
    const m = riverMesh(w, (x, n) => { asked.push([x, n]); return x > 0.2 ? null : 1200; });
    // 250 m: three segments of 83 m; 40 m: one
    expect(RIVER_STEP_KM).toBe(0.1);
    expect(asked.map(([x, n]) => [+x.toFixed(4), n])).toEqual([[0, 0], [0.0833, 0], [0.1667, 0], [0.25, 0], [1, 1], [1, 1.04]]);
    expect(m.count).toBe(4 * 6);
    expect(m.verts).toHaveLength(4 * 4 * 7);
    // first corner: its point (height 1.2 km), the segment's far end, minus half
    // its width (a name without one: 10 m)
    expect(Array.from(m.verts.slice(0, 7)).map((x) => +x.toFixed(4) + 0)).toEqual([0, 1.2, 0, 0.0833, 1.2, 0, -0.005]);
    // the far end's corners carry the near end and flipped sides
    expect(Array.from(m.verts.slice(14, 21)).map((x) => +x.toFixed(4) + 0)).toEqual([0.0833, 1.2, 0, 0, 1.2, 0, 0.005]);
    // outside the grids the height is 0
    expect(m.verts[3 * 28 + 1]).toBe(0);
    expect(Array.from(m.idx.slice(0, 12))).toEqual([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  });

  it("ships a lake and a river program from one fragment shader", () => {
    const lake = waterSource("lake");
    const river = waterSource("river");
    expect(lake.vs).toMatch(/^#version 300 es/);
    expect(lake.vs).not.toContain("aOther");
    expect(river.vs).toContain("attribute vec3 aOther;");
    expect(river.vs).toContain("uniform float uWidth;");
    expect(lake.fs).toBe(river.fs);
    expect(lake.fs).toContain("uniform float uRiver;");
  });

  it("keeps open water a dark slate, not black, when no sun is up", () => {
    const { fs } = waterSource("lake");
    expect(fs).toContain("vec3 body = mix(vec3(0.035, 0.075, 0.09), vec3(0.4, 0.45, 0.5), 1.0 - smoothstep(0.35, 0.7, uSunK)) * (uAmb * 1.3 + uSun * 0.3);");
  });
});

describe("river widths", () => {
  const real = decodeWater(bin("water.bin"));
  it("knows every river of the asset and widens each by its own", () => {
    expect([...new Set(real.rivers.map((r) => r.name))].sort()).toEqual(Object.keys(RIVER_KM).sort());
    const m = riverMesh(real, () => 1000);
    m.segs.forEach((g, i) => expect(Math.abs(m.verts[i * 28 + 6])).toBeCloseTo(RIVER_KM[real.rivers[g.r].name] / 2, 6));
  });
  it("draws the true width, at least a few pixels, and fades what is thinner", () => {
    const { vs, fs } = waterSource("river");
    expect(vs).toContain("float wide = max(half_, uWidth) * aFlow.x;");
    expect(vs).toContain(`vShare = mix(${RIVER_MIN.toFixed(2)}, 1.0, min(1.0, half_ / uWidth));`);
    expect(fs).toContain("* vShare, uRiver);");
    expect(waterSource("lake").vs).toContain("vShare = 1.0;");
  });
});

describe("the banks of the Deschutes (river.bin)", () => {
  const w = decodeWater(bin("river.bin"));
  // a slope to the north, 1 m in 100
  const slope = (x, n) => 1100 + n * 10;
  it("holds one draped river and flat ponds, all inside the scene", () => {
    expect(w.lakes.filter((l) => l.heightM === 65535).map((l) => l.name)).toEqual(["Deschutes River"]);
    expect(w.lakes.length).toBeGreaterThan(30);
    expect(w.rivers).toHaveLength(0);
    for (let k = 0; k < w.xy.length; k += 2) {
      expect(w.xy[k] / 1000).toBeGreaterThan(-15.5);
      expect(w.xy[k] / 1000).toBeLessThan(36);
    }
  });
  it("leaves lakes with a height of their own alone, and stands at sea level off the map", () => {
    const lake = { ...w, lakes: [{ ...w.lakes[0], heightM: 1500 }, w.lakes[1]] };
    const m = banksMesh(lake, () => null);
    expect(m.verts[3 * lake.lakes[0].v0 + 1]).toBeCloseTo(1.5, 6);
    expect(m.verts[3 * lake.lakes[1].v0 + 1]).toBeCloseTo(0.0012, 6);
  });
  it("lays the river on the slope and every pond flat at its lowest shore", () => {
    const m = banksMesh(w, slope);
    const y = (k) => m.verts[3 * k + 1];
    for (const l of w.lakes) {
      const n = Array.from({ length: l.nv }, (_, i) => w.xy[2 * (l.v0 + i) + 1] / 1000);
      const low = (1100 + Math.min(...n) * 10) / 1000;
      for (let i = 0; i < l.nv; i += 7) {
        const want = l.heightM === 65535 ? slope(0, n[i]) / 1000 : low;
        expect(y(l.v0 + i) - want).toBeCloseTo(0.0012, 5);
      }
    }
  });
  it("marks the river's line only where its banks are", () => {
    const line = decodeWater(bin("water.bin"));
    const at = riverMesh(line, slope, undefined, banksAt(w));
    const sides = (name, near) => at.segs.map((s, i) => [s, Math.abs(at.verts[i * 28 + 6])]).filter(([s]) => line.rivers[s.r].name === name && near(s)).map(([, side]) => side >= 1);
    const inBend = sides("Deschutes River", (s) => s.n > -8 && s.n < 1);
    expect(inBend.filter(Boolean).length / inBend.length).toBeGreaterThan(0.85);
    expect(sides("Metolius River", () => true).some(Boolean)).toBe(false);
  });
});
