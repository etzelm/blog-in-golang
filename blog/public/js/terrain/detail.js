// Detail textures for the core mesh: the asset table, a decode and upload
// plan, and the GLSL the surface shader uses to sample them. Pure: nothing
// here touches the DOM or a GL context, so the renderer decides when to load.
//
// The textures are made by blog/dev/cmd/terrain (-detail) over the exact
// extent of terrain-core.bin, the outer vertices of the 75 m mesh. Texel
// (i, j) covers [i, i+1] cells east of the west edge and as far south of the
// north edge; row 0 is the north edge. Channels (8 bit each):
//   R, G  slope the 10 m surface has beyond the slope of the 75 m mesh, east
//         and north, (v - 128) / 127 * RANGE_S; heights were scaled 1.25x
//   B     sky view in 0..1 from horizons within 1.5 km (cosine weighted)
// The mesh slope is the one the surface shader forms: central difference of
// the height texture over one core cell, so adding the residual gives the
// slope of the 10 m surface. Texture T2 is the first mip level of T3.

// Vertical scale the maps were baked at. The page draws with the same EXAG
// (shots.js); if it changes, the textures must be rebuilt.
export const BAKED_VEXAG = 1.25;
// Slope that the end of the 8 bit range stands for.
export const RANGE_S = 0.6;

// Extent and projection of terrain-core.bin that the maps were built for
// (detail.json). x0, y0: metres of the centre of mesh cell (0, 0).
export const EXTENT = {
  lon0: -121.62,
  lat0: 44.07,
  x0: -23967.78515625,
  y0: 15567.3115234375,
  widthM: 27150,
  heightM: 31125,
};

// One entry per tier. bytes is the file size on the wire (JPEG does not
// shrink under gzip); gpuBytes is RGBA8 with a full mip chain.
const level = (w, h) => Math.floor(Math.log2(Math.max(w, h))) + 1;
const tier = (name, w, h, cellM, bytes) => ({
  name,
  url: `/public/terrain/detail/terrain-detail-${name}.jpg`,
  w,
  h,
  cellM,
  bytes,
  levels: level(w, h),
  gpuBytes: Math.round((w * h * 4 * 4) / 3),
});
export const TIERS = {
  t2: tier("t2", 1086, 1245, 25, 348288),
  t3: tier("t3", 2172, 2490, 12.5, 1470459),
};

// tierFor picks the best tier a device should load, or null for none. caps:
// { maxTextureSize, gl2, saveData, coarse, deviceMemory } as read by the page.
export function tierFor(caps) {
  if (caps.saveData) return null;
  const max = caps.maxTextureSize || 0;
  if (max < TIERS.t2.h) return null;
  const big = max >= TIERS.t3.h && caps.gl2 && !caps.coarse && (caps.deviceMemory ?? 4) >= 8;
  return big ? "t3" : "t2";
}

// urlFor returns the URL of a tier; resolve maps it to a versioned URL (the
// templates' asset helper) and defaults to the plain path.
export function urlFor(name, resolve = (u) => u) {
  return resolve(TIERS[name].url);
}

const isPow2 = (n) => (n & (n - 1)) === 0;

// uploadPlan lists the GL parameters for a tier as constant names, so the
// caller can map them onto its context (see glParams) and tests need no GL.
// caps: { gl2, maxAnisotropy }.
export function uploadPlan(name, caps) {
  const t = TIERS[name];
  const mips = caps.gl2 || (isPow2(t.w) && isPow2(t.h));
  return {
    tier: name,
    width: t.w,
    height: t.h,
    levels: mips ? t.levels : 1,
    target: "TEXTURE_2D",
    internalFormat: caps.gl2 ? "RGBA8" : "RGBA",
    format: "RGBA",
    type: "UNSIGNED_BYTE",
    // the image must reach the GPU as stored: no colour conversion, no
    // premultiplication, no flip (row 0 is north)
    decode: { colorSpaceConversion: "none", premultiplyAlpha: "none", imageOrientation: "none" },
    pixelStore: { UNPACK_COLORSPACE_CONVERSION_WEBGL: "NONE", UNPACK_PREMULTIPLY_ALPHA_WEBGL: false, UNPACK_FLIP_Y_WEBGL: false },
    generateMipmap: mips,
    minFilter: mips ? "LINEAR_MIPMAP_LINEAR" : "LINEAR",
    magFilter: "LINEAR",
    wrapS: "CLAMP_TO_EDGE",
    wrapT: "CLAMP_TO_EDGE",
    anisotropy: Math.min(4, caps.maxAnisotropy || 0),
    gpuBytes: mips ? t.gpuBytes : t.w * t.h * 4,
  };
}

// glParams resolves the constant names of a plan against a GL context.
export function glParams(gl, plan) {
  const k = (n) => gl[n];
  return {
    target: k(plan.target),
    internalFormat: k(plan.internalFormat),
    format: k(plan.format),
    type: k(plan.type),
    minFilter: k(plan.minFilter),
    magFilter: k(plan.magFilter),
    wrapS: k(plan.wrapS),
    wrapT: k(plan.wrapT),
    pixelStore: Object.entries(plan.pixelStore).map(([n, v]) => [k(n), typeof v === "string" ? k(v) : v]),
  };
}

// matches reports whether a decoded core grid (format.js decode) is the one
// the maps were built for. A rebuilt core grid with the maps left behind
// would shift the detail, so the renderer should skip detail when false.
export function matches(core, tol = 0.5) {
  return (
    Math.abs(core.lon0 - EXTENT.lon0) < 1e-9 &&
    Math.abs(core.lat0 - EXTENT.lat0) < 1e-9 &&
    Math.abs(core.x0 - EXTENT.x0) < tol &&
    Math.abs(core.y0 - EXTENT.y0) < tol &&
    Math.abs((core.w - 1) * core.cell - EXTENT.widthM) < tol &&
    Math.abs((core.h - 1) * core.cell - EXTENT.heightM) < tol
  );
}

// rect returns the value of the uDetailRect uniform for a core grid: west
// edge and north edge in km (x east, north), and 1 / width, 1 / height in 1/km.
export function rect(core) {
  const wKm = ((core.w - 1) * core.cell) / 1000;
  const hKm = ((core.h - 1) * core.cell) / 1000;
  return [core.x0 / 1000, core.y0 / 1000, 1 / wKm, 1 / hKm];
}

// applyDetail is the JavaScript twin of detailNormal below. n is the unit
// surface normal (x east, y up, z south) from the mesh, px the texel as
// [r, g, b] bytes, amt in 0..1. Returns { n, ao }.
export function applyDetail(n, px, amt) {
  const dE = (((px[0] - 128) / 127) * RANGE_S) * amt;
  const dN = (((px[1] - 128) / 127) * RANGE_S) * amt;
  const sE = -n[0] / n[1];
  const sN = n[2] / n[1];
  const m = [-(sE + dE), 1, sN + dN];
  const l = Math.hypot(m[0], m[1], m[2]);
  return { n: [m[0] / l, m[1] / l, m[2] / l], ao: 1 - amt + (amt * px[2]) / 255 };
}

// GLSL for the surface fragment shader (GLSL ES 1.00 and 3.00 with texture2D
// defined). Uniforms:
//   uDetail       sampler2D, the tier texture
//   uDetailRect   vec4, see rect(core)
//   uDetailFade   vec2, view distance in km where the detail starts to fade
//                 and where it is gone (mips already average it far away)
//   uDetailAmt    float, 0 turns detail off (no texture bound yet)
// Use, after the mesh normal n and before the lighting:
//   vec3 dt = detailTexel(xn);
//   float da = detailAmount(vDist, xn);
//   n = detailNormal(n, dt, da);
//   float sky = (0.55 + 0.45 * n.y) * detailAO(dt, da);
export const GLSL = `
uniform sampler2D uDetail;
uniform vec4 uDetailRect;
uniform vec2 uDetailFade;
uniform float uDetailAmt;
vec2 detailUV(vec2 xn) {
  return vec2((xn.x - uDetailRect.x) * uDetailRect.z, (uDetailRect.y - xn.y) * uDetailRect.w);
}
vec3 detailTexel(vec2 xn) {
  return texture2D(uDetail, clamp(detailUV(xn), 0.0, 1.0)).rgb;
}
float detailAmount(float dist, vec2 xn) {
  vec2 uv = detailUV(xn);
  float inside = step(0.0, min(uv.x, uv.y)) * step(max(uv.x, uv.y), 1.0);
  return uDetailAmt * inside * (1.0 - smoothstep(uDetailFade.x, uDetailFade.y, dist));
}
vec3 detailNormal(vec3 n, vec3 d, float amt) {
  vec2 r = (d.rg * 255.0 - 128.0) / 127.0 * ${RANGE_S.toFixed(1)} * amt;
  vec2 s = vec2(-n.x, n.z) / n.y;
  return normalize(vec3(-(s.x + r.x), 1.0, s.y + r.y));
}
float detailAO(vec3 d, float amt) {
  return mix(1.0, d.b, amt);
}
`;
