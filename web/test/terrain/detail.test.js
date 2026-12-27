import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { decode } from "../../../blog/public/js/terrain/format.js";
import { EXAG } from "../../../blog/public/js/terrain/shots.js";
import { BAKED_VEXAG, EXTENT, GLSL, RANGE_S, TIERS, applyDetail, glParams, matches, rect, tierFor, uploadPlan, urlFor } from "../../../blog/public/js/terrain/detail.js";
import { bin } from "./data.js";

const dir = resolve(process.cwd(), "../blog/public/terrain") + "/";
const doc = JSON.parse(readFileSync(dir + "detail/detail.json", "utf8"));

describe("detail asset table", () => {
  it("matches detail.json and the files on disk", () => {
    expect(doc.rangeS).toBe(RANGE_S);
    expect(doc.vexag).toBe(BAKED_VEXAG);
    expect(BAKED_VEXAG).toBe(EXAG);
    expect(doc.lon0).toBe(EXTENT.lon0);
    expect(doc.lat0).toBe(EXTENT.lat0);
    expect(doc.x0M).toBe(EXTENT.x0);
    expect(doc.y0M).toBe(EXTENT.y0);
    expect(doc.extentXM).toBe(EXTENT.widthM);
    expect(doc.extentYM).toBe(EXTENT.heightM);
    for (const t of doc.tiers) {
      const e = TIERS[t.name];
      expect([e.w, e.h, e.cellM, e.bytes]).toEqual([t.w, t.h, t.cellM, t.bytes]);
      expect("/public/terrain/" + t.file).toBe(e.url);
      expect(statSync(dir + t.file).size).toBe(e.bytes);
      expect(e.w * e.cellM).toBe(EXTENT.widthM);
      expect(e.h * e.cellM).toBe(EXTENT.heightM);
    }
    expect(doc.tiers).toHaveLength(Object.keys(TIERS).length);
  });

  it("fits the budgets and the first mip level of t3 is t2", () => {
    expect(TIERS.t2.bytes).toBeLessThanOrEqual(400 * 1024);
    expect(TIERS.t3.bytes).toBeLessThanOrEqual(1.5 * 1024 * 1024);
    expect([TIERS.t3.w / 2, TIERS.t3.h / 2, TIERS.t3.cellM * 2]).toEqual([TIERS.t2.w, TIERS.t2.h, TIERS.t2.cellM]);
    expect(TIERS.t3.levels).toBe(12);
    expect(TIERS.t2.levels).toBe(11);
    expect(TIERS.t3.gpuBytes).toBe(Math.round((2172 * 2490 * 16) / 3));
  });

  it("is the extent of the committed core grid", () => {
    const core = decode(bin("terrain-core.bin"));
    expect(matches(core)).toBe(true);
    for (const k of [{ lon0: 0 }, { lat0: 0 }, { x0: core.x0 + 5 }, { y0: core.y0 + 5 }, { w: core.w + 1 }, { h: core.h + 1 }]) {
      expect(matches({ ...core, ...k })).toBe(false);
    }
    const [west, north, iw, ih] = rect(core);
    expect(west).toBeCloseTo(core.x0 / 1000);
    expect(north).toBeCloseTo(core.y0 / 1000);
    expect(1 / iw).toBeCloseTo(EXTENT.widthM / 1000);
    expect(1 / ih).toBeCloseTo(EXTENT.heightM / 1000);
  });

  it("reads the fine grid with the unchanged TRN1 decoder", () => {
    const core = decode(bin("terrain-core.bin"));
    const fine = decode(bin("terrain-core-fine.bin"));
    expect(fine.cell).toBe(30);
    expect([fine.lon0, fine.lat0, fine.x0, fine.y0]).toEqual([core.lon0, core.lat0, core.x0, core.y0]);
    expect(fine.heights).toHaveLength(fine.w * fine.h);
    expect((fine.w - 1) * fine.cell).toBeGreaterThan(core.cell * (core.w - 2));
    expect((fine.w - 1) * fine.cell).toBeLessThanOrEqual(core.cell * (core.w - 1));
    const range = fine.heights.reduce((a, v) => [Math.min(a[0], v), Math.max(a[1], v)], [Infinity, -Infinity]);
    expect(range[1]).toBeGreaterThan(3100);
    expect(range[0]).toBeGreaterThan(900);
  });
});

describe("tierFor", () => {
  const good = { maxTextureSize: 8192, gl2: true, deviceMemory: 8 };
  it("picks by capability", () => {
    expect(tierFor(good)).toBe("t3");
    expect(tierFor({ ...good, deviceMemory: undefined })).toBe("t2");
    expect(tierFor({ ...good, deviceMemory: 4 })).toBe("t2");
    expect(tierFor({ ...good, coarse: true })).toBe("t2");
    expect(tierFor({ ...good, gl2: false })).toBe("t2");
    expect(tierFor({ ...good, maxTextureSize: 2048 })).toBe("t2");
    expect(tierFor({ ...good, maxTextureSize: 1245 })).toBe("t2");
  });
  it("loads nothing when it should not", () => {
    expect(tierFor({ ...good, saveData: true })).toBeNull();
    expect(tierFor({ ...good, maxTextureSize: 1024 })).toBeNull();
    expect(tierFor({ gl2: true })).toBeNull();
  });
});

describe("urlFor and uploadPlan", () => {
  it("resolves URLs", () => {
    expect(urlFor("t3")).toBe("/public/terrain/detail/terrain-detail-t3.jpg");
    expect(urlFor("t2", (u) => u + "?v=1")).toBe("/public/terrain/detail/terrain-detail-t2.jpg?v=1");
  });

  it("plans a WebGL2 upload with mips", () => {
    const p = uploadPlan("t3", { gl2: true, maxAnisotropy: 16 });
    expect(p).toMatchObject({ tier: "t3", width: 2172, height: 2490, levels: 12, internalFormat: "RGBA8", format: "RGBA", type: "UNSIGNED_BYTE", generateMipmap: true, minFilter: "LINEAR_MIPMAP_LINEAR", magFilter: "LINEAR", wrapS: "CLAMP_TO_EDGE", wrapT: "CLAMP_TO_EDGE", anisotropy: 4, gpuBytes: TIERS.t3.gpuBytes });
    expect(p.decode).toEqual({ colorSpaceConversion: "none", premultiplyAlpha: "none", imageOrientation: "none" });
    expect(p.pixelStore.UNPACK_FLIP_Y_WEBGL).toBe(false);
  });

  it("plans a WebGL1 upload: no mips for a non power of two size", () => {
    const p = uploadPlan("t2", { gl2: false });
    expect(p).toMatchObject({ levels: 1, internalFormat: "RGBA", generateMipmap: false, minFilter: "LINEAR", anisotropy: 0, gpuBytes: 1086 * 1245 * 4 });
  });

  it("keeps mips in WebGL1 for a power of two size", () => {
    const saved = { ...TIERS.t2 };
    try {
      Object.assign(TIERS.t2, { w: 1024, h: 512, levels: 11, gpuBytes: 7 });
      expect(uploadPlan("t2", { gl2: false })).toMatchObject({ levels: 11, generateMipmap: true, gpuBytes: 7 });
      TIERS.t2.h = 500;
      expect(uploadPlan("t2", { gl2: false }).generateMipmap).toBe(false);
    } finally {
      Object.assign(TIERS.t2, saved);
    }
  });

  it("maps constant names onto a context", () => {
    const names = ["TEXTURE_2D", "RGBA8", "RGBA", "UNSIGNED_BYTE", "LINEAR_MIPMAP_LINEAR", "LINEAR", "CLAMP_TO_EDGE", "UNPACK_COLORSPACE_CONVERSION_WEBGL", "UNPACK_PREMULTIPLY_ALPHA_WEBGL", "UNPACK_FLIP_Y_WEBGL", "NONE"];
    const gl = Object.fromEntries(names.map((n, i) => [n, 100 + i]));
    const g = glParams(gl, uploadPlan("t3", { gl2: true }));
    expect(g).toEqual({
      target: 100, internalFormat: 101, format: 102, type: 103, minFilter: 104, magFilter: 105, wrapS: 106, wrapT: 106,
      pixelStore: [[107, 110], [108, false], [109, false]],
    });
  });
});

describe("applyDetail", () => {
  it("leaves flat ground flat with a zero residual", () => {
    const { n, ao } = applyDetail([0, 1, 0], [128, 128, 255], 1);
    expect(n).toEqual([-0, 1, 0]);
    expect(ao).toBe(1);
  });
  it("tilts the normal by the residual slope, east and north", () => {
    const e = applyDetail([0, 1, 0], [255, 128, 128], 1);
    expect(e.n[0]).toBeCloseTo(-RANGE_S / Math.hypot(RANGE_S, 1));
    expect(e.n[2]).toBe(0);
    expect(e.ao).toBeCloseTo(128 / 255);
    const n = applyDetail([0, 1, 0], [128, 255, 255], 1);
    expect(n.n[2]).toBeCloseTo(RANGE_S / Math.hypot(RANGE_S, 1));
  });
  it("adds the residual to the slope of the mesh normal", () => {
    // a mesh slope of 0.5 climbing east has the normal (-0.5, 1, 0) / |.|
    const l = Math.hypot(0.5, 1);
    const { n } = applyDetail([-0.5 / l, 1 / l, 0], [255, 128, 255], 1);
    const m = Math.hypot(0.5 + RANGE_S, 1);
    expect(n[0]).toBeCloseTo(-(0.5 + RANGE_S) / m);
    expect(n[1]).toBeCloseTo(1 / m);
  });
  it("fades with amt", () => {
    const { n, ao } = applyDetail([0, 1, 0], [255, 255, 0], 0);
    expect(n).toEqual([-0, 1, 0]);
    expect(ao).toBe(1);
    expect(applyDetail([0, 1, 0], [255, 128, 0], 0.5).ao).toBe(0.5);
  });
});

describe("GLSL", () => {
  it("declares only uDetail uniforms and the helper functions", () => {
    const uniforms = [...GLSL.matchAll(/uniform\s+\w+\s+(\w+);/g)].map((m) => m[1]);
    expect(uniforms).toEqual(["uDetail", "uDetailRect", "uDetailFade", "uDetailAmt"]);
    for (const f of ["detailUV", "detailTexel", "detailAmount", "detailNormal", "detailAO"]) expect(GLSL).toContain(`${f}(`);
    expect(GLSL.split("{").length).toBe(GLSL.split("}").length);
    expect(GLSL).toContain("* 0.6 *");
    expect(GLSL).not.toContain("undefined");
  });
});
