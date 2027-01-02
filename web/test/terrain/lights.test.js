// Town lights: the asset, the points, Walker's law, the sky glow and the lost
// stars, then the renderer and the world around them.
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeLamps, hash, lampPoints, glowSources, glowProfile, glowTowns, walker, elevationShape, nelm, limitLoss, lampsOn, glowOn, TOWN_GLSL, LAMP_VS, AZIMUTHS, LAMP_MIN, NEAR_KM, LAMP_KNEE_KM, SODIUM } from "../../../blog/public/js/terrain/lights.js";
import { FormatError } from "../../../blog/public/js/terrain/format.js";
import { TIERS } from "../../../blog/public/js/terrain/tiers.js";
import { source, starsSource } from "../../../blog/public/js/terrain/shaders.js";
import { createRenderer } from "../../../blog/public/js/terrain/gl.js";
import { start } from "../../../blog/public/js/terrain/world.js";
import { mockGL, called } from "./mockgl.js";
import { build, MARKUP } from "./harness.js";
import { bin } from "./data.js";

afterEach(() => vi.restoreAllMocks());

const G = decodeLamps(bin("lights.bin"));
const R = 6371.0088;
const LON0 = -121.62;
const LAT0 = 44.07;
const km = (lat, lon) => [((lon - LON0) * Math.PI * R * Math.cos((LAT0 * Math.PI) / 180)) / 180, ((lat - LAT0) * Math.PI * R) / 180];
const TOWNS = { bend: km(44.0582, -121.3153), redmond: km(44.2726, -121.1739), sisters: km(44.2909, -121.5492), lapine: km(43.6704, -121.5036), southSister: km(44.1035, -121.7693) };
const flat = () => 1000;
const near = (points, [x, n], r = 4) => {
  let count = 0;
  for (let i = 0; i < points.length; i += 5) if (Math.hypot(points[i] - x, -points[i + 2] - n) < r) count++;
  return count;
};

describe("the asset", () => {
  it("has the towns lit and the wilderness dark", () => {
    const p = lampPoints(G, flat, LON0, LAT0);
    for (const t of ["bend", "redmond", "sisters", "lapine"]) expect(near(p, TOWNS[t]), t).toBeGreaterThan(20);
    expect(near(p, TOWNS.bend)).toBeGreaterThan(3 * near(p, TOWNS.sisters));
    expect(near(p, TOWNS.southSister)).toBe(0);
  });

  it("scales radiance to people by Bend's 2020 Census population", () => {
    const people = glowSources(G, LON0, LAT0).filter((s) => Math.hypot(s.x - TOWNS.bend[0], s.n - TOWNS.bend[1]) < 9).reduce((a, s) => a + s.pop, 0);
    expect(people / 99178).toBeGreaterThan(0.8);
    expect(people / 99178).toBeLessThan(1.15);
  });

  it("refuses a bad file", () => {
    const good = () => bin("lights.bin").slice(0);
    const edit = (f) => {
      const b = good();
      f(new DataView(b));
      return b;
    };
    for (const b of [new ArrayBuffer(4), edit((v) => v.setUint32(0, 0)), edit((v) => v.setUint16(4, 2, true)), edit((v) => v.setUint16(6, 0, true)), edit((v) => v.setFloat64(28, 0, true)), edit((v) => v.setFloat32(36, 0, true)), edit((v) => v.setFloat32(40, 0, true)), edit((v) => v.setFloat32(44, 0, true)), edit((v) => v.setUint16(8, 0, true)), good().slice(0, -1)]) {
      expect(() => decodeLamps(b)).toThrow(FormatError);
    }
  });
});

describe("the points", () => {
  const grid = (rad) => ({ w: rad.length, h: 1, west: LON0, north: LAT0, cell: 0.01, perPerson: 10, rad: Float32Array.from(rad) });

  it("draws none for dim cells, more for brighter ones, up to the tier's cap", () => {
    expect(lampPoints(grid([LAMP_MIN - 0.1]), flat, LON0, LAT0)).toHaveLength(0);
    expect(lampPoints(grid([1.55]), flat, LON0, LAT0)).toHaveLength(2 * 5);
    expect(lampPoints(grid([20]), flat, LON0, LAT0)).toHaveLength(25 * 5);
    expect(lampPoints(grid([200]), flat, LON0, LAT0)).toHaveLength(40 * 5);
    expect(lampPoints(grid([200]), flat, LON0, LAT0, TIERS[1].lampCap)).toHaveLength(8 * 5);
  });

  it("puts them on the ground, inside their cell, and leaves out those off the terrain", () => {
    const p = lampPoints(grid([200]), flat, LON0, LAT0);
    for (let i = 0; i < p.length; i += 5) {
      expect(p[i]).toBeGreaterThanOrEqual(0);
      expect(p[i]).toBeLessThan(0.81);
      expect(p[i + 1]).toBe(1);
      expect(p[i + 2]).toBeGreaterThanOrEqual(0);
      expect(p[i + 3]).toBeGreaterThan(0);
      expect(p[i + 3]).toBeLessThanOrEqual(1);
    }
    expect(lampPoints(grid([200]), () => null, LON0, LAT0)).toHaveLength(0);
    expect(lampPoints(grid([200]), flat, LON0, LAT0)).toEqual(p);
    expect(hash(1, 2)).not.toBe(hash(2, 1));
  });

  it("gathers the lit cells into sources at their light's centre", () => {
    const s = glowSources(grid([0, 3, 1, 0]), LON0, LAT0, 2);
    expect(s.map((q) => q.pop)).toEqual([30, 10]);
    // the first block is only its second cell, the second only its first
    const cellKm = (0.01 * Math.PI * R * Math.cos((LAT0 * Math.PI) / 180)) / 180;
    expect(s[0].x).toBeCloseTo(1.5 * cellKm, 6);
    expect(s[1].x).toBeCloseTo(2.5 * cellKm, 6);
    expect(glowSources(grid([0, 0]), LON0, LAT0, 2)).toEqual([]);
  });

  it("finds the two brightest towns for their light on the clouds", () => {
    const [a, b] = glowTowns(glowSources(G, LON0, LAT0));
    expect(Math.hypot(a[0] - TOWNS.bend[0], a[1] - TOWNS.bend[1])).toBeLessThan(3);
    expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeGreaterThan(15); // Redmond
    for (const t of [a, b]) {
      expect(t[2]).toBeGreaterThan(2);
      expect(t[2]).toBeLessThan(8);
      expect(t[3]).toBeGreaterThan(0.3);
      expect(t[3]).toBeLessThan(1.5);
    }
    for (const t of glowTowns([])) expect(t[3]).toBeCloseTo(0, 9);
  });
});

describe("sky glow", () => {
  it("follows Walker's law", () => {
    // 100,000 people 10 km away: 3.16 times the natural sky added at 45 degrees
    expect(walker(100000, 10)).toBeCloseTo(3.162, 3);
    expect(walker(100000, 20) / walker(100000, 10)).toBeCloseTo(Math.pow(2, -2.5), 6);
  });

  it("points at the town from far off and surrounds the eye inside it", () => {
    const town = [{ x: 0, n: 0, pop: 100000 }];
    // 30 km south of the town: brightest to the north (index 0)
    const far = glowProfile(town, 0, -30);
    expect(far).toHaveLength(AZIMUTHS);
    expect(far[0]).toBeCloseTo(walker(100000, Math.hypot(30, NEAR_KM)), 6);
    expect(Math.max(...far)).toBe(far[0]);
    expect(far[AZIMUTHS / 2]).toBeLessThan(0.11 * far[0]);
    // west of it: brightest to the east (a quarter turn clockwise from north)
    const west = glowProfile(town, -30, 0);
    expect(west.indexOf(Math.max(...west))).toBe(AZIMUTHS / 4);
    const inside = glowProfile(town, 0, 0, new Float32Array(AZIMUTHS));
    expect(Math.min(...inside)).toBeGreaterThan(0.9 * Math.max(...inside));
    expect(inside[0]).toBeCloseTo(walker(100000, NEAR_KM), 2);
  });

  it("is brightest at the horizon and 1 at 45 degrees", () => {
    expect(elevationShape(Math.SQRT1_2)).toBeCloseTo(1, 6);
    expect(elevationShape(0)).toBeGreaterThan(5);
    expect(elevationShape(-0.5)).toBe(elevationShape(0));
    expect(elevationShape(1)).toBeLessThan(1);
  });

  it("loses stars by the limiting magnitude of the brighter sky", () => {
    // a natural 21.9 mag/arcsec2 sky shows about magnitude 6.6
    expect(nelm(21.9)).toBeCloseTo(6.58, 2);
    expect(nelm(18)).toBeCloseTo(3.97, 2);
    expect(limitLoss(0)).toBeCloseTo(0, 9);
    expect(limitLoss(3.16)).toBeCloseTo(0.85, 1);
    expect(limitLoss(30)).toBeGreaterThan(2);
  });

  it("is dark from Bend's south and bright inside Bend", () => {
    const s = glowSources(G, LON0, LAT0);
    const inBend = Math.max(...glowProfile(s, ...TOWNS.bend));
    const summit = Math.max(...glowProfile(s, ...TOWNS.southSister));
    // inside Bend the sky is a small city's, about 19 to 20 mag/arcsec2, not a big one's
    const sqm = 21.9 - 2.5 * Math.log10(1 + inBend);
    expect(sqm).toBeGreaterThan(19);
    expect(sqm).toBeLessThan(20);
    expect(summit).toBeLessThan(0.6);
    // from the summit Bend is to the east
    const az = glowProfile(s, ...TOWNS.southSister);
    expect(az[AZIMUTHS / 4]).toBeGreaterThan(5 * az[(3 * AZIMUTHS) / 4]);
  });

  it("switches the lamps at dusk and dawn, and the glow once the sky is dark", () => {
    expect([lampsOn(5), lampsOn(0), lampsOn(-6), lampsOn(-30)]).toEqual([0, 0, 1, 1]);
    expect(lampsOn(-3)).toBeCloseTo(0.5, 6);
    expect([glowOn(0), glowOn(-3), glowOn(-12)]).toEqual([0, 0, 1]);
    expect(glowOn(-20, { alt: -5, frac: 1 })).toBe(1);
    expect(glowOn(-20, { alt: 30, frac: 1 })).toBeCloseTo(0.4, 6);
  });

  it("is its own additive term in the sky and star shaders", () => {
    const sky = source("sky", true).fs;
    expect(sky).toContain(TOWN_GLSL);
    expect(sky).toContain("col += townGlow(dir);");
    const stars = starsSource(true).vs;
    expect(stars).toContain("float lim = uLim - townLoss(w);");
    expect(LAMP_VS).toContain("uniform float uK;");
  });

  it("gives Bend's zenith a small city's sky, its edges Bortle 4 and the Cascades a dark one", () => {
    const s = glowSources(G, LON0, LAT0);
    const zenith = (at) => {
      const p = glowProfile(s, ...at);
      return 21.9 - 2.5 * Math.log10(1 + (p.reduce((a, b) => a + b, 0) / p.length) * elevationShape(1));
    };
    // the DarkSkySites report for Bend: SQM 19.40
    expect(zenith(TOWNS.bend)).toBeGreaterThan(19.3);
    expect(zenith(TOWNS.bend)).toBeLessThan(19.8);
    // Shevlin Park and the Badlands, at the edges of town: Bortle 4 (20.4 to 21.3)
    for (const edge of [km(44.08, -121.39), km(44.0, -121.2)]) {
      expect(zenith(edge)).toBeGreaterThan(20.4);
      expect(zenith(edge)).toBeLessThan(21.3);
    }
    expect(zenith(TOWNS.southSister)).toBeGreaterThan(21.7);
  });

  it("draws a share of the lamps sodium orange and the rest white LEDs, most near 3000 K", () => {
    expect(SODIUM).toBe(0.25);
    expect(LAMP_VS).toContain("aLamp.y < 0.2500 ? vec3(1.0, 0.57, 0.12)");
    expect(LAMP_VS).toContain("mix(vec3(1.0, 0.68, 0.35), vec3(1.0, 0.83, 0.65), led * led)");
    expect(LAMP_VS).toContain("max(aLamp.y - 0.2500, 0.0) / 0.7500");
  });

  it("dims a far lamp with the square of its distance, past the knee", () => {
    // the lamp's light: point area times brightness, as the shader has it
    const light = (d) => {
      const s = Math.min(1, Math.max(0, (d - 5) / 55)), spot = 3.2 + (1.8 - 3.2) * s * s * (3 - 2 * s);
      return spot * spot * Math.min(1, Math.min(1, (LAMP_KNEE_KM * LAMP_KNEE_KM) / (d * d)) * 10.24 / (spot * spot));
    };
    expect(LAMP_VS).toContain(`min(1.0, ${(LAMP_KNEE_KM * LAMP_KNEE_KM).toFixed(4)} / (d * d)) * 10.24 / (spot * spot)`);
    expect(LAMP_VS).toContain("* min(fall, 1.0) *");
    expect(light(32) / light(16)).toBeCloseTo(0.25, 6);
    expect(light(60)).toBeCloseTo(10.24 * (8 / 60) ** 2, 6);
    // Bend from its own buttes is unchanged
    expect(light(4)).toBeCloseTo(10.24, 6);
  });
});

describe("lights in the renderer", () => {
  const L = { zenith: [0, 0, 1], horizon: [0, 0, 1], dir: [0, 1, 0], sunDisc: [1, 1, 1], sunK: 1, sun: [1, 1, 1], amb: [0.1, 0.1, 0.1], fog: [0.5, 0.5, 0.5], ink: [0, 0, 0], inkK: 0, shadowW: [1, 0, 0], glow: 0, glowCol: [0, 0, 0], route: [1, 0, 0] };
  const az = new Float32Array(AZIMUTHS).fill(2);
  const frame = { mvp: new Float32Array(16), inv: new Float32Array(16), eye: [0, 0, 0], exag: 1.25, fogK: [12, 0.014], snowKm: 2, contour: 100, route: 0, routeProgress: 0, lamps: 1, town: { k: 0.5, az } };
  function setup() {
    const gl = mockGL();
    const r = createRenderer(gl);
    const t = { w: 2, h: 2, cell: 1000, x0: 0, y0: 1000, minM: 0, stepM: 1, maxM: 1, heights: new Float32Array(4) };
    const part = { first: 0, lo: 0, hi: 1, x: 0, z: 0, hx: 1, hz: 1, lods: [0, 0, 0, 0].map(() => ({ off: 0, count: 3 })), err: [0, 0, 0, 0] };
    r.setGrid("wide", t, { verts: new Float32Array(9), idx: new Uint16Array(3), list: [part] }, 1.25);
    return { gl, r };
  }
  const points = (gl) => called(gl, "drawArrays").filter((c) => c[1] === "POINTS");
  const townK = (gl) => called(gl, "uniform1f").filter((c) => c[1] && c[1].name === "uTownK").map((c) => c[2]);

  it("adds the lamps after the terrain without writing depth, and none by day", () => {
    const { gl, r } = setup();
    r.draw(frame, L);
    expect(points(gl)).toHaveLength(0);
    r.setLamps(new Float32Array(10));
    gl.calls.length = 0;
    r.draw(frame, L);
    expect(points(gl).map((c) => c[3])).toEqual([2]);
    expect(called(gl, "blendFunc").at(-1).slice(1)).toEqual(["ONE", "ONE"]);
    expect(called(gl, "depthMask").map((c) => c[1])).toEqual([false, true]);
    gl.calls.length = 0;
    r.draw({ ...frame, lamps: 0 }, L);
    expect(points(gl)).toHaveLength(0);
  });

  // a town under a valley's fog glows through it and shows no points
  it("tells the lamps of the fog they lie under", () => {
    const { gl, r } = setup();
    r.setLamps(new Float32Array(10));
    const mist = (f) => { gl.calls.length = 0; r.draw({ ...frame, fovY: 0.5, ...f }, L); return called(gl, "uniform4f").filter((c) => c[1] && c[1].name === "uMist").map((c) => c.slice(2)); };
    const [[top, sigma, west, px]] = mist({});
    expect([top, sigma, west]).toEqual([0, 0, 0]);
    expect(px).toBeGreaterThan(0);
    r.setInversion({ west: -30 });
    expect(mist({ inversion: { topKm: 1.4, sigma: 9.8, kind: "fog" } })).toEqual([[1.4, 9.8, -30, px]]);
    // the fog has gone, the lamps stay
    expect(mist({ inversion: null })).toEqual([[0, 0, 0, px]]);
  });

  it("gives the sky the glow around the eye, or switches it off", () => {
    const { gl, r } = setup();
    r.draw(frame, L);
    expect(townK(gl)).toEqual([0.5]);
    expect(called(gl, "uniform1fv").map((c) => c[2])).toEqual([az]);
    gl.calls.length = 0;
    r.draw({ ...frame, town: null }, L);
    expect(townK(gl)).toEqual([0]);
    expect(called(gl, "uniform1fv")).toHaveLength(0);
  });

  it("compiles once, replaces and drops the points and frees all", () => {
    const { gl, r } = setup();
    gl.calls.length = 0;
    r.setLamps(null);
    r.setLamps(new Float32Array(0));
    expect(called(gl, "linkProgram")).toHaveLength(0);
    r.setLamps(new Float32Array(5));
    r.setLamps(new Float32Array(10));
    expect(called(gl, "linkProgram")).toHaveLength(1);
    expect(called(gl, "deleteBuffer")).toHaveLength(1);
    r.setLamps(null);
    expect(called(gl, "deleteBuffer")).toHaveLength(2);
    gl.calls.length = 0;
    r.draw(frame, L);
    expect(points(gl)).toHaveLength(0);
    r.dispose();
    expect(called(gl, "deleteProgram")).toHaveLength(5);
  });
});

const NIGHT = "2026-12-28T05:00:00Z";
const DAY = "2026-12-21T20:03:00Z";
const HTML = MARKUP.replace('data-world-animate="0"', 'data-world-animate="1"').replace('data-world-peaks="/t/peaks.json"', 'data-world-peaks="/t/peaks.json" data-world-lights="/t/lights.bin"');
const file = (name) => () => Promise.resolve({ arrayBuffer: async () => bin(name).slice(0) });

async function boot(o = {}) {
  const t = build({ html: o.html ?? HTML, store: { "terrain-freeze": JSON.stringify({ y: 1, time: o.time ?? NIGHT }), ...o.store }, fetchOver: { "/t/lights.bin": file("lights.bin"), ...o.fetchOver }, ...o.build });
  t.win.createImageBitmap = async () => ({ width: 2048, height: 1760 });
  const w = await start(t.root, t.win);
  for (let i = 0; i < 6; i++) {
    t.fire("scroll");
    t.run(2);
    await t.settle();
  }
  return { ...t, w };
}
const asked = (t) => t.requests.filter((r) => r[0] === "/t/lights.bin");

describe("lights in the world", () => {
  it("stand along the streets once these are loaded, above the lowest tier", async () => {
    const TOWN = HTML.replace('data-world-lights="/t/lights.bin"', 'data-world-lights="/t/lights.bin" data-world-land-src="/t/ground.webp" data-world-roads="/t/roads.bin"');
    let send;
    const over = { "/t/ground.webp": () => Promise.resolve({ blob: async () => ({}) }), "/t/core.bin": file("terrain-core.bin"), "/t/roads.bin": () => new Promise((ok) => { send = () => ok({ arrayBuffer: async () => bin("roads.bin") }); }) };
    const t = await boot({ html: TOWN, store: { "terrain-quality": "high" }, fetchOver: over });
    const wait = async () => { for (let i = 0; i < 60; i++) await t.settle(); };
    for (let i = 0; i < 12 && !send; i++) {
      t.fire("scroll");
      t.run(2);
      await wait();
    }
    const n = () => Number(t.root.dataset.worldLamps);
    const sent = () => t.calls("bufferData").map((c) => c[2]).filter((d) => d && d.length === 5 * n());
    // the few that fall outside the map or off the ground differ by place
    const same = (a, b) => expect(Math.abs(a / b - 1)).toBeLessThan(0.01);
    const scattered = n(), first = Array.from(sent().at(-1));
    expect(scattered).toBeGreaterThan(1000);
    send();
    await wait();
    // as many, in other places
    same(n(), scattered);
    expect(Array.from(sent().at(-1))).not.toEqual(first);
    const strung = n(), st = t.root.__world;
    st.setTier(1, "test", false);
    const few = n();
    // back up and at once down again: the slower street lights come too late
    st.setTier(3, "test", false);
    st.setTier(1, "test", false);
    await wait();
    expect(n()).toBe(few);
    st.setTier(3, "test", false);
    await wait();
    expect(n()).toBe(strung);
    // a failed upload keeps the lights that are there
    const buffers = t.gl.createBuffer;
    t.gl.createBuffer = () => { throw new Error("no more"); };
    st.setTier(2, "test", false);
    await wait();
    expect(st.lost).toBeFalsy();
    t.gl.createBuffer = buffers;
    // stopped while they are being worked out: nothing is uploaded any more
    const uploads = sent().length;
    st.setTier(3, "test", false);
    st.lost = true;
    await wait();
    expect(sent()).toHaveLength(uploads);
  });
  it("asks once at night, draws the lamps and the glow", async () => {
    const t = await boot();
    expect(asked(t)).toHaveLength(1);
    expect(asked(t)[0][1].priority).toBe("low");
    expect(Number(t.root.dataset.worldLamps)).toBeGreaterThan(1000);
    expect(Number(t.root.dataset.worldSkyGlow)).toBeGreaterThan(0);
    expect(t.calls("drawArrays").filter((c) => c[1] === "POINTS" && c[3] === Number(t.root.dataset.worldLamps)).length).toBeGreaterThan(0);
  });

  it("asks for nothing by day, or without an address", async () => {
    const day = await boot({ time: DAY });
    expect(asked(day)).toHaveLength(0);
    const none = await boot({ html: MARKUP });
    expect(asked(none)).toHaveLength(0);
    expect(none.root.dataset.worldLamps).toBeUndefined();
  });

  it("keeps ground lights but no glow on the low tier, with fewer points", async () => {
    const low = await boot({ store: { "terrain-quality": "low" } });
    const high = await boot({ store: { "terrain-quality": "high" } });
    expect(low.root.dataset.worldSkyGlow).toBe("0.00");
    expect(Number(low.root.dataset.worldLamps)).toBeGreaterThan(500);
    expect(Number(high.root.dataset.worldLamps)).toBeGreaterThan(1.5 * Number(low.root.dataset.worldLamps));
    high.w.state.setTier(1, "test");
    expect(high.root.dataset.worldLamps).toBe(low.root.dataset.worldLamps);
  });

  it("asks for nothing when the page has no real sky (no animation)", async () => {
    const t = await boot({ html: HTML.replace('data-world-animate="1"', 'data-world-animate="0"') });
    expect(asked(t)).toHaveLength(0);
    expect(t.root.dataset.worldSkyGlow).toBeUndefined();
  });

  it("stays live without lights when the asset fails, is corrupt or arrives late", async () => {
    for (const over of [() => Promise.reject(new Error("offline")), () => Promise.resolve({ ok: false, status: 404 }), () => Promise.resolve({ arrayBuffer: async () => new ArrayBuffer(5) })]) {
      const t = await boot({ fetchOver: { "/t/lights.bin": over } });
      expect(asked(t)).toHaveLength(1);
      expect(t.root.dataset.worldLamps).toBeUndefined();
      expect(t.root.dataset.world).toBe("live");
    }
    let done;
    const late = new Promise((r) => { done = r; });
    const t = await boot({ fetchOver: { "/t/lights.bin": () => late } });
    t.w.stop("pagehide");
    done({ arrayBuffer: async () => bin("lights.bin") });
    await t.settle();
    expect(t.root.dataset.worldLamps).toBeUndefined();
  });

  it("ends in the still when the GPU runs out of memory on the upload", async () => {
    let lit = false;
    const t = build({ html: HTML, store: { "terrain-freeze": JSON.stringify({ y: 1, time: NIGHT }) }, fetchOver: { "/t/lights.bin": () => { lit = true; return file("lights.bin")(); }, "/t/core.bin": () => new Promise(() => {}), "/t/core-small.bin": () => new Promise(() => {}) } });
    t.gl.getError = () => (lit ? ((lit = false), "OUT_OF_MEMORY") : "NO_ERROR");
    const w = await start(t.root, t.win);
    for (let i = 0; i < 6; i++) {
      t.fire("scroll");
      t.run(2);
      await t.settle();
    }
    expect(w.state.lost).toBe(true);
    expect(t.root.dataset.worldReason).toBe("gpu-oom");
  });
});
