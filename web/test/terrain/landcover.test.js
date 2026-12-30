// Land cover: the asset (Annual NLCD 2024 and LANDFIRE 2024, built once), its
// painting into one texture and the renderer's use of it.
import { describe, expect, it } from "vitest";
import { decodeLandCover, classColours, landTexture, WATER, WATER_REFLECTANCE, EDGES, GLSL } from "../../../blog/public/js/terrain/landcover.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { source } from "../../../blog/public/js/terrain/shaders.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { meshOf } from "../../../blog/public/js/terrain/mesh.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { mockGL, called } from "./mockgl.js";
import { bin, trn } from "./data.js";

const CLASSES = ["none", "water", "urban", "lava", "rock", "ice", "ponderosa", "mixed conifer", "juniper", "sagebrush", "shrub", "grass", "crops", "wetland", "dry grass"];
const land = decodeLandCover(bin("landcover.bin"));
const core = decode(bin("terrain-core.bin"));
const wide = decode(bin("terrain-wide.bin"));

// the classes of the cells within r cells of a place, on the finest layer
function around(lat, lon, r = 3) {
  const x = (lon - core.lon0) * 111195 * Math.cos((core.lat0 * Math.PI) / 180);
  const y = (lat - core.lat0) * 111195;
  const count = {};
  const l = [land.layers[1], land.layers[0]].find((l) => x >= l.x0 && y <= l.y0 && x <= l.x0 + (l.w - 1) * l.cell && y >= l.y0 - (l.h - 1) * l.cell);
  const c0 = Math.round((x - l.x0) / l.cell);
  const r0 = Math.round((l.y0 - y) / l.cell);
  for (let j = Math.max(0, r0 - r); j <= Math.min(l.h - 1, r0 + r); j++) {
    for (let i = Math.max(0, c0 - r); i <= Math.min(l.w - 1, c0 + r); i++) {
      const name = CLASSES[l.data[j * l.w + i]];
      count[name] = (count[name] || 0) + 1;
    }
  }
  return Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
}

describe("the committed asset", () => {
  it("has one class for every vertex of the wide and core grids", () => {
    for (const [l, g] of [[land.layers[0], wide], [land.layers[1], core]]) {
      expect([l.w, l.h]).toEqual([g.w, g.h]);
      expect(l.cell).toBeCloseTo(g.cell, 3);
      expect(l.x0).toBeCloseTo(g.x0, 0);
      expect(l.y0).toBeCloseTo(g.y0, 0);
      expect(l.data.includes(0)).toBe(false);
    }
    expect(land.palette.length).toBe(CLASSES.length * 4);
  });

  it.each([
    ["the McKenzie Pass lava (Dee Wright Observatory)", 44.2607, -121.8003, "lava"],
    ["the Lava Butte flow", 43.925, -121.375, "lava"],
    ["downtown Bend", 44.0582, -121.3153, "urban"],
    ["Waldo Lake", 43.73, -122.04, "water"],
    ["the South Sister summit glaciers and scree", 44.1035, -121.7692, "rock"],
    ["the Cascade forest west of the crest", 44.15, -122.2, "mixed conifer"],
    ["the pines south of Bend", 43.95, -121.43, "ponderosa"],
    ["the high desert east of Bend", 43.95, -121.05, "sagebrush"],
  ])("shows %s", (_, lat, lon, want) => {
    expect(around(lat, lon)).toBe(want);
  });

  it("rejects anything that is not a whole, consistent LCV1 file", () => {
    const good = new Uint8Array(bin("landcover.bin"));
    const change = (fn, len = good.length) => {
      const b = good.slice(0, len);
      fn(new DataView(b.buffer));
      return b.buffer;
    };
    const head = 6 + CLASSES.length * 4;
    for (const [buf, why] of [
      [new ArrayBuffer(3), "not a land cover"],
      [change((v) => v.setUint8(0, 0)), "not a land cover"],
      [change((v) => v.setUint8(4, 0)), "header"],
      [change((v) => v.setUint8(5, 1)), "header"],
      [change(() => {}, 20), "header"],
      [change(() => {}, head + 8), "layer header"],
      [change((v) => v.setUint16(head, 0, true)), "layer"],
      [change((v) => v.setFloat32(head + 4, NaN, true)), "layer"],
      [change(() => {}, head + 100), "layer"],
      [change((v) => v.setUint8(head + 16, 200)), "class"],
      [new Uint8Array([...good, 0]).buffer, "length"],
    ]) expect(() => decodeLandCover(buf)).toThrow(why);
  });
});

describe("painting", () => {
  const small = { palette: new Uint8Array([0, 0, 0, 0, 200, 100, 50, 255, 10, 20, 30, 90]), layers: [{ w: 3, h: 2, x0: -1000, y0: 2000, cell: 250, data: new Uint8Array([1, 2, 1, 2, 1, 2]) }, { w: 2, h: 1, x0: 0, y0: 500, cell: 75, data: new Uint8Array([2, 1]) }] };
  const texel = (t, x, y) => Array.from(t.px.subarray((y * t.w + x) * 4, (y * t.w + x) * 4 + 4));

  it("takes the haze of the imagery out, with lake water as the dark reference, and keeps the canopy", () => {
    const lin = (b) => ((b / 255 + 0.055) / 1.055) ** 2.4;
    const p = new Uint8Array([0, 0, 0, 0, 44, 67, 79, 0, 58, 81, 73, 255, 255, 255, 255, 9]);
    const c = classColours(p);
    // water comes out at its known reflectance, white stays white, black stays black
    for (let i = 0; i < 3; i++) expect(lin(c[WATER * 4 + i])).toBeCloseTo(WATER_REFLECTANCE[i], 2);
    expect(Array.from(c.subarray(12, 16))).toEqual([255, 255, 255, 9]);
    expect(Array.from(c.subarray(0, 4))).toEqual([0, 0, 0, 0]);
    expect(c[11]).toBe(255);
    // the palette itself is not touched
    expect(p[4]).toBe(44);
    // water already darker than the reference: nothing to take out
    expect(Array.from(classColours(new Uint8Array([0, 0, 0, 0, 5, 5, 5, 0, 58, 81, 73, 255])).subarray(8))).toEqual([58, 81, 73, 255]);
  });

  it("gives the committed classes the colours of the country: dark green conifers, tan sagebrush", () => {
    const c = classColours(land.palette);
    const rgb = (name) => Array.from(c.subarray(CLASSES.indexOf(name) * 4, CLASSES.indexOf(name) * 4 + 3));
    const [r, g, b] = rgb("mixed conifer");
    expect(g).toBeGreaterThan(r);
    expect(r).toBeGreaterThan(b);
    expect(g).toBeLessThan(70);
    for (const name of ["sagebrush", "juniper", "dry grass", "lava", "rock"]) {
      const [dr, dg, db] = rgb(name);
      expect(dr, name).toBeGreaterThan(dg);
      expect(dg, name).toBeGreaterThan(db);
    }
  });

  it("puts the core layer under the wide one", () => {
    const t = landTexture(small, true);
    const c = classColours(small.palette);
    expect([t.w, t.h]).toEqual([3, 3]);
    expect(t.wide).toEqual({ geo: [-1, 2, 0.25], size: [3, 2], off: 0 });
    expect(t.core).toEqual({ geo: [0, 0.5, 0.075], size: [2, 1], off: 2 });
    expect(texel(t, 1, 0)).toEqual(Array.from(c.subarray(8, 12)));
    expect(texel(t, 0, 2)).toEqual(Array.from(c.subarray(8, 12)));
    expect(texel(t, 1, 2)).toEqual(Array.from(c.subarray(4, 8)));
  });

  it("keeps only the wide layer for the lowest tier", () => {
    const t = landTexture(small, false);
    expect([t.w, t.h, t.core]).toEqual([3, 2, null]);
    const full = landTexture(land, true);
    const low = landTexture(land, false);
    expect(low.px.length).toBeLessThan(full.px.length * 0.6);
    // WebGL1 and small GPUs: one texture under 2048 a side
    expect(Math.max(full.w, full.h)).toBeLessThanOrEqual(2048);
  });
});

describe("land cover in the renderer", () => {
  const grid = () => decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200, cell: 100, minM: 1000, stepM: 0.5 }));
  const frame = { inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 3, 0], exag: 1.5, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0 };
  const L = resolve(0.5);
  const u = (gl, fn, name) => called(gl, fn).filter((c) => c[1] && c[1].name === name).map((c) => Array.from([c[2]].flat()).map(Number));
  function setup() {
    const gl = mockGL();
    const r = createRenderer(gl);
    const t = grid();
    r.setGrid("wide", t, meshOf(t), 1.5);
    gl.calls.length = 0;
    return { gl, r };
  }

  it("stays off until there is a texture, then binds it on unit 7 with both layers", () => {
    const { gl, r } = setup();
    r.draw(frame, L);
    expect(u(gl, "uniform1f", "uLandOn")).toEqual([[0]]);
    r.setLand(landTexture(land, true));
    gl.calls.length = 0;
    r.draw(frame, L);
    expect(u(gl, "uniform1f", "uLandOn")).toEqual([[1]]);
    expect(u(gl, "uniform1i", "uLand")).toEqual([[7]]);
    expect(u(gl, "uniform1f", "uLandCOff")).toEqual([[wide.h]]);
    expect(called(gl, "uniform2fv").filter((c) => c[1].name === "uLandCCells").map((c) => c[2])).toEqual([[core.w, core.h]]);
  });

  it("draws the wide layer alone without a core one", () => {
    const { gl, r } = setup();
    r.setLand(landTexture(land, false));
    gl.calls.length = 0;
    r.draw(frame, L);
    expect(u(gl, "uniform1f", "uLandCOff")).toEqual([[0]]);
    expect(called(gl, "uniform3fv").filter((c) => c[1].name === "uLandCGeo")).toHaveLength(0);
  });

  it("frees the texture on change, removal and dispose", () => {
    const { gl, r } = setup();
    r.setLand(null);
    expect(called(gl, "deleteTexture")).toHaveLength(0);
    r.setLand(landTexture(land, false));
    r.setLand(landTexture(land, true));
    expect(called(gl, "deleteTexture")).toHaveLength(1);
    r.setLand(null);
    expect(called(gl, "deleteTexture")).toHaveLength(2);
    r.setLand(landTexture(land, false));
    gl.calls.length = 0;
    r.dispose();
    expect(called(gl, "deleteTexture").length).toBeGreaterThanOrEqual(2);
  });

  it("is applied before the snow, the shadows and the fog, and feeds the snow's canopy", () => {
    const { fs } = source("surface", true);
    expect(fs).toContain(GLSL);
    const at = (s) => fs.indexOf(s, fs.indexOf("void main"));
    expect(at("alb = mix(land.rgb")).toBeGreaterThan(0);
    expect(at("alb = mix(land.rgb")).toBeLessThan(at("snowCover(xn"));
    expect(at("snowCover(xn")).toBeLessThan(at("alb * shineIn(lam"));
    expect(fs).toContain("float canopy = gCanopy >= 0.0 ? gCanopy :");
  });

  it("roughens the edges, varies the tone and hides more snow under trees at a low angle", () => {
    const { fs } = source("surface", true);
    const main = fs.slice(fs.indexOf("void main"));
    expect(main).toContain("landAt(landEdge(xn))");
    // the ground's fine tone only where snow leaves some of it to see
    expect(main).toContain("if (uLandOn > 0.5 && sn < 0.97) alb *= landTone(xn, dx, dy);");
    // the angle is set before the snow uses it; straight down it changes nothing
    expect(fs).toContain("float gLook = 1.0;");
    expect(main.indexOf("gLook = clamp(")).toBeGreaterThan(0);
    expect(main.indexOf("gLook = clamp(")).toBeLessThan(main.indexOf("snowCover(xn"));
    expect(fs).toMatch(/return c \* pow\(1\.0 - canopy \* .*, gLook\);/);
  });
});

describe("the land beyond the map", () => {
  const t = landTexture(land, false);
  // means over the outer 2 km of one side
  const strip = (c0) => {
    const rgb = [0, 0, 0];
    let m = 0;
    const n = 8 * wide.h;
    for (let r = 0; r < wide.h; r++) {
      for (let c = c0; c < c0 + 8; c++) {
        for (let k = 0; k < 3; k++) rgb[k] += t.px[(r * t.w + c) * 4 + k] / 255 / n;
        m += wide.heights[r * wide.w + c] / n;
      }
    }
    return { rgb, km: m / 1000 };
  };
  it("has the colour and height of the map's own edges", () => {
    for (const [side, c0] of [["west", 0], ["east", wide.w - 8]]) {
      const got = strip(c0);
      EDGES[side].rgb.forEach((v, k) => expect(v).toBeCloseTo(got.rgb[k], 2));
      expect(Math.abs(EDGES[side].km - got.km)).toBeLessThan(0.02);
    }
  });
  it("fills only rays below the horizon, last, and hides the sun and moon behind it", () => {
    const { fs } = source("sky", true);
    expect(fs).toContain("if (dir.y >= 0.0) return col;");
    expect(fs).toContain("return mix(col, alb * shine(max(uLight.y, 0.0), 1.0), clearAir(d));");
    expect(fs.indexOf("col = beyond(dir, col);")).toBeGreaterThan(fs.indexOf("col += moon(dir) * open"));
    expect(fs).toContain("uDisc * cov * open");
  });
});
