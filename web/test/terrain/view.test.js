import { describe, expect, it } from "vitest";
import { perspective, lookAt, multiply, project, invert } from "../../../blog/public/js/terrain/mat.js";
import { decide, slowFirstFrame, pixelRatio, readEnv, FIRST_FRAME_BUDGET_MS } from "../../../blog/public/js/terrain/caps.js";
import { worldPoint, occluded, place } from "../../../blog/public/js/terrain/labels.js";
import { header, programs, source } from "../../../blog/public/js/terrain/shaders.js";
import { dirFrom, PRESETS, mixPreset, resolve, themeBlend, firstLight, THEME_MS } from "../../../blog/public/js/terrain/light.js";

const IDENT = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

describe("mat", () => {
  it("builds a perspective matrix with optional shifts", () => {
    const p = perspective(Math.PI / 2, 2, 1, 11);
    expect(p[0]).toBeCloseTo(0.5);
    expect(p[5]).toBeCloseTo(1);
    expect(p[8]).toBe(-0);
    expect(p[11]).toBe(-1);
    const s = perspective(Math.PI / 2, 2, 1, 11, 0.1, 0.2);
    expect(s[8]).toBeCloseTo(-0.4);
    expect(s[9]).toBeCloseTo(-0.2);
  });

  it("looks at a target with the default and a given up vector", () => {
    const v = lookAt([0, 0, 5], [0, 0, 0]);
    expect(project(multiply(perspective(1, 1, 0.1, 100), v), [0, 0, 0], 100, 100)).toMatchObject({ x: 50, y: 50 });
    expect(v[14]).toBeCloseTo(-5);
    const w = lookAt([5, 0, 0], [0, 0, 0], [0, 0, 1]);
    expect(w[12]).toBeCloseTo(0);
    expect(w[14]).toBeCloseTo(-5);
  });

  it("multiplies column-major matrices", () => {
    const t = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 3, 4, 1]);
    expect(Array.from(multiply(IDENT, t))).toEqual(Array.from(t));
    expect(Array.from(multiply(t, IDENT))).toEqual(Array.from(t));
    const s = new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1]);
    expect(Array.from(multiply(t, s)).slice(12, 15)).toEqual([2, 3, 4]);
    expect(Array.from(multiply(s, t)).slice(12, 15)).toEqual([4, 6, 8]);
  });

  it("projects to CSS pixels and drops points behind the camera", () => {
    expect(project(IDENT, [0, 0, 0], 200, 100)).toEqual({ x: 100, y: 50, depth: 1 });
    expect(project(IDENT, [1, 1, 0], 200, 100)).toEqual({ x: 200, y: 0, depth: 1 });
    expect(project(new Float32Array(16), [1, 1, 1], 200, 100)).toBeNull();
  });

  it("inverts a view-projection matrix and refuses singular ones", () => {
    const m = multiply(perspective(0.9, 1.6, 0.05, 220, 0, 0.1), lookAt([3, 4, 5], [0, 1, 0]));
    const inv = invert(m);
    const id = multiply(inv, m);
    for (let i = 0; i < 16; i++) expect(id[i]).toBeCloseTo(i % 5 === 0 ? 1 : 0, 3);
    expect(invert(new Float32Array(16))).toBeNull();
  });
});

describe("caps.decide", () => {
  const ok = { fetch: true, gl2: true };
  it("goes static for reduced motion, save-data, low memory and few cores", () => {
    expect(decide({ ...ok, reducedMotion: true })).toEqual({ mode: "static", reason: "reduced-motion" });
    expect(decide({ ...ok, saveData: true }).reason).toBe("save-data");
    expect(decide({ ...ok, deviceMemory: 2 }).reason).toBe("low-memory");
    expect(decide({ ...ok, cores: 2 }).reason).toBe("few-cores");
    expect(decide({ gl2: true }).reason).toBe("no-fetch");
  });

  it("picks the GL level", () => {
    expect(decide({ ...ok, deviceMemory: 8, cores: 8 })).toEqual({ mode: "gl2", reason: "webgl2" });
    expect(decide({ fetch: true, gl1: true, uint: true, deriv: true })).toEqual({ mode: "gl1", reason: "webgl1" });
    expect(decide({ fetch: true, gl1: true, uint: true }).reason).toBe("webgl1-missing-extensions");
    expect(decide({ fetch: true, gl1: true }).reason).toBe("webgl1-missing-extensions");
    expect(decide({ fetch: true })).toEqual({ mode: "static", reason: "no-webgl" });
  });

  it("measures the first frame against the budget", () => {
    expect(slowFirstFrame(FIRST_FRAME_BUDGET_MS)).toBe(false);
    expect(slowFirstFrame(FIRST_FRAME_BUDGET_MS + 0.1)).toBe(true);
  });

  it("caps the pixel ratio", () => {
    expect(pixelRatio(3, false)).toBe(2);
    expect(pixelRatio(3, true)).toBe(1.5);
    expect(pixelRatio(1.25, false)).toBe(1.25);
    expect(pixelRatio(0, false)).toBe(1);
  });
});

describe("caps.readEnv", () => {
  const gl = { gl2: true, gl1: false, uint: true, deriv: true };
  it("reads the browser", () => {
    const win = {
      navigator: { deviceMemory: 8, hardwareConcurrency: 6, connection: { saveData: true } },
      matchMedia: (q) => ({ matches: q.includes("reduce") }),
      fetch() {},
    };
    expect(readEnv(win, () => gl)).toEqual({ reducedMotion: true, saveData: true, deviceMemory: 8, cores: 6, fetch: true, gl2: true, gl1: false, uint: true, deriv: true, coarse: false });
  });

  it("copes with a bare window", () => {
    expect(readEnv({}, () => gl)).toMatchObject({ reducedMotion: false, saveData: false, deviceMemory: undefined, cores: undefined, fetch: false, coarse: false });
    expect(readEnv({ navigator: {} }, () => gl).saveData).toBe(false);
  });
});

describe("labels", () => {
  it("maps a peak to render space", () => {
    expect(worldPoint({ x: 2000, y: 3000, elevM: 3000 }, 1, 2)).toEqual([2, 4, -3]);
  });

  describe("occluded", () => {
    const eye = [0, 1, 0], p = [10, 1, 0];
    it("sees through low ground", () => {
      expect(occluded(eye, p, () => 0, 0, 1)).toBe(false);
      expect(occluded(eye, p, () => null, 0, 1)).toBe(false);
    });
    it("is blocked by a ridge", () => {
      expect(occluded(eye, p, (x) => (x > 4 && x < 6 ? 1500 : 0), 0, 1)).toBe(true);
    });
    it("honours the step count", () => {
      expect(occluded(eye, p, () => 5000, 0, 1, 1)).toBe(false);
    });
  });

  describe("place", () => {
    // orthographic: 10 km across the screen, w = 1
    const ortho = new Float32Array([0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    const size = { w: 1000, h: 800 };
    const eye = [0, 100, 0];
    const flat = () => 0;
    const pk = (id, name, xKm, yKm, extra = {}) => ({ id, name, elevFt: 8000, x: xKm * 1000, y: 0, elevM: yKm * 1000, ...extra });

    it("shows a label above the summit", () => {
      const [l] = place([pk("a", "Alpha", 0, 0)], ortho, eye, size, flat, 0, 1);
      expect(l).toMatchObject({ id: "a", visible: true, x: 500, y: 400 });
      expect(l.ly).toBe(400 - 26 - 30);
      expect(l.w).toBeCloseTo(Math.max(5, 10) * 6.6 + 10);
    });

    it("takes options", () => {
      const [l] = place([pk("a", "Alpha", 0, 0)], ortho, eye, size, flat, 0, 1, { lead: 10, lineH: 20, charW: 1, margin: 0 });
      expect(l.ly).toBe(400 - 30);
      expect(l.w).toBe(20);
    });

    it("hides labels behind the camera, flat worlds, off screen, and occluded", () => {
      const behind = new Float32Array(16);
      expect(place([pk("a", "A", 0, 0)], behind, eye, size, flat, 0, 1)[0].visible).toBe(false);
      expect(place([pk("a", "A", 0, 0)], ortho, eye, size, flat, 0, 0.05)[0]).toMatchObject({ visible: false, x: 0 });
      for (const [x, y] of [[-9.9, 0], [9.9, 0], [0, 9.9], [0, -10.1]]) {
        expect(place([pk("a", "A", x, y)], ortho, eye, size, flat, 0, 1)[0].visible).toBe(false);
      }
      const ridge = (xKm) => (xKm > 0.5 && xKm < 3 ? 5000 : 0);
      expect(place([pk("a", "A", 4, 0)], ortho, [0, 0, 0], size, ridge, 0, 1)[0].visible).toBe(false);
    });

    it("stacks overlapping labels and drops the ones that run out of room", () => {
      const peaks = [pk("a", "Alpha", 0, 0), pk("b", "Beta", 0.1, 0), pk("c", "Gamma", 0.2, 0), pk("far", "Far", 3, 0)];
      const out = place(peaks, ortho, eye, size, flat, 0, 1);
      const ly = Object.fromEntries(out.map((l) => [l.id, l.ly]));
      expect([ly.a, ly.b, ly.c, ly.far]).toEqual([344, 314, 284, 344]);
      const tall = place([pk("a", "Alpha", 0, 8.5), pk("b", "Beta", 0.1, 8.5)], ortho, eye, size, flat, 0, 1);
      expect(tall[0].visible).toBe(true);
      expect(tall[1].visible).toBe(false);
    });
  });
});

describe("shaders", () => {
  it("writes ESSL 3.00 headers for WebGL2", () => {
    expect(header(true, "vs", "#define X\n")).toBe("#version 300 es\n#define attribute in\n#define varying out\n#define texture2D texture\nprecision highp float;\n#define X\n");
    expect(header(true, "fs")).toContain("out vec4 fragColor;");
  });

  it("writes ESSL 1.00 headers for WebGL1", () => {
    expect(header(false, "vs")).toBe("precision highp float;\n");
    expect(header(false, "fs", "#define Y\n")).toBe("#extension GL_OES_standard_derivatives : enable\nprecision highp float;\n#define Y\n");
  });

  it("assembles every program", () => {
    expect(Object.keys(programs).sort()).toEqual(["bake", "route", "sky", "surface"]);
    for (const name of Object.keys(programs)) {
      for (const gl2 of [true, false]) {
        const s = source(name, gl2);
        expect(s.vs.endsWith(programs[name].vs)).toBe(true);
        expect(s.fs.endsWith(programs[name].fs)).toBe(true);
        expect(s.vs.startsWith(gl2 ? "#version 300 es" : "precision")).toBe(true);
      }
    }
  });
});

describe("light", () => {
  it("turns azimuth and altitude into a unit vector (z south)", () => {
    const [x, y, z] = dirFrom(0, 0);
    expect([x, y, z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 0, -1]);
    expect(dirFrom(90, 90)[1]).toBe(1);
    expect(Math.hypot(...dirFrom(152, 21))).toBeCloseTo(1);
  });

  it("mixes presets", () => {
    const m = mixPreset(PRESETS.night, PRESETS.day, 0.5);
    expect(m.alt).toBeCloseTo((PRESETS.night.alt + PRESETS.day.alt) / 2);
    expect(m.sun[0]).toBeCloseTo((PRESETS.night.sun[0] + PRESETS.day.sun[0]) / 2);
    expect(mixPreset(PRESETS.night, PRESETS.day, 0).stars).toBe(1);
    expect(mixPreset(PRESETS.night, PRESETS.day, 1).stars).toBe(0);
  });

  it("resolves a light with shadow weights", () => {
    const night = resolve(0);
    expect(night.shadowW).toEqual([1, 0, 0]);
    expect(night.glow).toBe(0);
    expect(night.dir).toEqual(dirFrom(PRESETS.night.az, PRESETS.night.alt));
    const day = resolve(1, 0, 0.4);
    expect(day.shadowW).toEqual([0, 1, 0]);
    expect(day.glow).toBe(0.4);
    const dusk = resolve(1, 1);
    expect(dusk.shadowW).toEqual([0, 0, 1]);
    expect(dusk.alt).toBe(PRESETS.dusk.alt);
    expect(resolve(0.5, 0.5).shadowW).toEqual([0.5, 0.25, 0.25]);
    expect(resolve(0, 1).alt).toBe(PRESETS.night.alt);
  });

  it("eases the theme change", () => {
    expect(THEME_MS).toBe(1100);
    expect(themeBlend(0, 1, -5)).toBe(0);
    expect(themeBlend(0, 1, 5000)).toBe(1);
    expect(themeBlend(0, 1, 550)).toBe(0.5);
    expect(themeBlend(1, 0, 50, 100)).toBe(0.5);
  });

  it("swells and settles the first light", () => {
    expect(firstLight(0)).toBe(0);
    expect(firstLight(-1)).toBe(0);
    expect(firstLight(0.6)).toBeCloseTo(0.45);
    expect(firstLight(2)).toBeCloseTo(0.9);
    expect(firstLight(4.5)).toBeCloseTo(0.45);
    expect(firstLight(9)).toBe(0);
  });
});
