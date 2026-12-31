// The ground's colour from the pictures (shaders.js, ground.webp): where
// its parts lie, what the months do to it, and how the renderer uses it.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve as path } from "node:path";
import { EDGES, FADE_PX, FINE, FINE_COVER, FINE_WHOLE, LAND, landMatches, MONTHS, season, LAND_SIZE, TREE_KM, WIDE, WIDE_COVER } from "../../../blog/public/js/terrain/shaders.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { meshOf } from "../../../blog/public/js/terrain/mesh.js";
import { resolve } from "../../../blog/public/js/terrain/light.js";
import { source } from "../../../blog/public/js/terrain/shaders.js";
import { mockGL, called } from "./mockgl.js";
import { bin, trn } from "./data.js";

const PARTS = { FINE, FINE_COVER, FINE_WHOLE, WIDE, WIDE_COVER };
// width and height of a lossy WebP file
const webp = (name) => {
  const b = readFileSync(path(process.cwd(), "../blog/public/terrain", name));
  expect(b.toString("latin1", 12, 16)).toBe("VP8 ");
  return { width: b.readUInt16LE(26) & 16383, height: b.readUInt16LE(28) & 16383 };
};

describe("the picture of the ground", () => {
  it("comes in two sizes that the code knows, and no other", () => {
    expect(webp("ground.webp")).toEqual({ width: LAND_SIZE[0], height: LAND_SIZE[1] });
    expect(landMatches(webp("ground.webp")) && landMatches(webp("ground-small.webp"))).toBe(true);
    expect(webp("ground-small.webp").width).toBe(LAND_SIZE[0] / 2);
    expect(landMatches({ width: LAND_SIZE[0], height: LAND_SIZE[1] / 2 })).toBe(false);
  });

  it("holds its parts side by side", () => {
    const list = Object.values(PARTS);
    for (const [i, a] of list.entries()) {
      expect(a.at[0] + a.size[0]).toBeLessThanOrEqual(LAND_SIZE[0]);
      expect(a.at[1] + a.size[1]).toBeLessThanOrEqual(LAND_SIZE[1]);
      for (const b of list.slice(i + 1)) {
        expect([0, 1].some((k) => a.at[k] + a.size[k] <= b.at[k] || b.at[k] + b.size[k] <= a.at[k])).toBe(true);
      }
    }
  });

  it("lays the fine parts over one another and the wide one over the whole map", () => {
    const west = ({ geo: [x, , c] }) => x - c / 2, north = ({ geo: [, n, c] }) => n + c / 2, span = ({ size, geo }) => size.map((s) => s * geo[2]);
    for (const p of [FINE_COVER, FINE_WHOLE]) {
      expect(west(p)).toBeCloseTo(west(FINE), 6);
      expect(north(p)).toBeCloseTo(north(FINE), 6);
      expect(span(p)[0]).toBeCloseTo(span(FINE)[0], 6);
      expect(span(p)[1]).toBeCloseTo(span(FINE)[1], 6);
    }
    const w = decode(bin("terrain-wide.bin"));
    expect(WIDE.size).toEqual([w.w, w.h]);
    expect(WIDE.geo[0]).toBeCloseTo(w.x0 / 1000, 2);
    expect(WIDE.geo[1]).toBeCloseTo(w.y0 / 1000, 2);
    // Bend and the Three Sisters are in the fine part
    for (const [x, n] of [[24.4, -1.3], [-11.9, 3.7]]) {
      expect(x).toBeGreaterThan(west(FINE) + 1);
      expect(x).toBeLessThan(west(FINE) + span(FINE)[0] - 1);
      expect(Math.abs(n)).toBeLessThan(14);
    }
  });
});

describe("the seasons", () => {
  it("leave July as the photos show it, and pass smoothly from month to month", () => {
    expect(season(Date.UTC(2026, 6, 15))).toEqual([1, 1, 1]);
    for (let m = 0; m < 12; m++) season(Date.UTC(2026, m, 15)).forEach((v, c) => expect(v).toBeCloseTo(MONTHS[m][c], 6));
    let was = season(Date.UTC(2025, 11, 1));
    for (let d = 1; d < 400; d++) {
      const now = season(Date.UTC(2025, 11, 1 + d));
      now.forEach((v, c) => expect(Math.abs(v - was[c])).toBeLessThan(0.02));
      was = now;
    }
  });
  it("turn the fields brown in winter: far more red against green than in summer", () => {
    const [r, g] = season(Date.UTC(2026, 0, 15));
    expect(r / g).toBeGreaterThan(1.3);
  });
});

describe("the ground's colour in the renderer", () => {
  const frame = (o = {}) => ({ inv: new Float32Array(16), mvp: new Float32Array(16), eye: [0, 3, 0], exag: 1.5, fogK: [8, 0.02], snowKm: 2.25, contour: 100, route: 0, routeProgress: 0, ...o });
  const L = resolve(0.5);
  const u = (gl, fn, name) => called(gl, fn).filter((c) => c[1] && c[1].name === name).map((c) => Array.from([c[2]].flat()).map(Number));
  function setup() {
    const gl = mockGL();
    const r = createRenderer(gl);
    const t = decode(trn(3, 2, [100, 5, -2, 3, 1, 1], { x0: -100, y0: 200 }));
    r.setGrid("wide", t, meshOf(t), 1.5);
    gl.calls.length = 0;
    return { gl, r };
  }
  const land = { img: { width: LAND_SIZE[0], height: LAND_SIZE[1] }, season: [1.4, 1, 1.1] };

  it("stays off until there is a picture, then binds it on unit 7 with the season", () => {
    const { gl, r } = setup();
    r.draw(frame(), L);
    expect(u(gl, "uniform1f", "uLandOn")).toEqual([[0]]);
    r.setLand(land);
    // as stored: no colour conversion on the way, and the usual one afterwards
    expect(called(gl, "texImage2D").at(-1).at(-1)).toBe(land.img);
    expect(called(gl, "pixelStorei").filter((c) => c[1] === "UNPACK_COLORSPACE_CONVERSION_WEBGL").map((c) => c[2])).toEqual(["NONE", "BROWSER_DEFAULT_WEBGL"]);
    gl.calls.length = 0;
    r.draw(frame(), L);
    expect(u(gl, "uniform1f", "uLandOn")).toEqual([[1]]);
    expect(u(gl, "uniform1i", "uLand")).toEqual([[7]]);
    expect(u(gl, "uniform3fv", "uSeason")).toEqual([[1.4, 1, 1.1]]);
  });

  it("knows how much of the forest stands and how large a tree looks", () => {
    const { gl, r } = setup();
    r.setLand(land);
    gl.calls.length = 0;
    r.draw(frame({ trees: { list: [], stand: 0.5, pxKm: 2000, fine: 2 } }), L);
    r.draw(frame({ trees: { list: [], stand: 0, pxKm: 0, fine: 1 } }), L);
    r.draw(frame({ trees: null }), L);
    expect(u(gl, "uniform1f", "uStand")).toEqual([[0.5], [0], [0]]);
    expect(u(gl, "uniform1f", "uTreePx")).toEqual([[TREE_KM * 1000], [0], [0]]);
  });

  it("frees the picture on change, removal and dispose", () => {
    const { gl, r } = setup();
    r.setLand(null);
    expect(called(gl, "deleteTexture")).toHaveLength(0);
    r.setLand(land);
    r.setLand(land);
    expect(called(gl, "deleteTexture")).toHaveLength(1);
    r.setLand(null);
    expect(called(gl, "deleteTexture")).toHaveLength(2);
    r.setLand(land);
    gl.calls.length = 0;
    r.dispose();
    expect(called(gl, "deleteTexture").length).toBeGreaterThanOrEqual(2);
  });

  it("is applied before the snow, the shadows and the fog, and feeds the snow's canopy", () => {
    const { fs } = source("surface", true);
    expect(fs).toContain(LAND);
    const at = (s) => fs.indexOf(s, fs.indexOf("void main"));
    expect(at("vec4 land = landAt(landEdge(xn));")).toBeGreaterThan(0);
    expect(at("vec4 land = landAt(landEdge(xn));")).toBeLessThan(at("snowCover(xn"));
    expect(at("snowCover(xn")).toBeLessThan(at("alb * shineIn(lam"));
    expect(fs).toContain("float canopy = gCanopy >= 0.0 ? gCanopy :");
    // the ground's fine tone only where snow leaves some of it to see
    expect(fs).toContain("if (uLandOn > 0.5 && sn < 0.97) alb *= landTone(xn, dx, dy);");
    // the angle is set before the snow uses it; straight down it changes nothing
    expect(fs).toContain("float gLook = 1.0;");
    expect(at("gLook = clamp(")).toBeGreaterThan(0);
    expect(at("gLook = clamp(")).toBeLessThan(at("landAt("));
    expect(fs).toMatch(/return c \* pow\(1\.0 - canopy \* .*, gLook\);/);
  });

  it("takes on the trees' colour just where the trees themselves fade", () => {
    expect(source("surface", true).fs).toContain(`smoothstep(${FADE_PX[0].toFixed(1)}, ${FADE_PX[1].toFixed(1)}, px)`);
  });
});

describe("the land beyond the map", () => {
  it("has the height of the map's own edges and a plausible colour", () => {
    const w = decode(bin("terrain-wide.bin"));
    for (const [side, c0] of [["west", 0], ["east", w.w - 8]]) {
      let m = 0;
      for (let r = 0; r < w.h; r++) for (let c = c0; c < c0 + 8; c++) m += w.heights[r * w.w + c] / (8 * w.h);
      expect(Math.abs(EDGES[side].km - m / 1000)).toBeLessThan(0.02);
    }
    // forest to the west, sage to the east
    expect(EDGES.west.rgb[1]).toBeGreaterThan(EDGES.west.rgb[0]);
    expect(EDGES.east.rgb[0]).toBeGreaterThan(EDGES.east.rgb[1]);
  });
  it("fills only rays below the horizon, last, and hides the sun and moon behind it", () => {
    const { fs } = source("sky", true);
    expect(fs).toContain("if (dir.y >= 0.0) return col;");
    expect(fs).toContain("return through(col, alb * shine(max(uLight.y, 0.0), 1.0), clearAir(d));");
    expect(fs.indexOf("col = beyond(dir, col);")).toBeGreaterThan(fs.indexOf("col += moon(dir) * open"));
    expect(fs).toContain("uDisc * cov * open");
  });
});
