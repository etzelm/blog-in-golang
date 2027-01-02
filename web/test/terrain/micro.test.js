// Relief finer than the 10 m maps (shaders.js MICRO): made-up ribs, gullies
// and bumps near the eye at tier 3. The shader is GLSL; its noise and the
// fall-line ribs are run here as JS twins of the lines quoted from it.
import { describe, expect, it } from "vitest";
import { source } from "../../../blog/public/js/terrain/shaders.js";

const { fs } = source("surface", true);
const fract = (x) => x - Math.floor(x);
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// NOISE vhash
const vhash = (x, y) => {
  let a = fract(x * 0.1031), b = fract(y * 0.1031), c = fract(x * 0.1031);
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d; b += d; c += d;
  return fract((a + b) * c);
};
// MICRO vnoiseD: value and its slope along x and y
const vnoiseD = (x, y) => {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = vhash(ix, iy), b = vhash(ix + 1, iy), c = vhash(ix, iy + 1), k = a - b - c + vhash(ix + 1, iy + 1);
  return [a + (b - a) * ux + (c - a) * uy + k * ux * uy, 6 * fx * (1 - fx) * (b - a + k * uy), 6 * fy * (1 - fy) * (c - a + k * ux)];
};
// MICRO rib and ribs; the ground's downhill way is (-n.x, n.z). NOISE vnoise
// is the value of vnoiseD
const rib = (x, y, j, f, m) => {
  const t = (((j % 4) + 4) % 4) * 0.7854, ax = [Math.cos(t), Math.sin(t)], pr = [-ax[1], ax[0]];
  const v = vnoiseD((x * pr[0] + y * pr[1]) * f + m, (x * ax[0] + y * ax[1]) * 0.4 * f);
  const c = 2 * v[0] - 1, s = -4 * c * f;
  return [1 - c * c, s * (pr[0] * v[1] + ax[0] * 0.4 * v[2]), s * (pr[1] * v[1] + ax[1] * 0.4 * v[2])];
};
const ribs = (x, y, east, north, f) => {
  let a = Math.atan2(north, east) % 3.1416;
  if (a < 0) a += 3.1416;
  const s = a / 0.7854, w = smoothstep(0.35, 0.65, fract(s)), m = vnoiseD(x * f * 0.3 + 5, y * f * 0.3 + 5)[0] * 1.2;
  const r = rib(x, y, Math.floor(s), f, m);
  if (w <= 0) return r;
  const q = rib(x, y, Math.floor(s) + 1, f, m);
  return r.map((v, i) => mix(v, q[i], w));
};

describe("the shader", () => {
  it("quotes the lines the twins stand for", () => {
    expect(fs).toContain("return vec3(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, 6.0 * f * (1.0 - f) * vec2(b - a + k * u.y, c - a + k * u.x));");
    expect(fs).toContain("float t = mod(j, 4.0) * 0.7854;");
    expect(fs).toContain("vec3 v = vnoiseD(vec2(dot(xn, pr) * f + m, dot(xn, ax) * 0.4 * f));");
    expect(fs).toContain("return vec3(1.0 - c * c, -4.0 * c * f * (pr * v.y + ax * 0.4 * v.z));");
    expect(fs).toContain("m = vnoise(xn * f * 0.3 + 5.0) * 1.2;");
    expect(fs).toContain("float s = mod(atan(n.z, -n.x), 3.1416) / 0.7854;");
    expect(fs).toContain("if (w > 0.0) r = mix(r, rib(xn, floor(s) + 1.0, f, m), w);");
  });
  it("draws it only when the frame asks (tier 3) and the ground is near enough", () => {
    expect(fs).toContain("uniform float uMicro;");
    expect(fs).toContain("if (uMicro < 0.5 || px > 0.03) return vec3(0.0, 0.0, 1.0);");
    // used once, after the pixel's size is known and before the snow
    const at = fs.indexOf("vec3 mi = micro(xn, n, gPx,");
    expect(at).toBeGreaterThan(fs.indexOf("gPx = max("));
    expect(at).toBeLessThan(fs.indexOf("float sn = snowCover("));
  });
  it("lets each scale go before it is finer than three pixels", () => {
    const fades = /float f1 = 1\.0 - smoothstep\(([\d.]+), ([\d.]+), px\), f2 = 1\.0 - smoothstep\(([\d.]+), ([\d.]+), px\), f3 = 1\.0 - smoothstep\(([\d.]+), ([\d.]+), px\);/.exec(fs).slice(1).map(Number);
    // 90 and 30 m ribs and 30 m hummocks (11 and 33 per km), 8 m crowns (120 per km, f3)
    expect(fs).toContain("ribs(xn, n, 11.0)");
    expect(fs).toContain("ribs(xn, n, 33.0)");
    expect(fs).toContain("vnoiseD(xn * 33.0 + 71.0)");
    [11, 33, 120].forEach((f, i) => {
      const [from, gone] = fades.slice(i * 2, i * 2 + 2);
      expect(from).toBeLessThan(gone);
      expect(1 / f / gone).toBeGreaterThanOrEqual(3);
    });
    // nothing is worked out beyond the largest scale's end
    expect(fades[1]).toBe(0.03);
  });
  it("leaves the snow smoother than the rock under it, and lets rock ribs shed snow", () => {
    expect(fs).toContain("float gRib = 0.0;");
    expect(fs).toContain("  return r - gRib;\n}\n// steep rock sheds its snow");
    expect(fs).toContain("gRib = kr * ridge;");
    expect(fs).toContain("n = normalize(n + vec3(-mi.x, 0.0, mi.y) * (1.0 - 0.6 * clamp(sn, 0.0, 1.0)));");
  });
  it("mottles a forest too far for its trees to be drawn", () => {
    expect(fs).toContain("if (canopy > 0.05 && f2 > 0.0) c *= 1.0 + 0.35 * canopy * ((vnoise(xn * 40.0 + 13.0) - 0.5) * 0.5 * f2 + (smoothstep(0.3, 0.7, vnoise(xn * 120.0 + 3.0)) - 0.5) * f3);");
    // the ground under drawn trees has no canopy share left (gCanopy), so no mottle there
    expect(fs).toContain("vec3 mi = micro(xn, n, gPx, max(gCanopy, 0.0),");
  });
  it("puts ribs on steep open ground only, and lava hummocks on dark bare ground", () => {
    expect(fs).toContain("float kr = smoothstep(0.08, 0.3, 1.0 - n.y) * (1.0 - 0.7 * canopy);");
    // by the land cover's crowns, not by what is left once trees are drawn:
    // the dark floor of a forest is not lava
    expect(fs).toContain("float bare = (1.0 - gCrown) * (1.0 - smoothstep(0.1, 0.18, lum));");
    expect(fs).toContain("    gCrown = land.a;\n");
    expect(fs).toContain("if (kr > 0.01) {");
  });
});

describe("the noise", () => {
  it("has the slope its value has", () => {
    for (let i = 0; i < 200; i++) {
      const x = 3000 * Math.sin(i * 12.9898), y = 3000 * Math.cos(i * 78.233), e = 1e-4;
      const [, dx, dy] = vnoiseD(x, y);
      expect(dx).toBeCloseTo((vnoiseD(x + e, y)[0] - vnoiseD(x - e, y)[0]) / (2 * e), 2);
      expect(dy).toBeCloseTo((vnoiseD(x, y + e)[0] - vnoiseD(x, y - e)[0]) / (2 * e), 2);
    }
  });
  it("is the same on every visit and does not repeat over the map", () => {
    expect(vnoiseD(12.3, -4.5)).toEqual(vnoiseD(12.3, -4.5));
    // 10 m bumps over the 60 km map: no two rows of 1 km alike
    const row = (y) => Array.from({ length: 32 }, (_, i) => vnoiseD(i * 0.37 * 100 + 31, y * 100 + 31)[0].toFixed(4)).join();
    const rows = new Set(Array.from({ length: 60 }, (_, k) => row(k - 30)));
    expect(rows.size).toBe(60);
  });
});

describe("ribs down the fall line", () => {
  it("run downhill: the relief changes faster across the slope than along it", () => {
    for (const [east, north] of [[1, 0], [0, 1], [0.6, -0.8], [-0.3, 0.95]]) {
      const l = Math.hypot(east, north), d = [east / l, north / l], p = [-d[1], d[0]];
      let across = 0, along = 0;
      for (let i = 0; i < 400; i++) {
        const x = 5 + (i % 20) * 0.37, y = -3 + Math.floor(i / 20) * 0.41, h = 0.004;
        const v = ribs(x, y, east, north, 33)[0];
        across += Math.abs(ribs(x + p[0] * h, y + p[1] * h, east, north, 33)[0] - v);
        along += Math.abs(ribs(x + d[0] * h, y + d[1] * h, east, north, 33)[0] - v);
      }
      expect(across).toBeGreaterThan(1.5 * along);
    }
  });
  it("turn with the slope without a seam, also where the way wraps round", () => {
    const x = 7.31, y = 2.17;
    for (const a of [0, 0.7854, 1.5708, 2.3562, 3.1416]) {
      const before = ribs(x, y, Math.cos(a - 1e-4), Math.sin(a - 1e-4), 11), after = ribs(x, y, Math.cos(a + 1e-4), Math.sin(a + 1e-4), 11);
      before.forEach((v, i) => expect(Math.abs(v - after[i])).toBeLessThan(0.01 * (i ? 100 : 1)));
    }
    // the same ribs for a slope and for the one facing the other way
    expect(ribs(x, y, 0.3, 0.9, 11)[0]).toBeCloseTo(ribs(x, y, -0.3, -0.9, 11)[0], 4);
  });
  it("neither lightens the rock nor bares it on average", () => {
    expect(fs).toContain("ridge = (a.x - 0.8 * f1) * 0.6;");
    expect(fs).toContain("ridge += (a.x - 0.8 * f2) * 0.4;");
    let s = 0, n = 0;
    for (let i = 0; i < 150; i++) for (let j = 0; j < 150; j++) {
      s += (ribs(i * 0.0137, j * 0.0151, 0.4, 0.8, 11)[0] - 0.8) * 0.6 + (ribs(i * 0.0137, j * 0.0151, 0.4, 0.8, 33)[0] - 0.8) * 0.4;
      n++;
    }
    expect(Math.abs(s / n)).toBeLessThan(0.03);
  });
  it("is a smooth ridge from 0 to 1 whose slope is as steep as the scale says", () => {
    let top = 0, lo = 1, hi = 0;
    for (let i = 0; i < 2000; i++) {
      const r = ribs(i * 0.013, i * 0.007, 1, 0.2, 33);
      lo = Math.min(lo, r[0]);
      hi = Math.max(hi, r[0]);
      top = Math.max(top, Math.hypot(r[1], r[2]));
    }
    expect(lo).toBeGreaterThanOrEqual(0);
    expect(hi).toBeLessThanOrEqual(1);
    // relief 2.2 m high: the steepest added slope stays under 1 in 2
    expect(fs).toContain("g += a.yz * 0.0022;");
    expect(top * 0.0022).toBeLessThan(0.5);
    expect(top * 0.0022).toBeGreaterThan(0.1);
  });
});
